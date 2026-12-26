/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * The last check before received sound reaches the speaker, an analysis or a recording. `SoundGate.kt` holds the native
 * twins.
 *
 * Data that is read as sound although it is none is noise at full volume, which can damage the hearing. The address of
 * the sender and the format keep it away; the checks here are for the case that they fail. Whatever is in doubt is left
 * out, like a lost packet.
 */

import { parseAudioPacket, type ParsedAudioPacket } from "./audioStream";

/** How far the number of a packet may be from the last one, which is 128 ms of sound over Ethernet. */
const NEAR_NUMBERS = 32;
const PACKETS_IN_A_ROW = 3;

interface Arrival {
  packet: Uint8Array;
  arrivalMs: number;
}

/**
 * Holds packets back until their numbers prove that they are a stream, and then gives them out in order. A packet with
 * any other number is not taken for a part of the stream.
 */
export class NumberedPackets {
  private waiting: Arrival[] = [];
  private last: number | null = null;
  private newest = -1;

  /** `blocksOfTwo` is for blocks of sound that come as two packets with one number. */
  constructor(private readonly blocksOfTwo = false) {}

  admit(packet: Uint8Array, arrivalMs: number): Arrival[] {
    const number = packet[0] | (packet[1] << 8);
    if (this.last !== null) {
      const step = ((number - this.last) << 16) >> 16;
      if (Math.abs(step) <= NEAR_NUMBERS) {
        if (step > 0) this.last = number;
        this.waiting = [];
        return [{ packet, arrivalMs }];
      }
    }
    const step = (number - this.newest) & 0xffff;
    if (step !== 1 && !(this.blocksOfTwo && step === 0)) this.waiting = [];
    this.newest = number;
    this.waiting.push({ packet, arrivalMs });
    if (this.waiting.length < PACKETS_IN_A_ROW) return [];
    this.last = number;
    const proven = this.waiting;
    this.waiting = [];
    return proven;
  }
}

/** Packed or random data has this level and more when it is read as samples. Loud music seldom does. */
const LOUD_POWER = 12_000 ** 2;
/** Samples of sound resemble the sample before them, or the other channel. Those of data resemble neither. */
const RESEMBLANCE = 0.35;

/** Whether interleaved 16-bit samples look like data that is no sound: loud, and each value unrelated to the others. */
export const looksLikeData = (pcm: Uint8Array): boolean => {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const pairs = pcm.length >> 2;
  let power = 0;
  let withPrevious = 0;
  let withOther = 0;
  let previousLeft = 0;
  let previousRight = 0;
  for (let pair = 0; pair < pairs; pair++) {
    const left = view.getInt16(4 * pair, true);
    const right = view.getInt16(4 * pair + 2, true);
    power += left * left + right * right;
    withPrevious += left * previousLeft + right * previousRight;
    withOther += 2 * left * right;
    previousLeft = left;
    previousRight = right;
  }
  return (
    power > 2 * pairs * LOUD_POWER &&
    Math.abs(withPrevious) < RESEMBLANCE * power &&
    Math.abs(withOther) < RESEMBLANCE * power
  );
};

/** Lets the packets of one sound stream through: numbered packets of 4 ms, plain 16-bit stereo. */
export class SoundGate {
  private readonly packets = new NumberedPackets();

  /** `onSilenced` hears of each packet that is left out because of its content. */
  constructor(private readonly onSilenced: () => void = () => {}) {}

  admit(packet: Uint8Array, arrivalMs: number): (ParsedAudioPacket & { arrivalMs: number })[] {
    if (!parseAudioPacket(packet)) return [];
    return this.packets.admit(packet, arrivalMs).flatMap((arrival) => {
      const sound = parseAudioPacket(arrival.packet);
      if (!sound) return [];
      if (!looksLikeData(sound.body)) return [{ ...sound, arrivalMs: arrival.arrivalMs }];
      this.onSilenced();
      return [];
    });
  }
}
