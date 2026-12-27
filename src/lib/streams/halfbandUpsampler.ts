/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** Doubles the rate of 24 kHz stereo sound with a half-band filter of 16 taps, which delays it by a third of a millisecond. */

const TAPS = 16;

/** The taps for the new samples between two old ones: a windowed sinc, scaled so that a constant stays the same. */
const midpointTaps = (): Float64Array => {
  const taps = new Float64Array(TAPS);
  let sum = 0;
  for (let index = 0; index < TAPS; index++) {
    const distance = index - (TAPS - 1) / 2;
    const window = Math.cos((Math.PI * distance) / (TAPS + 1)) ** 2;
    taps[index] = (Math.sin(Math.PI * distance) / (Math.PI * distance)) * window;
    sum += taps[index];
  }
  return taps.map((tap) => tap / sum);
};

const clampSample = (value: number): number => Math.max(-32768, Math.min(32767, Math.round(value)));

export class HalfbandUpsampler {
  private readonly taps = midpointTaps();
  /** The last `TAPS - 1` pairs of the packet before. */
  private readonly tail = new Int16Array(2 * (TAPS - 1));
  private primed = false;

  process(samples: Int16Array): Int16Array {
    if (!this.primed) {
      // As if the first pair had been there before, so that the sound does not start with a step.
      for (let index = 0; index < this.tail.length; index++) this.tail[index] = samples[index & 1] ?? 0;
      this.primed = true;
    }
    const joined = new Int16Array(this.tail.length + samples.length);
    joined.set(this.tail);
    joined.set(samples, this.tail.length);
    const out = new Int16Array(2 * samples.length);
    for (let index = 0; index < samples.length; index++) {
      let sum = 0;
      for (let tap = 0; tap < TAPS; tap++) sum += this.taps[tap] * joined[index + 2 * tap];
      const channel = index & 1;
      const at = 2 * (index - channel) + channel;
      out[at] = joined[index + TAPS - 2];
      out[at + 2] = clampSample(sum);
    }
    this.tail.set(joined.subarray(joined.length - this.tail.length));
    return out;
  }

  reset(): void {
    this.primed = false;
  }
}
