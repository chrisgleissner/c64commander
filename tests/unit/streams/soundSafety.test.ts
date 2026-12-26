/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Misread sound is noise at full volume, which can damage the hearing. These tests play a quiet tone, let everything
 * go wrong that can go wrong around it, and look at what the speaker gets.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/c64api", async () => (await import("./simulatedC64")).simulatedApi);
vi.mock("@/lib/connection/connectionManager", () => ({
  getConnectionSnapshot: () => ({ state: "REAL_CONNECTED", lastTransitionAtMs: 0 }),
}));
vi.mock("@/lib/streams/wifiStreamDestination", () => ({
  wifiStreamDestination: async (destination: string) => `192.0.2.20:${Number(destination.split(":")[1]) + 10}`,
}));

import { saveStreamLinkMode, saveWifiStreamOptions } from "@/lib/config/streamLinkSettings";
import { SoundGate } from "@/lib/streams/soundGate";
import { createLiveView, loadOnDemandModules, PORTS } from "./liveViewDriver";
import { TICK_MS, TONE_LEVEL, network, type Link, type SimulatedC64 } from "./simulatedC64";
import {
  ethernetSoundPacket,
  picturePackets,
  soundPackets,
  tone,
  wifiSoundOfEthernetLength,
} from "./wifiStreamTestData";

/** Only the filter for 24 kHz sound adds a little level, where a block of another rate or channel mode comes before. */
const LOUDEST = 1.05 * TONE_LEVEL;

let c64: SimulatedC64;
let other: SimulatedC64;
type LiveView = ReturnType<typeof createLiveView>;

beforeAll(loadOnDemandModules);
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  [c64, other] = network.reset("192.0.2.64", "192.0.2.65");
  for (const device of network.devices.values()) device.lateMs = 500;
});
afterEach(() => vi.useRealTimers());

const quiet = async (view: LiveView, ms: number) => {
  await view.run(ms);
  expect(view.heard.peak).toBeLessThanOrEqual(LOUDEST);
};
const playing = async (view: LiveView) => {
  await quiet(view, 1_500);
  expect(view.heard.chunks).toBeGreaterThan(5);
  expect(view.heard.peak).toBeGreaterThan(TONE_LEVEL / 2);
};

let state = 1;
const random = (below: number): number => {
  state = (state * 48271) % 0x7fffffff;
  return state % below;
};
const randomBytes = (length: number) => Uint8Array.from({ length }, () => random(256));
/** A packet whose bytes start at an odd place in memory, as those from a socket can. */
const atOddPlace = (packet: Uint8Array): Uint8Array => {
  const memory = new Uint8Array(packet.length + 1);
  memory.set(packet, 1);
  return memory.subarray(1);
};

describe("a quiet tone stays quiet", () => {
  it.each([
    ["ethernet", "wifi"],
    ["wifi", "ethernet"],
  ] as const)("when the link changes from %s to %s and late packets arrive", async (from, to) => {
    const view = createLiveView();
    saveStreamLinkMode(from);
    void view.session.startAudio();
    await playing(view);
    for (const link of [to, from, to]) {
      saveStreamLinkMode(link);
      void view.session.applyLinkMode();
      await playing(view);
      expect(view.session.getSnapshot().links.audio.link).toBe(link);
    }
  });

  it.each(["ethernet", "wifi"] as const)("when it stops, starts and changes the C64 (%s)", async (link) => {
    const view = createLiveView();
    saveStreamLinkMode(link);
    void view.session.startAudio();
    await playing(view);
    void view.session.stopAudio();
    await quiet(view, 40);
    void view.session.startAudio();
    await playing(view);
    void view.session.stopAll();
    network.selected = other.host;
    saveStreamLinkMode(link === "wifi" ? "ethernet" : "wifi");
    void view.session.startAudio();
    await playing(view);
  });

  it.each([
    ["come late", () => (c64.answerMs = 700)],
    ["get lost", () => (c64.lostStops = 2)],
    ["stop coming", () => (c64.answers = false)],
  ])("when the answers of the C64 %s", async (_what, happen) => {
    const view = createLiveView();
    saveStreamLinkMode("wifi");
    void view.session.startAudio();
    await playing(view);
    happen();
    saveStreamLinkMode("auto");
    void view.session.applyLinkMode();
    await quiet(view, 5_000);
    c64.answers = true;
    await quiet(view, 12_000);
  });

  it("when the options of the Wi-Fi stream change while it runs", async () => {
    const view = createLiveView();
    saveStreamLinkMode("wifi");
    void view.session.startAudio();
    await playing(view);
    saveWifiStreamOptions({ channelMode: "mono", sampleRate: 24000, frameInterval: 1, palette: false });
    void view.session.applyWifiOptions("audio");
    await playing(view);
  });

  it.each(["ethernet", "wifi"] as const)(
    "when both links of the C64 have one address, and late packets of the other one arrive (%s)",
    async (to) => {
      const from = to === "wifi" ? "ethernet" : "wifi";
      const view = createLiveView();
      c64.hasOneAddress = true;
      saveStreamLinkMode(from);
      void view.session.startAudio();
      await playing(view);
      // Without a new stream, nothing but the late packets could be heard.
      saveStreamLinkMode(to);
      void view.session.applyLinkMode();
      await view.run(200);
      expect(view.session.getSnapshot().links.audio.link).toBe(to);
      // They go on with the numbers of the stream, so that nothing in them but their form is wrong.
      const next = c64.running[`audio/${to}`]!.ticks * (to === "wifi" ? 1 : 2);
      delete c64.running[`audio/${to}`];
      await quiet(view, 400);
      for (let number = next; number < next + 40; number++) {
        const packet =
          from === "wifi"
            ? wifiSoundOfEthernetLength(number)
            : ethernetSoundPacket(number, [...tone(0, 192, { level: 30_000, period: 9 })]);
        view.deliver("audio", { sender: c64.host, to: `192.0.2.20:${PORTS.audio[from]}`, packet });
        await view.run(TICK_MS);
        expect(view.heard).toEqual({ chunks: 0, peak: 0 });
      }
      // The stream itself is still heard at its own port.
      let chunks = 0;
      for (let number = next; number < next + 40; number++) {
        const samples = tone(number * 192, to === "wifi" ? 384 : 192, { level: TONE_LEVEL });
        const packets = to === "wifi" ? soundPackets(number, samples) : [ethernetSoundPacket(number, [...samples])];
        for (const packet of packets) {
          view.deliver("audio", { sender: c64.host, to: `192.0.2.20:${PORTS.audio[to]}`, packet });
        }
        await quiet(view, TICK_MS);
        chunks += view.heard.chunks;
      }
      expect(chunks).toBeGreaterThan(3);
    },
  );

  it.each([["another-format"], [null], ["pcm"]])("when the C64 names the format %s for Wi-Fi", async (encoding) => {
    const view = createLiveView();
    c64.encoding = encoding;
    saveStreamLinkMode("wifi");
    void view.session.startAudio();
    await view.run(2_000);
    expect(view.heard).toEqual({ chunks: 0, peak: 0 });
    expect(view.session.getSnapshot().audio.error).toContain("format that this app cannot read");
    expect(c64.receivers()).toEqual({});
  });

  it.each(["ethernet", "wifi"] as const)("when a router hides the C64, and says so (%s)", async (link) => {
    const view = createLiveView();
    c64.relay = "172.17.0.1";
    saveStreamLinkMode(link);
    void view.session.startAudio();
    await view.run(20_000);
    expect(view.heard).toEqual({ chunks: 0, peak: 0 });
    expect(view.session.getSnapshot().audio.error).toContain("172.17.0.1, which is not the address that the C64 sends");
  });

  it("when a gap follows sound that was left out", async () => {
    const view = createLiveView();
    saveStreamLinkMode("wifi");
    void view.session.startAudio();
    await playing(view);
    for (let round = 0; round < 20; round++) {
      const stream = c64.running["audio/wifi"]!;
      const first = stream.ticks;
      delete c64.running["audio/wifi"];
      for (let number = first; number < first + 16; number++) {
        const noise = Int16Array.from({ length: 768 }, () => random(60_000) - 30_000);
        for (const packet of soundPackets(number, noise)) {
          view.deliver("audio", { sender: c64.host, to: `192.0.2.20:${PORTS.audio.wifi}`, packet });
        }
      }
      await quiet(view, 20 * TICK_MS);
      expect(view.heard.peak).toBeLessThanOrEqual(LOUDEST);
      // Two blocks are missing.
      c64.running["audio/wifi"] = { ...stream, ticks: first + 18 };
      await view.run(200);
      expect(view.heard.peak).toBeLessThanOrEqual(LOUDEST);
    }
  });
});

describe.each(["ethernet", "wifi"] as const)("packets that are no sound (%s)", (link: Link) => {
  /** Runs the tone with one more packet from the same address in every tick. */
  const playAmong = async (make: (tick: number) => Uint8Array, ticks = 1_500) => {
    saveStreamLinkMode(link);
    const view = createLiveView();
    void view.session.startAudio();
    await playing(view);
    let peak = 0;
    let chunks = 0;
    for (let tick = 0; tick < ticks; tick++) {
      view.deliver("audio", {
        sender: c64.addressOf(link),
        to: `192.0.2.20:${PORTS.audio[link]}`,
        packet: atOddPlace(make(tick)),
      });
      await view.run(TICK_MS);
      peak = Math.max(peak, view.heard.peak);
      chunks += view.heard.chunks;
    }
    expect(peak).toBeLessThanOrEqual(LOUDEST);
    return chunks;
  };
  /** The number that the running stream has reached, so that nothing but the content gives the packet away. */
  const now = () => c64.running[`audio/${link}`]!.ticks * (link === "wifi" ? 1 : 2);
  const numbered = (packet: Uint8Array): Uint8Array => {
    packet.set([now() & 0xff, (now() >> 8) & 0xff]);
    return packet;
  };
  const loudBlock = () => soundPackets(now(), tone(0, 384, { level: 90, period: 7 }))[0];
  const longBlock = () =>
    soundPackets(
      now(),
      Int16Array.from({ length: 768 }, () => random(900) - 450),
    )[0];

  it.each([
    ["random bytes", () => randomBytes(770)],
    ["random bytes with the right number", () => numbered(randomBytes(770))],
    ["random bytes of any length", () => randomBytes(1 + random(1500))],
    ["random bytes of any length with the right number", () => numbered(randomBytes(4 + random(1450)))],
    ["packed sound cut to 770 bytes", () => longBlock().subarray(0, 770)],
    ["cut packets", () => loudBlock().subarray(0, 5 + random(60))],
    ["pictures", () => picturePackets(randomBytes(1400), { seq: now(), frame: 1, lines: 272 })[0]],
    ["wired pictures", () => numbered(randomBytes(780))],
    ["debug data", () => numbered(randomBytes(1444))],
    ["sound of an unknown format", () => numbered(Uint8Array.from([0, 0, 0x10, 0, ...randomBytes(766)]))],
  ])("are not heard: %s", async (_name, make) => {
    await playAmong(make);
  });

  if (link === "wifi") {
    it("are not heard: plain sound", async () => {
      await playAmong(() => ethernetSoundPacket(now(), [...tone(0, 192, { level: 32_000, period: 9 })]));
    });

    it("are not heard, or not loud: packets with one wrong bit", async () => {
      await playAmong(() => {
        const packet = loudBlock();
        const bit = random(8 * packet.length);
        packet[bit >> 3] ^= 1 << (bit & 7);
        return packet;
      });
    });

    it("do not spoil the change of rate and channels from block to block", async () => {
      c64.packSound = (number, samples) => {
        const mono = number % 3 === 0;
        const halfRate = number % 5 < 2;
        return soundPackets(number, halfRate ? samples.filter((_, index) => index % 4 < 2) : samples, {
          mono,
          halfRate,
        });
      };
      expect(await playAmong(() => randomBytes(200), 500)).toBeGreaterThan(50);
    });
  }
});

describe("plain sound over Ethernet", () => {
  it.each([
    ["a tone of 1,067 Hz", (at: number) => 8_000 * Math.sin((2 * Math.PI * 1067 * at) / 48_000)],
    ["a tone at full level", (at: number) => 32_767 * Math.sin((2 * Math.PI * 3000 * at) / 48_000)],
    ["a loud square wave", (at: number) => (at % 48 < 24 ? 30_000 : -30_000)],
    ["loud noise in the middle", () => random(60_000) - 30_000],
  ])("passes without a dropped packet: %s", (_name, sample) => {
    const gate = new SoundGate();
    let admitted = 0;
    for (let number = 0; number < 5_000; number++) {
      const samples = Array.from({ length: 384 }, (_, index) => index).map((index) =>
        index % 2 === 0 ? Math.round(sample(192 * number + (index >> 1))) : 0,
      );
      for (let pair = 0; pair < 192; pair++) samples[2 * pair + 1] = samples[2 * pair];
      admitted += gate.admit(ethernetSoundPacket(number, samples), 4 * number).length;
    }
    expect(admitted).toBe(5_000);
  });
});
