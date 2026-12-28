/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { HvscCacheStatus, HvscStatus } from "./hvscTypes";

export type HvscCachedIngestionOptions = { reinstall?: boolean };

type ArchivePlan = { type: "baseline" | "update"; version: number };

export const planCachedHvscArchives = (
  cache: HvscCacheStatus,
  current: HvscStatus,
  { reinstall = false }: HvscCachedIngestionOptions,
): ArchivePlan[] => {
  const baseline = cache.baselineVersion;
  const updatesAfter = (version: number): ArchivePlan[] =>
    cache.updateVersions.filter((update) => update > version).map((update) => ({ type: "update", version: update }));

  if (!reinstall && current.installedVersion) {
    const updates = updatesAfter(current.installedVersion);
    if (updates.length) return updates;
    if (baseline && baseline <= (current.installedBaselineVersion ?? 0)) return [];
  }

  if (!baseline) throw new Error("No cached HVSC archives available.");

  const updates = updatesAfter(baseline);
  if (reinstall) {
    // Replacing the baseline also removes installed updates. Verify that the cache can restore them.
    for (let version = baseline + 1; version <= current.installedVersion; version += 1) {
      if (!cache.updateVersions.includes(version)) {
        throw new Error(`Cannot reinstall HVSC from cache: update #${version} is missing.`);
      }
    }
  }
  return [{ type: "baseline", version: baseline }, ...updates];
};
