/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { expect, it } from "vitest";
import { LostSoundFiller } from "@/lib/streams/lostSoundFiller";

const PAIRS_PER_MS = 48;
let state = 1;
const random = (below: number): number => {
  state = (state * 48271) % 0x7fffffff;
  return state % below;
};
const noise = (ms: number, left: number, right: number) =>
  Int16Array.from({ length: 2 * ms * PAIRS_PER_MS }, (_, at) => {
    const level = at % 2 === 0 ? left : right;
    return level === 0 ? 0 : random(2 * level) - level;
  });
const peakOf = (sound: Int16Array, side: number) =>
  sound.reduce((peak, value, at) => (at % 2 === side ? Math.max(peak, Math.abs(value)) : peak), 0);

it("keeps each side below what it was in the last 20 ms, also after louder sound", () => {
  for (let round = 0; round < 200; round++) {
    const filler = new LostSoundFiller();
    filler.append(noise(10 + random(80), 32_000, 32_000));
    const recent = noise(20, 1 + random(3_000), random(300));
    filler.append(recent);
    const gap = PAIRS_PER_MS * (1 + random(60));
    const filled = filler.fill(gap, new Int16Array(768));
    for (const side of [0, 1]) expect(peakOf(filled, side)).toBeLessThanOrEqual(peakOf(recent, side));
  }
});

it("takes the step to other sound out of one side without a trace on the other", () => {
  const filler = new LostSoundFiller();
  filler.append(noise(1, 20_000, 0));
  expect(peakOf(filler.join(new Int16Array(768)), 1)).toBe(0);
});
