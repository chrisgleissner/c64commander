import { describe, expect, it } from "vitest";

import { planCachedHvscArchives } from "@/lib/hvsc/hvscCachedArchivePlan";
import type { HvscStatus } from "@/lib/hvsc/hvscTypes";

const installed = (installedVersion: number, installedBaselineVersion?: number | null): HvscStatus => ({
  installedVersion,
  installedBaselineVersion,
  ingestionState: "ready",
});

describe("planCachedHvscArchives", () => {
  it("installs the cached baseline and only updates newer than it for an empty library", () => {
    expect(planCachedHvscArchives({ baselineVersion: 80, updateVersions: [79, 80, 81, 82] }, installed(0), {})).toEqual(
      [
        { type: "baseline", version: 80 },
        { type: "update", version: 81 },
        { type: "update", version: 82 },
      ],
    );
  });

  it("applies only updates newer than the installed version without requiring a cached baseline", () => {
    expect(planCachedHvscArchives({ updateVersions: [80, 81, 82] }, installed(81, 80), {})).toEqual([
      { type: "update", version: 82 },
    ]);
  });

  it.each([79, 80])(
    "does nothing when cached baseline %i is already covered and no updates remain",
    (baselineVersion) => {
      expect(planCachedHvscArchives({ baselineVersion, updateVersions: [80, 81] }, installed(81, 80), {})).toEqual([]);
    },
  );

  it("installs a newer cached baseline when no updates remain", () => {
    expect(planCachedHvscArchives({ baselineVersion: 82, updateVersions: [] }, installed(81, 80), {})).toEqual([
      { type: "baseline", version: 82 },
    ]);
  });

  it.each([undefined, null])("installs the baseline when the installed baseline is %s", (installedBaselineVersion) => {
    expect(
      planCachedHvscArchives({ baselineVersion: 80, updateVersions: [] }, installed(81, installedBaselineVersion), {}),
    ).toEqual([{ type: "baseline", version: 80 }]);
  });

  it.each([0, 81])("reports missing cached archives with installed version %i", (version) => {
    expect(() => planCachedHvscArchives({ updateVersions: [] }, installed(version, 80), {})).toThrowError(
      new Error("No cached HVSC archives available."),
    );
  });

  it("reinstalls the baseline and every cached update when all installed updates can be restored", () => {
    expect(
      planCachedHvscArchives({ baselineVersion: 80, updateVersions: [80, 81, 82, 83] }, installed(82, 80), {
        reinstall: true,
      }),
    ).toEqual([
      { type: "baseline", version: 80 },
      { type: "update", version: 81 },
      { type: "update", version: 82 },
      { type: "update", version: 83 },
    ]);
  });

  it("reports the first missing installed update rather than planning a destructive reinstall", () => {
    expect(() =>
      planCachedHvscArchives({ baselineVersion: 80, updateVersions: [81, 83] }, installed(83, 80), { reinstall: true }),
    ).toThrowError(new Error("Cannot reinstall HVSC from cache: update #82 is missing."));
  });

  it("reinstalls without updates when the cached baseline covers the installed version", () => {
    expect(
      planCachedHvscArchives({ baselineVersion: 82, updateVersions: [] }, installed(81, 80), { reinstall: true }),
    ).toEqual([{ type: "baseline", version: 82 }]);
  });
});
