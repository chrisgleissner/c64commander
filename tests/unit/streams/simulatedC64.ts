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
import { encodingOf, picturePackets, pictureVectors, soundPackets, tone } from "./wifiStreamTestData";

export type Stream = "audio" | "video";
type AnyStream = Stream | "debug";
export interface Datagram {
  sender: string;
  /** The receiver, as `address:port`. */
  to: string;
  packet: Uint8Array;
}
export type Link = "ethernet" | "wifi";

/** The address of the app as a C64 on the Wi-Fi link has to know it. */
export const APP = "192.0.2.20";
export const OTHER_CLIENT = "192.0.2.99";
export const TONE_LEVEL = 300;
export const TICK_MS = 8;
/** Five pictures a second are enough for these tests, and decoding more takes too long with coverage. */
const PICTURE_TICKS = 25;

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
  /** Whether the C64 can make a screenshot now. Otherwise the picture has to come from the stream. */
  makesScreenshots = true;
  answers = true;
  answerMs = 0;
  /** The next start gets no answer, and the C64 carries it out after this time. */
  startsLateMs = 0;
  /** How many of the next stops fail without reaching the C64. */
  lostStops = 0;
  /** For how long the packets of a stream that has ended still arrive. */
  lateMs = 0;
  /** Makes the packets of a block of 8 ms over Wi-Fi. */
  packSound: (number: number, samples: Int16Array) => Uint8Array[] = (number, samples) => soundPackets(number, samples);
  /** Both network interfaces are set to one address. */
  hasOneAddress = false;
  /** The format that the list names, if it is not the one of the link. */
  encoding: string | null | undefined = undefined;
  /** An address that a router puts in place of the sender's. */
  relay: string | null = null;
  readonly running: Partial<Record<`${AnyStream}/${Link}`, { ip: string; ticks: number }>> = {};
  private late: { stream: AnyStream; link: Link; ip: string; ticks: number; leftMs: number }[] = [];
  readonly requests: string[] = [];

  constructor(readonly host: string) {}

  /** Who has the streams, for example `{"audio/wifi": "192.0.2.20:11001"}`. */
  receivers(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.running).map(([key, { ip }]) => [key, ip]));
  }

  /** Gives the stream to somebody else, as another client's start does. */
  give(stream: AnyStream, link: Link, ip: string): void {
    this.end(stream, link);
    if (link === "ethernet" && stream !== "audio") this.end(stream === "video" ? "debug" : "video", link);
    this.running[`${stream}/${link}`] = { ip, ticks: 0 };
  }

  private end(stream: AnyStream, link: Link): void {
    const ended = this.running[`${stream}/${link}`];
    if (ended && this.lateMs > 0) this.late.push({ stream, link, ...ended, leftMs: this.lateMs });
    delete this.running[`${stream}/${link}`];
  }

  /** The two network interfaces of a C64 have two addresses, unless somebody has given them the same one. */
  addressOf(link: Link): string {
    return link === "ethernet" || this.hasOneAddress
      ? this.host
      : this.host.replace(/\d+$/, (last) => String(Number(last) + 100));
  }

  private async answer<T>(request: string, act: () => T): Promise<T> {
    this.requests.push(request);
    if (this.answerMs > 0) await new Promise((resolve) => setTimeout(resolve, this.answerMs));
    if (!this.answers) throw new Error("Host unreachable");
    return act();
  }

  private giveNowOrLater(stream: Stream, link: Link, ip: string) {
    if (this.startsLateMs > 0) {
      setTimeout(() => this.give(stream, link, ip), this.startsLateMs);
      this.startsLateMs = 0;
      throw new Error("Request timed out");
    }
    this.give(stream, link, ip);
    return { errors: [] };
  }

  startStream = (stream: Stream, ip: string) =>
    this.answer(`start ${stream} ${ip}`, () => {
      if (this.ethernet === "down") throw refusal(503, "Wired Ethernet link is down or has no IP address");
      if (this.ethernet === "unresolved") throw refusal(404, "Network Host Resolve Error");
      return this.giveNowOrLater(stream, "ethernet", ip);
    });

  startWifiStream = (stream: Stream, ip: string) =>
    this.answer(`start_wifi ${stream} ${ip}`, () => {
      if (!this.wifiFirmware) throw refusal(404, "Could not read start_wifi");
      if (this.wifi === "down") throw refusal(503, "WiFi link is down or has no IP address");
      return this.giveNowOrLater(stream, "wifi", ip);
    });

  stopStream = (stream: Stream, options: { link?: Link } = {}) =>
    this.answer(`stop ${stream}${options.link === "wifi" ? " wifi" : ""}`, () => {
      if (this.lostStops > 0) {
        this.lostStops -= 1;
        throw new Error("Host unreachable");
      }
      this.end(stream, options.link ?? "ethernet");
      return { errors: [] };
    });

  listStreams = () =>
    this.answer("list", () => {
      if (!this.wifiFirmware) throw refusal(404, "Could not read streams");
      return Object.entries(this.running).map(([key, { ip }]) => {
        const [stream, link] = key.split("/");
        const encoding = this.encoding === undefined ? encodingOf(stream, link) : this.encoding;
        return { stream, interface: link, source_ip: this.addressOf(link as Link), ip, encoding };
      });
    });

  takeScreenshot = () =>
    this.answer("screenshot", () => {
      if (!this.wifiFirmware) throw refusal(404, "Could not read screenshot");
      if (!this.makesScreenshots) throw refusal(503, "The screenshot did not complete in time");
      return new Blob([
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        new Uint8Array([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
      ]);
    });

  getInfo = () => this.answer("info", () => ({}));

  /** The packets that reach the app in the next {@link TICK_MS}. */
  tick(stream: Stream): Datagram[] {
    this.late = this.late.filter((entry) => entry.leftMs > 0);
    const sent = (["ethernet", "wifi"] as const).flatMap((link) => {
      const running = this.running[`${stream}/${link}`];
      const late = this.late.filter((entry) => entry.stream === stream && entry.link === link);
      for (const entry of late) entry.leftMs -= TICK_MS;
      return [...late, ...(running ? [running] : [])].flatMap((entry) =>
        this.packetsOf(stream, link, entry).map((packet) => ({
          sender: this.addressOf(link),
          to: entry.ip,
          packet,
        })),
      );
    });
    return this.relay ? sent.map((datagram) => ({ ...datagram, sender: this.relay! })) : sent;
  }

  private packetsOf(stream: Stream, link: Link, entry: { ip: string; ticks: number }): Uint8Array[] {
    const tick = entry.ticks++;
    const frame = tick / PICTURE_TICKS;
    const sendsPicture = stream === "video" && Number.isInteger(frame);
    if (link === "ethernet") {
      if (this.ethernet !== "up" || entry.ip.startsWith(OTHER_CLIENT)) return [];
      if (stream === "audio") return [wiredSound(2 * tick), wiredSound(2 * tick + 1)];
      return sendsPicture ? wiredPicture(frame) : [];
    }
    if (this.wifi !== "up" || this.wifiSilent || !entry.ip.startsWith(APP)) return [];
    if (stream === "audio") return this.packSound(tick & 0xffff, tone(tick * 384, 384, { level: TONE_LEVEL }));
    return sendsPicture ? picturePackets(pictureCode, { seq: 2 * frame, frame, lines: 272 }) : [];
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
