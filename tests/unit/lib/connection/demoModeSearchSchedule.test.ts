/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { FIRST_DEMO_SEARCH_DELAY_MS, nextDemoSearchDelayMs } from "@/lib/connection/demoModeSearchSchedule";
import { getOfflineDiscoverySweepGapMs, OFFLINE_DISCOVERY_SWEEP_MAX_GAP_MS } from "@/lib/query/c64PollingGovernance";

describe("nextDemoSearchDelayMs", () => {
  it.each([true, false])("makes the first search 30 s after Demo Mode starts (chosen deliberately: %s)", (chosen) => {
    expect(nextDemoSearchDelayMs(0, chosen)).toBe(30_000);
    expect(FIRST_DEMO_SEARCH_DELAY_MS).toBe(30_000);
  });

  it("follows the offline gaps after Demo Mode that was only accepted", () => {
    const gaps = [1, 2, 3, 4, 5, 6, 7].map((run) => nextDemoSearchDelayMs(run, false));

    expect(gaps).toEqual([1, 2, 3, 4, 5, 6, 7].map(getOfflineDiscoverySweepGapMs));
    expect(gaps[0]).toBe(5 * 60_000);
    expect(gaps[gaps.length - 1]).toBe(OFFLINE_DISCOVERY_SWEEP_MAX_GAP_MS);
  });

  it("uses the longest gap after every search when the user chose Demo Mode", () => {
    for (const run of [1, 2, 3, 10]) {
      expect(nextDemoSearchDelayMs(run, true)).toBe(30 * 60_000);
    }
  });
});
