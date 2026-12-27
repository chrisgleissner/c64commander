/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Unpacks the audio stream over Wi-Fi into the 48 kHz stereo PCM of the Ethernet stream.
 *
 * A Wi-Fi packet holds up to 8 ms of sound, packed without loss, mono or stereo, at 48 or 24 kHz. The rest of the
 * app reads one format only, so every packet becomes 48 kHz stereo here. `WifiSoundStream.kt` is the native twin.
 *
 * A lost packet leaves a gap of known length, which is filled with the method that docs/c64/c64u-stream-spec.md
 * gives for lost sound. The gap keeps its length, so sound and picture stay together. The player leaves out what
 * should have been heard before the packet after the gap arrived.
 */

import { ETHERNET_SOUND_BYTES } from "./ethernetPacket";
import { HalfbandUpsampler } from "./halfbandUpsampler";
import { LostSoundFiller } from "./lostSoundFiller";

export const WIFI_SOUND_BLOCK_PAIRS = 384;
export const WIFI_SOUND_MAX_BYTES = 1440;
export const WIFI_SOUND_HEADER_BYTES = 4;
/** A packet ends after an even number of pairs once it has this many complete bytes. */
const FULL_PACKET_BITS = 1424 * 8;
const BLOCKS_AHEAD = 250;
const BLOCKS_BEHIND = 16;
/** Pairs in one packet of the Ethernet stream, the unit in which the app counts lost sound. */
const PAIRS_PER_LOSS = 192;

export interface WifiSoundPacket {
  /** Number of the first pair within the block. */
  first: number;
  /** Interleaved left and right samples at the rate of the packet. */
  samples: Int16Array;
  mono: boolean;
  /** 1 at 48 kHz, 2 at 24 kHz: how many pairs of the output one pair of the packet stands for. */
  scale: 1 | 2;
}

const bitLength = (value: number): number => 32 - Math.clz32(value);

/** Decodes one packet of a known format, or returns null when it breaks the rules of the format. */
export const decodeWifiSoundPacket = (packet: Uint8Array): WifiSoundPacket | null => {
  if (
    packet.length <= WIFI_SOUND_HEADER_BYTES ||
    packet.length > WIFI_SOUND_MAX_BYTES ||
    packet.length === ETHERNET_SOUND_BYTES
  )
    return null;
  const flags = packet[2];
  if (flags >> 4 !== 0 || (flags & 6) === 6) return null;
  const mono = (flags & 4) !== 0;
  const scale = flags & 8 ? 2 : 1;
  const size = WIFI_SOUND_BLOCK_PAIRS / scale;
  const first = 2 * packet[3];
  // Only a stereo block at 48 kHz can be so long that it is divided.
  if (first >= size || (first > 0 && (flags & 12) !== 0)) return null;
  const samples = new Int16Array(2 * (size - first));
  const totalBits = packet.length * 8;
  const channels = mono ? 1 : 2;
  const value = [0, 0];
  const difference = [0, 0];
  const mean = [1024, 1024];
  let at = WIFI_SOUND_HEADER_BYTES * 8;
  let pairs = 0;

  const readBits = (count: number): number => {
    let result = 0;
    for (let done = 0; done < count;) {
      const shift = at & 7;
      const take = Math.min(8 - shift, count - done);
      result |= (((packet[at >> 3] ?? 0) >> shift) & ((1 << take) - 1)) << done;
      done += take;
      at += take;
    }
    return result;
  };

  while (pairs < size - first) {
    for (let channel = 0; channel < channels; channel++) {
      const low = bitLength(mean[channel] >> 4);
      let ones = 0;
      while (ones < 8 && at < totalBits && (packet[at >> 3] >> (at & 7)) & 1) {
        ones++;
        at++;
      }
      let coded: number;
      if (ones < 8) {
        at++;
        coded = (ones << low) | readBits(low);
      } else {
        coded = readBits(20);
      }
      if (at > totalBits) return null;
      let step = coded & 1 ? -(coded >> 1) - 1 : coded >> 1;
      if ((flags >> channel) & 1 && pairs >= 2) step += difference[channel];
      value[channel] += step;
      difference[channel] = step;
      mean[channel] += coded - (mean[channel] >> 3);
    }
    const left = value[0];
    const right = mono ? left : left + value[1];
    if (left < -32768 || left > 32767 || right < -32768 || right > 32767) return null;
    samples[2 * pairs] = left;
    samples[2 * pairs + 1] = right;
    pairs++;
    if ((pairs & 1) === 0 && at >= FULL_PACKET_BITS) break;
  }
  // A block is divided into two packets at most.
  if (first > 0 && pairs < size - first) return null;
  // The packet has to end here, and the unused bits of its last byte are 0.
  const used = (at + 7) >> 3;
  // Wi-Fi sound adds a zero byte to avoid the Ethernet length.
  const padded = used === ETHERNET_SOUND_BYTES;
  if (used + (padded ? 1 : 0) !== packet.length || (padded && packet[used] !== 0)) return null;
  if ((at & 7) !== 0 && packet[at >> 3] >> (at & 7) !== 0) return null;
  return { first, samples: samples.subarray(0, 2 * pairs), mono, scale };
};

export class WifiSoundStream {
  /** Lost sound in units of 4 ms, the length of an Ethernet packet. */
  lostPackets = 0;
  /** Pairs at 48 kHz that were made up to fill gaps. */
  filledPairs = 0;
  /** Packets that do not follow the format. */
  ignored = 0;
  /** The number of a sound format that this app cannot decode, or null. */
  unknownFormat: number | null = null;
  /** Whether the newest block is mono, or null before the first one. */
  mono: boolean | null = null;

  private block: number | null = null;
  /** All positions within a block count in pairs at 48 kHz, whatever the rate of the packet. */
  private received = 0;
  private lostPairs = 0;
  private afterUnknown = false;
  private readonly upsampler = new HalfbandUpsampler();
  private readonly filler = new LostSoundFiller();

  /** The sound to play after this packet, with the gap before it filled, or null when the packet adds nothing. */
  ingest(packet: Uint8Array): Int16Array | null {
    if (packet.length < WIFI_SOUND_HEADER_BYTES) {
      this.ignored += 1;
      return null;
    }
    const number = packet[0] | (packet[1] << 8);
    const format = packet[2] >> 4;
    const decoded = format === 0 ? decodeWifiSoundPacket(packet) : null;
    if (format === 0 && !decoded) {
      this.ignored += 1;
      return null;
    }
    const scale = decoded?.scale ?? 1;
    const first = (decoded?.first ?? 0) * scale;
    let missing = 0;
    let continues = !this.afterUnknown;
    if (this.block !== null) {
      const step = (number - this.block) & 0xffff;
      if (step === 0) {
        if (first === 0 || first < this.received) return null;
        missing = first - this.received;
      } else if (step > 0xffff - BLOCKS_BEHIND) {
        return null;
      } else if (step <= BLOCKS_AHEAD) {
        missing = WIFI_SOUND_BLOCK_PAIRS - this.received + (step - 1) * WIFI_SOUND_BLOCK_PAIRS + first;
      } else {
        continues = false;
      }
    }
    this.block = number;
    if (format !== 0) {
      this.unknownFormat = format;
      this.afterUnknown = true;
      this.mono = null;
      this.received = WIFI_SOUND_BLOCK_PAIRS;
      return this.output(missing, new Int16Array(2 * WIFI_SOUND_BLOCK_PAIRS), false);
    }
    this.unknownFormat = null;
    this.afterUnknown = false;
    this.mono = decoded!.mono;
    if (missing > 0 || !continues || scale === 1) this.upsampler.reset();
    const samples = scale === 2 ? this.upsampler.process(decoded!.samples) : decoded!.samples;
    this.received = first + samples.length / 2;
    return this.output(missing, samples, continues);
  }

  /** The last sound was not played, so nothing of it may fill the next gap. */
  forgetSound(): void {
    this.filler.reset();
  }

  reset(): void {
    this.lostPackets = 0;
    this.filledPairs = 0;
    this.ignored = 0;
    this.unknownFormat = null;
    this.mono = null;
    this.block = null;
    this.received = 0;
    this.lostPairs = 0;
    this.afterUnknown = false;
    this.upsampler.reset();
    this.filler.reset();
  }

  private output(missing: number, next: Int16Array, continues: boolean): Int16Array {
    if (missing === 0) return continues ? this.filler.append(next) : this.filler.join(next);
    this.lostPairs += missing;
    this.lostPackets = Math.ceil(this.lostPairs / PAIRS_PER_LOSS);
    this.filledPairs += missing;
    return this.filler.fill(missing, next);
  }
}
