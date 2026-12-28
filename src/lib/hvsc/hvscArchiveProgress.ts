/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { HvscReleaseStatus } from "./hvscReleaseService";
import { applyHvscStageEvent } from "./hvscStageMetrics";
import type { HvscStatusSummary } from "./hvscStatusStore";
import type { HvscArchiveRelease, HvscProgressEvent } from "./hvscTypes";

export const buildHvscArchiveDiscoveryEvent = (
  plan: HvscArchiveRelease,
  archiveName: string,
  processedCount: number,
  totalCount: number,
  release?: HvscReleaseStatus,
): Omit<HvscProgressEvent, "ingestionId"> => {
  const dates = plan.type === "baseline" ? release?.baselineDates : release?.updateDates;
  return {
    stage: "archive_discovery",
    message: release
      ? `Preparing ${plan.type === "baseline" ? "HVSC" : "update"} ${plan.version}`
      : `Preparing cached ${archiveName}`,
    archiveName,
    archiveRelease: release ? { ...plan, date: dates?.[plan.version] } : plan,
    processedCount,
    totalCount,
  };
};

export const shouldUpdateHvscProgressSummary = (event: HvscProgressEvent, shouldUpdate: boolean) =>
  shouldUpdate ||
  typeof event.downloadedBytes === "number" ||
  typeof event.totalBytes === "number" ||
  typeof event.processedCount === "number" ||
  typeof event.totalCount === "number";

export const shouldApplyHvscProgressToStageSummary = (event: HvscProgressEvent, shouldUpdateSummary: boolean) =>
  shouldUpdateSummary ||
  event.stage === "start" ||
  Boolean(event.archiveRelease) ||
  event.statusToken === "done" ||
  event.statusToken === "error";

export const applyHvscProgressToStageSummary = (
  summary: HvscStatusSummary,
  event: HvscProgressEvent,
  nowMs: number,
): HvscStatusSummary => ({
  ...summary,
  archiveRelease: event.stage === "start" ? null : (event.archiveRelease ?? summary.archiveRelease),
  stages: applyHvscStageEvent(summary.stages, event, nowMs),
});
