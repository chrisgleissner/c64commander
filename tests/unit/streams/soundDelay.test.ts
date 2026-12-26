/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * How far the sound of the web player lags behind the packets, from the received packet to the scheduled sound. Lost
 * and late packets must not add to it, because the delay would stay for as long as the stream runs.
 */

import { describe, expect, it, vi } from "vitest";
import { AudioMirrorPlayer, type MinimalAudioContext } from "@/lib/streams/audioPlayer";
import { AudioPlaybackBuffer } from "@/lib/streams/audioPlaybackBuffer";
import { AudioBatcher, parseAudioPacket } from "@/lib/streams/audioStream";
import type { StreamLink } from "@/lib/streams/streamLink";
import { StreamLinkRouter } from "@/lib/streams/streamLinkRouter";
import { SoundPacketizer } from "@/lib/streams/wifiDatagramRouter";
import { soundPackets, tone } from "./wifiStreamTestData";

vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

const BLOCK_MS = 8;
const BLOCKS = 3000;

interface Faults {
  /** Blocks that never arrive: the first one and how many. */
  lost?: Record<number, number>;
  /** Blocks that arrive together with the last one of them. */
  held?: Record<number, number>;
  /** How much faster than the blocks the output runs. */
  drift?: number;
}

const play = async (link: StreamLink, { lost = {}, held = {}, drift = 0 }: Faults) => {
  let now = 0;
  const sounds: { at: number; end: number }[] = [];
  const context = {
    get currentTime() {
      return (now * (1 + drift)) / 1000;
    },
    destination: {},
    createBuffer: (_channels: number, length: number, rate: number) => ({
      duration: length / rate,
      getChannelData: () => new Float32Array(length),
    }),
    createBufferSource() {
      return {
        buffer: null as { duration: number } | null,
        connect: () => undefined,
        start(at: number, offset = 0) {
          sounds.push({ at, end: at + this.buffer!.duration - offset });
        },
      };
    },
  };
  const player = new AudioMirrorPlayer(() => context as unknown as MinimalAudioContext);
  await player.start();
  const batcher = new AudioBatcher();
  const buffer = new AudioPlaybackBuffer({
    delayMs: 5,
    emit: (body) => {
      const chunk = batcher.pushBody(body);
      if (chunk) player.playChunk(chunk);
    },
  });
  const router = new StreamLinkRouter("audio", {
    onDatagram: (packet, arrivalMs) => {
      const parsed = parseAudioPacket(packet)!;
      buffer.push(parsed.seq, parsed.body, arrivalMs);
    },
    onFrame: () => undefined,
    onPalette: () => undefined,
  });
  await router.setLink(link);
  const wired = new SoundPacketizer();
  const delays: number[] = [];
  let missing = 0;
  let waiting = 0;
  let late: Uint8Array[] = [];
  for (let block = 0; block < BLOCKS; block++) {
    now = (block + 1) * BLOCK_MS;
    const sound = tone(block * 384, 384);
    const packets = link === "wifi" ? soundPackets(block, sound) : wired.push(sound).map((packet) => packet.slice());
    missing = lost[block] ?? missing;
    waiting = held[block] ?? waiting;
    if (missing > 0) missing--;
    else late.push(...packets);
    if (waiting > 0 && --waiting > 0) continue;
    late.forEach((packet) => router.route(packet, now));
    late = [];
    if (block % 300 === 299) delays.push(Math.round(player.bufferedMs));
  }
  const overlaps = sounds.filter((sound, index) => index > 0 && sound.at < sounds[index - 1].end - 1e-6);
  return { delays, overlaps: overlaps.length, underruns: player.underrunCount };
};

const every300 = (blocks: number) => Object.fromEntries(Array.from({ length: 9 }, (_, i) => [350 + 300 * i, blocks]));

describe.each(["wifi", "ethernet"] as const)("the delay of the web player (%s)", (link) => {
  it.each<[string, Faults]>([
    ["one gap of 136 ms", { lost: { 400: 17 } }],
    ["nine gaps of 24 ms", { lost: every300(3) }],
    ["nine gaps of 1 s", { lost: every300(125) }],
    ["nine times 1 s of packets that arrive at once", { held: every300(125) }],
    ["packets that come 48 ms late", { held: every300(6) }],
  ])("stays the same after %s", async (_name, faults) => {
    const undisturbed = (await play(link, {})).delays;
    const { delays, overlaps } = await play(link, faults);
    expect(delays).toEqual(undisturbed);
    expect(overlaps).toBe(0);
  });

  it("builds up again when the output runs faster than the C64", async () => {
    const { underruns, delays } = await play(link, { drift: 0.01 });
    // 240 ms of drift need a new start each time the 80 ms are used up, not a cut in every chunk.
    expect(underruns).toBeGreaterThan(0);
    expect(underruns).toBeLessThanOrEqual(6);
    delays.forEach((delay) => expect(delay).toBeLessThanOrEqual(120));
  });
});
