/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Fills the gaps that lost packets leave in 48 kHz stereo sound.
 *
 * The sound of the last 20 ms goes on with the period, from 2 to 80 ms, that matches it best. It fades to silence
 * over 40 ms and blends into the next sound over 2 ms, and no side of it gets louder than it was in those 20 ms. A gap
 * keeps its length. `LostSoundFiller.kt` is the native
 * twin.
 */

const PAIRS_PER_MS = 48;
const MATCH_PAIRS = 20 * PAIRS_PER_MS;
const SHORTEST_PERIOD = 2 * PAIRS_PER_MS;
const LONGEST_PERIOD = 80 * PAIRS_PER_MS;
const FADE_PAIRS = 40 * PAIRS_PER_MS;
const BLEND_PAIRS = 2 * PAIRS_PER_MS;
const JOIN_PAIRS = PAIRS_PER_MS;
const HISTORY_PAIRS = MATCH_PAIRS + LONGEST_PERIOD;
/** A longer period must match better by this much, or a multiple of the true period could win. */
const BETTER_MATCH = 1e-3;

const clampSample = (value: number): number => Math.max(-32768, Math.min(32767, Math.round(value)));

export class LostSoundFiller {
  /** The newest sound, oldest pair first; the last `known` pairs are valid. */
  private readonly history = new Int16Array(2 * HISTORY_PAIRS);
  private known = 0;

  /** Notes sound that follows without a gap and returns it unchanged. */
  append(next: Int16Array): Int16Array {
    const keep = this.history.length - next.length;
    if (keep > 0) {
      this.history.copyWithin(0, next.length);
      this.history.set(next, keep);
    } else {
      this.history.set(next.subarray(-keep));
    }
    this.known = Math.min(HISTORY_PAIRS, this.known + next.length / 2);
    return next;
  }

  /** Notes sound that does not continue the sound before it, and takes the step out of its start. */
  join(next: Int16Array): Int16Array {
    return this.append(this.withoutStep(next, this.lastSample(0), this.lastSample(1)));
  }

  /** The sound for `missing` pairs, followed by `next`. */
  fill(missing: number, next: Int16Array): Int16Array {
    const out = new Int16Array(2 * missing + next.length);
    out.set(next, 2 * missing);
    const period = this.period();
    if (period === null) {
      const fade = this.withoutStep(new Int16Array(2 * missing), this.lastSample(0), this.lastSample(1));
      out.set(fade);
      out.set(this.withoutStep(next, fade[fade.length - 2], fade[fade.length - 1]), fade.length);
    } else {
      const from = HISTORY_PAIRS - period;
      const peaks = [this.peak(0), this.peak(1)];
      const end = missing + Math.min(BLEND_PAIRS, next.length / 2);
      for (let pair = 0; pair < end; pair++) {
        const level = Math.max(0, 1 - pair / FADE_PAIRS);
        const source = 2 * (from + (pair % period));
        const nextShare = pair < missing ? 0 : (pair - missing) / (end - missing - 1);
        for (let channel = 0; channel < 2; channel++) {
          const at = 2 * pair + channel;
          const before = Math.max(-peaks[channel], Math.min(peaks[channel], this.history[source + channel]));
          out[at] = clampSample(out[at] * nextShare + before * level * (1 - nextShare));
        }
      }
    }
    return this.append(out);
  }

  reset(): void {
    this.history.fill(0);
    this.known = 0;
  }

  private lastSample(channel: number): number {
    return this.known > 0 ? this.history[2 * (HISTORY_PAIRS - 1) + channel] : 0;
  }

  /** The highest level of one side in the last 20 ms. */
  private peak(channel: number): number {
    let peak = 0;
    for (let at = this.history.length - 2 * MATCH_PAIRS + channel; at < this.history.length; at += 2) {
      peak = Math.max(peak, Math.abs(this.history[at]));
    }
    return peak;
  }

  private withoutStep(samples: Int16Array, left: number, right: number): Int16Array {
    const out = samples.slice();
    const joined = Math.min(JOIN_PAIRS, samples.length / 2);
    [left, right].forEach((last, channel) => {
      const step = last - samples[channel];
      // The correction must not make the side louder than it is before and after the step.
      let peak = Math.abs(last);
      for (let pair = 0; pair < joined; pair++) peak = Math.max(peak, Math.abs(samples[2 * pair + channel]));
      for (let pair = 0; pair < joined; pair++) {
        const at = 2 * pair + channel;
        const share = 1 - (pair + 1) / JOIN_PAIRS;
        out[at] = clampSample(Math.max(-peak, Math.min(peak, samples[at] + step * share)));
      }
    });
    return out;
  }

  /** The distance at which the sound before is most similar to the last 20 ms, or null with too little sound. */
  private period(): number | null {
    if (this.known < MATCH_PAIRS + SHORTEST_PERIOD) return null;
    const sum = new Float64Array(this.known);
    const offset = HISTORY_PAIRS - this.known;
    for (let pair = 0; pair < sum.length; pair++) {
      const at = 2 * (offset + pair);
      sum[pair] = this.history[at] + this.history[at + 1];
    }
    // The search runs at half the rate, which takes a quarter of the time, and is then refined to one pair.
    const half = new Float64Array(sum.length >> 1);
    for (let index = 0; index < half.length; index++) half[index] = sum[2 * index] + sum[2 * index + 1];
    const coarse = bestDistance(half, MATCH_PAIRS / 2, SHORTEST_PERIOD / 2, LONGEST_PERIOD / 2);
    return bestDistance(
      sum,
      MATCH_PAIRS,
      Math.max(SHORTEST_PERIOD, 2 * coarse - 1),
      Math.min(LONGEST_PERIOD, 2 * coarse + 1),
    );
  }
}

/** The distance from `low` to `high` with the largest normalized correlation, the shortest of about equal ones. */
const bestDistance = (sound: Float64Array, span: number, low: number, high: number): number => {
  const start = sound.length - span;
  const energy = new Float64Array(sound.length + 1);
  for (let index = 0; index < sound.length; index++) energy[index + 1] = energy[index] + sound[index] ** 2;
  const own = energy[sound.length] - energy[start];
  let best = -2;
  let distance = low;
  for (let candidate = low; candidate <= high && candidate <= start; candidate++) {
    let product = 0;
    for (let index = start; index < sound.length; index++) product += sound[index] * sound[index - candidate];
    const power = own * (energy[sound.length - candidate] - energy[start - candidate]);
    const match = power > 0 ? product / Math.sqrt(power) : 0;
    if (match > best + BETTER_MATCH) {
      best = match;
      distance = candidate;
    }
  }
  return distance;
};
