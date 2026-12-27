/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addErrorLog } from "@/lib/logging";
import { SIDCORR_RELEASE_TAG } from "@/lib/sidRadio/sidcorrRelease";
import type { StationSeed } from "@/lib/sidRadio/stationEngine";

/**
 * Persisted active-station descriptor (spec §6.3, D15). Only the tiny tuple
 * needed to **recompute an identical continuation** on restart is stored — never
 * the full scored queue. The engine is deterministic in
 * `(seed, recent, rankingSnapshot, shuffleSeed, exclude)`, so replaying with the
 * same tuple + the saved exclude set resumes exactly where the user left off.
 */
export interface SidRadioSessionDescriptor {
  seedKind: "song" | "style" | "taste" | "collection";
  seedLabel: string;
  seed: StationSeed;
  styleFilter: number | null;
  shuffleSeed: number;
  rankingSnapshotId: string;
  excludeOrdinals: number[];
  /**
   * The most recently played ordinals, most recent first — the aim of the drifting query.
   *
   * Absent in sessions written before the query could drift. Those resume from the tail of
   * `excludeOrdinals`, which for such a session genuinely was the consumption order, so an in-flight
   * station survives the upgrade rather than snapping back to its original seed.
   */
  recentOrdinals?: number[];
}

/**
 * The recent-ordinal window a saved session resumes with.
 *
 * Reversed because `excludeOrdinals` is oldest-first and the engine wants most-recent-first.
 */
export const resumeRecentOrdinals = (descriptor: SidRadioSessionDescriptor, window: number): number[] =>
  descriptor.recentOrdinals ?? descriptor.excludeOrdinals.slice(-window).reverse();

const SESSION_KEY = "c64u_sid_radio_session";

export const saveSidRadioSession = (descriptor: SidRadioSessionDescriptor): void => {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ ...descriptor, bundleTag: SIDCORR_RELEASE_TAG }));
  } catch (error) {
    addErrorLog("Failed to persist SID Radio session", { error: (error as Error).message });
  }
};

export const loadSidRadioSession = (): SidRadioSessionDescriptor | null => {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const { bundleTag, ...parsed } = JSON.parse(raw) as SidRadioSessionDescriptor & { bundleTag?: string };
    if (!parsed.seed || !Array.isArray(parsed.excludeOrdinals)) {
      return null;
    }
    // An ordinal names a track of one bundle only. The seed is an MD5 and stays valid.
    return bundleTag === SIDCORR_RELEASE_TAG ? parsed : { ...parsed, excludeOrdinals: [], recentOrdinals: [] };
  } catch (error) {
    addErrorLog("Failed to read SID Radio session", { error: (error as Error).message });
    return null;
  }
};

export const clearSidRadioSession = (): void => {
  if (typeof localStorage === "undefined") return;
  localStorage.removeItem(SESSION_KEY);
};
