/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * C64s that keep track of their streams as the firmware does, for tests that ask what runs on them and for whom:
 * one stream of each kind per link, a start takes it from its receiver, and a stop ends it for whoever has it.
 *
 * A test replaces "@/lib/c64api" with {@link simulatedApi}, so this file must not import anything that needs it.
 */

import { WifiPictureDecoder } from "@/lib/streams/wifiPictureDecoder";
import { picturePackets, pictureVectors, soundPackets, tone } from "./wifiStreamTestData";

export type Stream = "audio" | "video";
export type Link = "ethernet" | "wifi";

/** The address of the app as a C64 on the Wi-Fi link has to know it. */
export const APP = "192.0.2.20";
export const OTHER_CLIENT = "192.0.2.99";
export const TONE_LEVEL = 300;
export const TICK_MS = 8;
const PICTURE_TICKS = 5;

const pictureCode = pictureVectors().find(({ code }) => code.length > 1440)!.code;
/** The picture that every stream of these C64s carries. */
export const PICTURE = new WifiPictureDecoder().decode(pictureCode)!;

const refusal = (status: number, message: string) =>
  Object.assign(new Error(message), {
    c64uHttpStatus: status,
    c64uFirmwareErrors: [message],
    c64uResponseBodyIsJson: true,
  });

const wiredSound = (number: number): Uint8Array => {
  const packet = new Uint8Array(770);
  const view = new DataView(packet.buffer);
  view.setUint16(0, number & 0xffff, true);
  tone(192 * number, 192, { level: TONE_LEVEL }).forEach((value, index) => view.setInt16(2 + 2 * index, value, true));
  return packet;
};

const wiredPicture = (frame: number): Uint8Array[] =>
  Array.from({ length: 68 }, (_, index) => {
    const packet = new Uint8Array(780);
    const view = new DataView(packet.buffer);
    view.setUint16(0, (68 * frame + index) & 0xffff, true);
    view.setUint16(2, frame, true);
    view.setUint16(4, (4 * index) | (index === 67 ? 0x8000 : 0), true);
    view.setUint16(6, 384, true);
    packet.set([4, 4, 0, 0], 8);
    packet.set(PICTURE.subarray(768 * index, 768 * (index + 1)), 12);
    return packet;
  });

export class SimulatedC64 {
  /** `silent` sends packets that never arrive, and `unresolved` cannot find the app. */
  ethernet: "up" | "down" | "silent" | "unresolved" = "up";
  wifi: "up" | "down" = "up";
  /** Packets of the Wi-Fi link are lost on the way while the C64 sends on. */
  wifiSilent = false;
  /** Whether the firmware has the Wi-Fi streams, the list of streams and the screenshot. */
  wifiFirmware = true;
  answers = true;
  answerMs = 0;
  /** How many of the next stops fail without reaching the C64. */
  lostStops = 0;
  readonly running: Partial<Record<`${Stream}/${Link}`, { ip: string; ticks: number }>> = {};
  readonly requests: string[] = [];

  constructor(readonly host: string) {}

  /** Who has the streams, for example `{"audio/wifi": "192.0.2.20:11001"}`. */
  receivers(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.running).map(([key, { ip }]) => [key, ip]));
  }

  /** Gives the stream to somebody else, as another client's start does. */
  give(stream: Stream, link: Link, ip: string): void {
    this.running[`${stream}/${link}`] = { ip, ticks: 0 };
  }

  private async answer<T>(request: string, act: () => T): Promise<T> {
    this.requests.push(request);
    if (this.answerMs > 0) await new Promise((resolve) => setTimeout(resolve, this.answerMs));
    if (!this.answers) throw new Error("Host unreachable");
    return act();
  }

  startStream = (stream: Stream, ip: string) =>
    this.answer(`start ${stream} ${ip}`, () => {
      if (this.ethernet === "down") throw refusal(503, "Wired Ethernet link is down or has no IP address");
      if (this.ethernet === "unresolved") throw refusal(404, "Network Host Resolve Error");
      this.give(stream, "ethernet", ip);
      return { errors: [] };
    });

  startWifiStream = (stream: Stream, ip: string) =>
    this.answer(`start_wifi ${stream} ${ip}`, () => {
      if (!this.wifiFirmware) throw refusal(404, "Could not read start_wifi");
      if (this.wifi === "down") throw refusal(503, "WiFi link is down or has no IP address");
      this.give(stream, "wifi", ip);
      return { errors: [] };
    });

  stopStream = (stream: Stream, options: { link?: Link } = {}) =>
    this.answer(`stop ${stream}${options.link === "wifi" ? " wifi" : ""}`, () => {
      if (this.lostStops > 0) {
        this.lostStops -= 1;
        throw new Error("Host unreachable");
      }
      delete this.running[`${stream}/${options.link ?? "ethernet"}`];
      return { errors: [] };
    });

  listStreams = () =>
    this.answer("list", () => {
      if (!this.wifiFirmware) throw refusal(404, "Could not read streams");
      return Object.entries(this.running).map(([key, { ip }]) => {
        const [stream, link] = key.split("/");
        return { stream, interface: link, source_ip: this.host, ip };
      });
    });

  takeScreenshot = () =>
    this.answer("screenshot", () => {
      if (!this.wifiFirmware) throw refusal(404, "Could not read screenshot");
      return new Blob([
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        new Uint8Array([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
      ]);
    });

  getInfo = () => this.answer("info", () => ({}));

  /** The packets that reach the app in the next {@link TICK_MS}. */
  tick(stream: Stream): Uint8Array[] {
    const packets: Uint8Array[] = [];
    const wired = this.running[`${stream}/ethernet`];
    const wireless = this.running[`${stream}/wifi`];
    if (wired) {
      const tick = wired.ticks++;
      if (this.ethernet === "up" && !wired.ip.startsWith(OTHER_CLIENT)) {
        if (stream === "audio") packets.push(wiredSound(2 * tick), wiredSound(2 * tick + 1));
        else if (tick % PICTURE_TICKS === 0) packets.push(...wiredPicture(tick / PICTURE_TICKS));
      }
    }
    if (wireless) {
      const tick = wireless.ticks++;
      if (this.wifi === "up" && !this.wifiSilent && wireless.ip.startsWith(APP)) {
        if (stream === "audio") {
          packets.push(...soundPackets(tick & 0xffff, tone(tick * 384, 384, { level: TONE_LEVEL })));
        } else if (tick % PICTURE_TICKS === 0) {
          const frame = tick / PICTURE_TICKS;
          packets.push(...picturePackets(pictureCode, { seq: 2 * frame, frame, lines: 272 }));
        }
      }
    }
    return packets;
  }
}

/** The C64s of the test by address, and the one that the app has selected. */
export const network = {
  devices: new Map<string, SimulatedC64>(),
  selected: "",
  reset(...hosts: string[]): SimulatedC64[] {
    this.devices.clear();
    this.selected = hosts[0];
    return hosts.map((host) => {
      const device = new SimulatedC64(host);
      this.devices.set(host, device);
      return device;
    });
  },
};

const REQUESTS = ["startStream", "startWifiStream", "stopStream", "listStreams", "takeScreenshot", "getInfo"] as const;

/** Sends each request to the C64 that is selected when the request is made. */
const clientOf = (host: () => string) => ({
  getDeviceHost: host,
  ...Object.fromEntries(
    REQUESTS.map((name) => [
      name,
      (...args: unknown[]) => (network.devices.get(host())![name] as (...args: unknown[]) => unknown)(...args),
    ]),
  ),
});

const selectedClient = clientOf(() => network.selected);

/** Stands in for "@/lib/c64api". */
export const simulatedApi = {
  getC64API: () => selectedClient,
  C64API: class {
    constructor(_baseUrl: unknown, _password: unknown, host: string) {
      Object.assign(
        this,
        clientOf(() => host),
      );
    }
  },
};
