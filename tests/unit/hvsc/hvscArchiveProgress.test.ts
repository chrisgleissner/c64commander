/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import {
  applyHvscProgressToStageSummary,
  buildHvscArchiveDiscoveryEvent,
  shouldApplyHvscProgressToStageSummary,
  shouldUpdateHvscProgressSummary,
} from "@/lib/hvsc/hvscArchiveProgress";
import { getDefaultHvscStatusSummary } from "@/lib/hvsc/hvscStatusStore";
import type { HvscProgressEvent } from "@/lib/hvsc/hvscTypes";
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

const progress = (fields: Partial<HvscProgressEvent>): HvscProgressEvent => ({
  ingestionId: "i",
  stage: "download",
  message: "m",
  ...fields,
});

describe("HVSC progress summary", () => {
  it("names a release the listing gives no date for", () => {
    const undated = { ...listing, baselineDates: undefined, updateDates: undefined };

    for (const type of ["baseline", "update"] as const) {
      const event = buildHvscArchiveDiscoveryEvent({ type, version: 86 }, "a.7z", 0, 1, undated);
      expect(event.archiveRelease).toEqual({ type, version: 86, date: undefined });
    }
  });

  it("updates the summary for a throttled event only when it carries a count", () => {
    expect(shouldUpdateHvscProgressSummary(progress({}), false)).toBe(false);
    expect(shouldUpdateHvscProgressSummary(progress({}), true)).toBe(true);
    for (const field of ["downloadedBytes", "totalBytes", "processedCount", "totalCount"] as const) {
      expect(shouldUpdateHvscProgressSummary(progress({ [field]: 0 }), false)).toBe(true);
    }
  });

  it("applies a throttled event that starts, ends or names a release", () => {
    expect(shouldApplyHvscProgressToStageSummary(progress({}), false)).toBe(false);
    expect(shouldApplyHvscProgressToStageSummary(progress({}), true)).toBe(true);
    const significant: Partial<HvscProgressEvent>[] = [
      { stage: "start" },
      { archiveRelease: { type: "baseline", version: 86 } },
      { statusToken: "done" },
      { statusToken: "error" },
    ];
    for (const fields of significant) {
      expect(shouldApplyHvscProgressToStageSummary(progress(fields), false)).toBe(true);
    }
  });

  it("keeps the release until another is named or a new run starts", () => {
    const release = { type: "baseline", version: 86 } as const;
    const named = applyHvscProgressToStageSummary(
      getDefaultHvscStatusSummary(),
      progress({ archiveRelease: release }),
      1,
    );

    expect(applyHvscProgressToStageSummary(named, progress({}), 2).archiveRelease).toEqual(release);
    expect(applyHvscProgressToStageSummary(named, progress({ stage: "start" }), 2).archiveRelease).toBeNull();
  });
});
