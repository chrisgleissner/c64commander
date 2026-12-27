/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { buildHvscArchiveDiscoveryEvent } from "@/lib/hvsc/hvscArchiveProgress";
import type { HvscReleaseStatus } from "@/lib/hvsc/hvscReleaseService";

const listing: HvscReleaseStatus = {
  baselineVersion: 86,
  updateVersion: 87,
  baseUrl: "https://example.com/hvsc/",
  simulated: false,
  baselineDates: { 86: "2026-12-24" },
  updateDates: { 87: "2027-06-26" },
};

describe("buildHvscArchiveDiscoveryEvent", () => {
  it("names a full download with its own release date", () => {
    const event = buildHvscArchiveDiscoveryEvent({ type: "baseline", version: 86 }, "full.7z", 0, 2, listing);

    expect(event.message).toBe("Preparing HVSC 86");
    expect(event.archiveRelease).toEqual({ type: "baseline", version: 86, date: "2026-12-24" });
  });

  it("names an update with the update's release date", () => {
    const event = buildHvscArchiveDiscoveryEvent({ type: "update", version: 87 }, "update.7z", 1, 2, listing);

    expect(event.message).toBe("Preparing update 87");
    expect(event.archiveRelease).toEqual({ type: "update", version: 87, date: "2027-06-26" });
  });

  it("gives no date for an archive prepared from the cache without a listing", () => {
    const event = buildHvscArchiveDiscoveryEvent({ type: "baseline", version: 86 }, "full.7z", 0, 1);

    expect(event.message).toBe("Preparing cached full.7z");
    expect(event.archiveRelease).toEqual({ type: "baseline", version: 86 });
  });
});
