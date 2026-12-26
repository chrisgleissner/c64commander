import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { WifiSoundStream, decodeWifiSoundPacket } from "@/lib/streams/wifiSoundStream";
import { soundPackets, soundVectors, tone } from "./wifiStreamTestData";

const BLOCK = 384;
/** The largest step between two samples of the test tone. */
const TONE_STEP = (8000 * 2 * Math.PI) / 109.4;

const pcmHash = (parts: Int16Array[]) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(Buffer.from(part.buffer, part.byteOffset, part.byteLength));
  return hash.digest("hex");
};

const joined = (parts: (Int16Array | null)[]) => {
  const present = parts.filter((part): part is Int16Array => part !== null);
  const all = new Int16Array(present.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of present) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};

const largestStep = (sound: Int16Array, channel: number) => {
  let largest = 0;
  for (let at = channel + 2; at < sound.length; at += 2) {
    largest = Math.max(largest, Math.abs(sound[at] - sound[at - 2]));
  }
  return largest;
};

const peak = (sound: Int16Array) => sound.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0);

const toneBlock = (block: number, options: Parameters<typeof soundPackets>[2] = {}) =>
  soundPackets(block, tone(block * BLOCK, BLOCK), options);

/** White noise does not fit in one packet, so its blocks are divided. */
const noiseBlock = (block: number) => {
  const samples = new Int16Array(2 * BLOCK);
  let state = 12345 + block;
  for (let at = 0; at < samples.length; at++) {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    samples[at] = ((state >> 8) & 0x7fff) - 16384;
  }
  return { samples, packets: soundPackets(block, samples) };
};

describe("decodeWifiSoundPacket", () => {
  it.each(soundVectors().map((vector) => [vector.name, vector] as const))(
    "decodes the shared vector %s exactly",
    (_name, vector) => {
      const packets = vector.packets.map((packet) => decodeWifiSoundPacket(packet));
      expect(packets.every((packet) => packet?.scale === (vector.rate === 24000 ? 2 : 1))).toBe(true);
      expect(pcmHash(packets.map((packet) => packet!.samples))).toBe(vector.sha256);
    },
  );

  it("takes one more byte of 0 where a packet would have the 770 bytes of an Ethernet packet", () => {
    const packet = soundVectors().find(({ name }) => name === "reserved")!.packets[0];
    expect(packet).toHaveLength(771);
    expect(decodeWifiSoundPacket(packet)?.samples).toHaveLength(768);
    expect(decodeWifiSoundPacket(packet.subarray(0, 770))).toBeNull();
    expect(decodeWifiSoundPacket(Uint8Array.from([...packet.subarray(0, 770), 1]))).toBeNull();
  });

  it("refuses packets that break the format, whatever their length", () => {
    const good = toneBlock(1)[0];
    const change = (at: number, value: number) => {
      const packet = good.slice();
      packet[at] = value;
      return packet;
    };
    expect(decodeWifiSoundPacket(good)).not.toBeNull();
    expect(decodeWifiSoundPacket(change(2, 6))).toBeNull();
    expect(decodeWifiSoundPacket(change(2, 0x10))).toBeNull();
    expect(decodeWifiSoundPacket(change(3, 192))).toBeNull();
    expect(decodeWifiSoundPacket(new Uint8Array(1441))).toBeNull();
    for (let length = 0; length < good.length; length++) {
      expect(decodeWifiSoundPacket(good.subarray(0, length))).toBeNull();
    }
    expect(decodeWifiSoundPacket(Uint8Array.from([...good, 0]))).toBeNull();
  });

  it("refuses a second packet that ends before its block does", () => {
    const [first, second] = soundPackets(
      0,
      Int16Array.from({ length: 768 }, (_, at) => (((at + 1) * 48271 * (at + 7)) % 60_013) - 30_000),
    );
    expect(second[3]).toBeGreaterThan(0);
    expect(decodeWifiSoundPacket(first)).not.toBeNull();
    expect(decodeWifiSoundPacket(second)).not.toBeNull();
    first[3] = 1;
    expect(decodeWifiSoundPacket(first)).toBeNull();
  });

  it("refuses samples that do not fit in 16 bits", () => {
    const packet = new Uint8Array(200).fill(0xff);
    packet.set([0, 0, 4, 0]);
    expect(decodeWifiSoundPacket(packet)).toBeNull();
  });
});

describe("WifiSoundStream", () => {
  it("passes complete stereo sound through unchanged", () => {
    const stream = new WifiSoundStream();
    const parts = [0, 1, 2].flatMap((block) => toneBlock(block).map((packet) => stream.ingest(packet)));
    expect(joined(parts)).toEqual(tone(0, 3 * BLOCK));
    expect(stream.lostPackets).toBe(0);
  });

  it.each([1, 2, 3, 5, 17])("fills a gap of %i lost blocks to its exact length without a click", (lost) => {
    const stream = new WifiSoundStream();
    const parts: (Int16Array | null)[] = [];
    for (let block = 0; block < 13; block++) parts.push(stream.ingest(toneBlock(block)[0]));
    const after = 13 + lost;
    for (let block = after; block < after + 3; block++) parts.push(stream.ingest(toneBlock(block)[0]));
    const sound = joined(parts);

    expect(sound.length / 2).toBe((after + 3) * BLOCK);
    expect(stream.lostPackets).toBe(2 * lost);
    expect(stream.filledPairs).toBe(lost * BLOCK);
    for (const channel of [0, 1]) expect(largestStep(sound, channel)).toBeLessThan(1.5 * TONE_STEP);
    // The sound goes on at first and has faded to silence after 40 ms.
    const gap = sound.subarray(2 * 13 * BLOCK, 2 * after * BLOCK);
    expect(peak(gap.subarray(0, 400))).toBeGreaterThan(6000);
    if (lost > 5) expect(peak(gap.subarray(2 * 1920))).toBe(0);
    // Two milliseconds after the gap the sound is the received one again.
    expect(sound.subarray(2 * (after * BLOCK + 96))).toEqual(tone(after * BLOCK + 96, 3 * BLOCK - 96));
  });

  it("continues the waveform in a short gap", () => {
    const stream = new WifiSoundStream();
    const parts: (Int16Array | null)[] = [];
    for (let block = 0; block < 14; block++) if (block !== 13) parts.push(stream.ingest(toneBlock(block)[0]));
    parts.push(stream.ingest(toneBlock(14)[0]));
    const gap = joined(parts).subarray(2 * 13 * BLOCK, 2 * 14 * BLOCK);
    const expected = tone(13 * BLOCK, BLOCK);
    for (let pair = 0; pair < BLOCK; pair += 16) {
      const level = 1 - pair / 1920;
      expect(Math.abs(gap[2 * pair] - expected[2 * pair] * level)).toBeLessThan(1000);
    }
  });

  it("fills a gap with silence when the sound before it was not played", () => {
    const stream = new WifiSoundStream();
    for (let block = 0; block < 20; block++) stream.ingest(toneBlock(block)[0]);
    stream.forgetSound();
    const sound = stream.ingest(toneBlock(22)[0])!;
    expect(sound.length).toBe(2 * 3 * BLOCK);
    expect(peak(sound.subarray(0, 2 * 2 * BLOCK))).toBe(0);
  });

  it("fades out and in when a packet is lost right after the start", () => {
    const stream = new WifiSoundStream();
    const sound = joined([stream.ingest(toneBlock(0)[0]), stream.ingest(toneBlock(3)[0])]);
    expect(sound.length / 2).toBe(4 * BLOCK);
    expect(largestStep(sound, 0)).toBeLessThan(1.5 * TONE_STEP);
    expect(peak(sound.subarray(2 * (BLOCK + 48), 2 * 3 * BLOCK))).toBe(0);
  });

  it.each([0, 1])("fills the lost packet %i of a divided block", (lostPart) => {
    const stream = new WifiSoundStream();
    const parts: (Int16Array | null)[] = [];
    for (let block = 0; block < 13; block++) parts.push(stream.ingest(toneBlock(block)[0]));
    const { samples, packets } = noiseBlock(13);
    expect(packets).toHaveLength(2);
    parts.push(stream.ingest(packets[1 - lostPart]));
    parts.push(stream.ingest(toneBlock(14)[0]));
    const sound = joined(parts);
    const split = 2 * packets[1][3];
    expect(sound.length / 2).toBe(15 * BLOCK);
    expect(stream.filledPairs).toBe(lostPart === 0 ? split : BLOCK - split);
    const start = 13 * BLOCK;
    if (lostPart === 0) {
      expect(sound.subarray(2 * (start + split + 96), 2 * (start + BLOCK))).toEqual(samples.subarray(2 * (split + 96)));
    } else {
      expect(sound.subarray(2 * start, 2 * (start + split))).toEqual(samples.subarray(0, 2 * split));
    }
  });

  it("joins a divided block, and ignores its packets when they are repeated", () => {
    const stream = new WifiSoundStream();
    const { samples, packets } = noiseBlock(7);
    const parts = [packets[0], packets[0], packets[1], packets[1], packets[0]].map((packet) => stream.ingest(packet));
    expect(parts.map((part) => part === null)).toEqual([false, true, false, true, true]);
    expect(joined(parts)).toEqual(samples);
  });

  it("changes between stereo and mono without a gap and plays mono on both sides", () => {
    const stream = new WifiSoundStream();
    const parts: (Int16Array | null)[] = [];
    const modes: (boolean | null)[] = [];
    for (let block = 0; block < 6; block++) {
      parts.push(stream.ingest(toneBlock(block, { mono: block % 2 === 1 })[0]));
      modes.push(stream.mono);
    }
    const sound = joined(parts);
    expect(modes).toEqual([false, true, false, true, false, true]);
    expect(sound.length / 2).toBe(6 * BLOCK);
    for (let pair = BLOCK; pair < 2 * BLOCK; pair++) expect(sound[2 * pair]).toBe(sound[2 * pair + 1]);
  });

  it("fills a gap across a change from stereo to mono", () => {
    const stream = new WifiSoundStream();
    const parts: (Int16Array | null)[] = [];
    for (let block = 0; block < 13; block++) parts.push(stream.ingest(toneBlock(block)[0]));
    parts.push(stream.ingest(toneBlock(15, { mono: true })[0]));
    const sound = joined(parts);
    expect(sound.length / 2).toBe(16 * BLOCK);
    for (const channel of [0, 1]) expect(largestStep(sound, channel)).toBeLessThan(1.6 * TONE_STEP);
  });

  it("doubles 24 kHz sound to 48 kHz and fills its gaps in the same way", () => {
    const stream = new WifiSoundStream();
    const slow = (block: number) =>
      soundPackets(block, tone(block * 192, 192, { period: 54.7 }), { halfRate: true })[0];
    const parts: (Int16Array | null)[] = [];
    for (const block of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 16, 17]) parts.push(stream.ingest(slow(block)));
    const sound = joined(parts);
    expect(sound.length / 2).toBe(18 * BLOCK);
    expect(stream.filledPairs).toBe(3 * BLOCK);
    for (const channel of [0, 1]) expect(largestStep(sound, channel)).toBeLessThan(1.5 * TONE_STEP);
    // The filter delays the sound by eight pairs of the packet.
    const expected = tone(0, 13 * BLOCK);
    for (let pair = 200; pair < 13 * BLOCK; pair += 7) {
      expect(Math.abs(sound[2 * pair] - expected[2 * (pair - 16)])).toBeLessThan(120);
    }
  });

  it("drops late packets and starts afresh, unfilled, when the block numbers start again", () => {
    const stream = new WifiSoundStream();
    stream.ingest(toneBlock(1000)[0]);
    expect(stream.ingest(toneBlock(999)[0])).toBeNull();
    expect(stream.ingest(toneBlock(984)[0])).toBeNull();
    expect(stream.ingest(toneBlock(0)[0])).toHaveLength(2 * BLOCK);
    expect(stream.lostPackets).toBe(0);
    expect(stream.ingest(toneBlock(1)[0])).toEqual(tone(BLOCK, BLOCK));
  });

  it("counts over the wrap of the block number", () => {
    const stream = new WifiSoundStream();
    stream.ingest(toneBlock(65535)[0]);
    expect(stream.ingest(toneBlock(0)[0])).toHaveLength(2 * BLOCK);
    expect(stream.lostPackets).toBe(0);
  });

  it("plays silence for a block of an unknown sound format and reports the format", () => {
    const stream = new WifiSoundStream();
    stream.ingest(toneBlock(0)[0]);
    const unknown = Uint8Array.from([1, 0, 0x30, 99, 1, 2, 3]);
    const silence = stream.ingest(unknown)!;
    expect(stream.unknownFormat).toBe(3);
    expect(silence.length / 2).toBe(BLOCK);
    expect(peak(silence.subarray(2 * 48))).toBe(0);
    const next = stream.ingest(toneBlock(2)[0])!;
    expect(Math.abs(next[0])).toBeLessThan(200);
    expect(stream.unknownFormat).toBeNull();
    expect(stream.lostPackets).toBe(0);
  });

  it("ignores a packet that is too short or broken and fills its place later", () => {
    const stream = new WifiSoundStream();
    stream.ingest(toneBlock(0)[0]);
    expect(stream.ingest(new Uint8Array(3))).toBeNull();
    expect(stream.ingest(toneBlock(1)[0].subarray(0, 50))).toBeNull();
    expect(stream.ignored).toBe(2);
    expect(stream.ingest(toneBlock(2)[0])).toHaveLength(4 * BLOCK);
  });
});
