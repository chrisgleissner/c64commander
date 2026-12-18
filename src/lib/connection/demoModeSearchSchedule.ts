/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getOfflineDiscoverySweepGapMs, OFFLINE_DISCOVERY_SWEEP_MAX_GAP_MS } from "@/lib/query/c64PollingGovernance";

export const FIRST_DEMO_SEARCH_DELAY_MS = 30_000;
export const DEMO_SEARCH_RETRY_AFTER_SKIP_MS = 30_000;

/**
 * How long to wait before the next search for a C64 while Demo Mode is active. The first search comes soon after
 * Demo Mode starts. After that, Demo Mode that was only accepted follows the offline schedule, and Demo Mode the
 * user chose is searched as rarely as the schedule ever allows.
 */
export const nextDemoSearchDelayMs = (searchesRun: number, chosenDeliberately: boolean): number => {
  if (searchesRun <= 0) return FIRST_DEMO_SEARCH_DELAY_MS;
  return chosenDeliberately ? OFFLINE_DISCOVERY_SWEEP_MAX_GAP_MS : getOfflineDiscoverySweepGapMs(searchesRun);
};
