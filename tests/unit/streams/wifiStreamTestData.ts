import { readFileSync } from "node:fs";
import { join } from "node:path";

const fromHex = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

const vectorLines = () =>
  readFileSync(join(process.cwd(), "tests/fixtures/streams/wifiStreamVectors.txt"), "utf8")
    .split("\n")
    .filter((line) => line && !line.startsWith("#"));

export interface PictureVector {
  name: string;
  sha256: string;
  code: Uint8Array;
}

export interface SoundVector {
  name: string;
  rate: number;
  sha256: string;
  packets: Uint8Array[];
}

/** The pictures of the vectors that the firmware repository shares with every client. */
export const pictureVectors = (): PictureVector[] => {
  const vectors: (Omit<PictureVector, "code"> & { hex: string })[] = [];
  let inPicture = false;
  for (const line of vectorLines()) {
    const [kind, name, , sha256] = line.split(" ");
    if (kind === "picture") vectors.push({ name, sha256, hex: "" });
    if (kind === "picture" || kind === "sound") inPicture = kind === "picture";
    else if (inPicture) vectors[vectors.length - 1].hex += line;
  }
  return vectors.map(({ hex, ...vector }) => ({ ...vector, code: fromHex(hex) }));
};

export const soundVectors = (): SoundVector[] => {
  const vectors: SoundVector[] = [];
  let inSound = false;
  for (const line of vectorLines()) {
    const [kind, name, , rate, sha256] = line.split(" ");
    if (kind === "sound") vectors.push({ name, rate: Number(rate), sha256, packets: [] });
    if (kind === "picture" || kind === "sound") inSound = kind === "sound";
    else if (inSound) vectors[vectors.length - 1].packets.push(fromHex(line));
  }
  return vectors;
};

/** The format that the list of streams names for a stream. The debug stream has none. */
export const encodingOf = (stream: string, link: string): string | undefined =>
  ({
    "video/ethernet": "raw",
    "audio/ethernet": "pcm",
    "video/wifi": "context",
    "audio/wifi": "rice",
  })[`${stream}/${link}`];

/** One byte per pixel, as the hashes of the vectors are made. */
export const colorNumbers = (frame: Uint8Array): Uint8Array => {
  const pixels = new Uint8Array(frame.length * 2);
  frame.forEach((pair, index) => {
    pixels[2 * index] = pair & 15;
    pixels[2 * index + 1] = pair >> 4;
  });
  return pixels;
};

/** The packets that carry one picture over Wi-Fi. */
export const picturePackets = (
  code: Uint8Array,
  options: { seq: number; frame: number; lines: number },
): Uint8Array[] => {
  const count = Math.max(1, Math.ceil(code.length / 1440));
  return Array.from({ length: count }, (_, index) => {
    const body = code.subarray(index * 1440, (index + 1) * 1440);
    const packet = new Uint8Array(12 + body.length);
    const view = new DataView(packet.buffer);
    const last = index === count - 1;
    view.setUint16(0, (options.seq + index) & 0xffff, true);
    view.setUint16(2, options.frame & 0xffff, true);
    view.setUint16(4, index | (last ? 0x8000 : 0), true);
    view.setUint16(6, 384, true);
    packet[8] = last ? options.lines / 2 : 0;
    packet[9] = 4;
    packet[10] = 2;
    packet.set(body, 12);
    return packet;
  });
};

class BitWriter {
  private readonly bytes: number[] = [];
  length = 0;
  write(value: number, count: number): void {
    for (let bit = 0; bit < count; bit++, this.length++) {
      if ((this.length & 7) === 0) this.bytes.push(0);
      if ((value >> bit) & 1) this.bytes[this.length >> 3] |= 1 << (this.length & 7);
    }
  }
  toBytes(): number[] {
    return this.bytes;
  }
}

/** A sound packet of the Ethernet stream that starts with `samples` and goes on in silence. */
export const ethernetSoundPacket = (seq: number, samples: number[] = []): Uint8Array => {
  const packet = new Uint8Array(770);
  const view = new DataView(packet.buffer);
  view.setUint16(0, seq & 0xffff, true);
  samples.forEach((sample, index) => view.setInt16(2 + 2 * index, sample, true));
  return packet;
};

/** A Wi-Fi block that is cut to the length of a sound packet of the Ethernet stream. No complete one has it. */
export const wifiSoundOfEthernetLength = (number: number): Uint8Array => {
  let state = 1;
  for (let level = 20; level < 400; level++) {
    const noise = Int16Array.from({ length: 768 }, () => {
      state = (state * 48271) % 0x7fffffff;
      return (state % level) - (level >> 1);
    });
    const packets = soundPackets(number, noise);
    if (packets.length === 1 && packets[0].length === 771) return packets[0].subarray(0, 770);
  }
  throw new Error("No block of this length was found");
};

/** Packs one block of interleaved stereo sound without prediction: one packet, or two when the block is too long. */
export const soundPackets = (
  number: number,
  samples: Int16Array,
  options: { mono?: boolean; halfRate?: boolean } = {},
): Uint8Array[] => {
  const pairs = samples.length / 2;
  const packets: Uint8Array[] = [];
  for (let from = 0; from < pairs;) {
    const bits = new BitWriter();
    const before = [0, 0];
    const mean = [1024, 1024];
    let pair = from;
    while (pair < pairs) {
      const left = samples[2 * pair];
      const right = samples[2 * pair + 1];
      const values = options.mono ? [Math.floor((left + right) / 2)] : [left, right - left];
      values.forEach((value, channel) => {
        const error = value - before[channel];
        before[channel] = value;
        const coded = error < 0 ? -2 * error - 1 : 2 * error;
        const low = 32 - Math.clz32(mean[channel] >> 4);
        if (coded >> low < 8) {
          bits.write((1 << (coded >> low)) - 1, (coded >> low) + 1);
          bits.write(coded, low);
        } else {
          bits.write(0xff, 8);
          bits.write(coded, 20);
        }
        mean[channel] += coded - (mean[channel] >> 3);
      });
      pair++;
      if ((pair - from) % 2 === 0 && 32 + bits.length >= 1424 * 8) break;
    }
    const flags = (options.mono ? 4 : 0) | (options.halfRate ? 8 : 0);
    const packet = [number & 0xff, (number >> 8) & 0xff, flags, from / 2, ...bits.toBytes()];
    if (packet.length === 770) packet.push(0); // the length of an Ethernet packet
    packets.push(Uint8Array.from(packet));
    from = pair;
  }
  return packets;
};

/** A tone that starts at `from` pairs into the sound, half as loud on the right. */
export const tone = (from: number, pairs: number, options: { period?: number; level?: number } = {}): Int16Array => {
  const samples = new Int16Array(2 * pairs);
  for (let pair = 0; pair < pairs; pair++) {
    const value = Math.round(
      (options.level ?? 8000) * Math.sin((2 * Math.PI * (from + pair)) / (options.period ?? 109.4)),
    );
    samples[2 * pair] = value;
    samples[2 * pair + 1] = Math.trunc(value / 2);
  }
  return samples;
};
