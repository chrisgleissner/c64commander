/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTuneStartDetector } from "../../../tools/hil/tune_start.mjs";

/** The reading the gate starts recording on, and how many it needed; null when it never starts. */
const startsOn = (stale: number, readings: Array<number | null>) => {
  const started = createTuneStartDetector(stale);
  const index = readings.findIndex((seconds) => started(seconds));
  return index < 0 ? null : { index, seconds: readings[index] };
};

describe("waiting for the tune's own clock", () => {
  it("accepts a new tune when the previous clock was left at 0:01", () => {
    expect(startsOn(1, [1, 1, 0, 0, 1, 2, 2, 3])).toEqual({ index: 4, seconds: 1 });
  });

  it("accepts a new tune whose first reading of 0:01 fell between two polls", () => {
    expect(startsOn(2, [2, 0, 2, 3])).toEqual({ index: 2, seconds: 2 });
  });

  it("does not start on the previous tune's clock while it still runs", () => {
    expect(startsOn(27, [27, 28, 28, 29])).toBeNull();
    expect(startsOn(27, [27, 28, 0, 0, 1])).toEqual({ index: 4, seconds: 1 });
  });

  it("does not start on the new tune's standing 0:00", () => {
    expect(startsOn(12, [12, 0, 0, 0])).toBeNull();
    expect(startsOn(0, [0, 0, 0])).toBeNull();
  });

  it("starts from a clock that already read 0:00", () => {
    expect(startsOn(0, [0, 0, 1])).toEqual({ index: 2, seconds: 1 });
  });

  it("ignores a reading that is not a time", () => {
    expect(startsOn(1, [1, null, 0, null, 1])).toEqual({ index: 4, seconds: 1 });
  });

  it("is what the merge gate waits on", () => {
    expect(readFileSync("tools/hil/merge_gate.mjs", "utf8")).toContain("createTuneStartDetector(staleSeconds)");
  });
});
