/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { networkSwitchScanWaitMs, noteNetworkSwitchScanRan } from "@/lib/connection/networkSwitchScanLimit";
import { DEMO_SEARCH_RETRY_AFTER_SKIP_MS, nextDemoSearchDelayMs } from "@/lib/connection/demoModeSearchSchedule";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const ANNOUNCED_SESSION_KEY = "c64u_demo_mode_found_announced";

const readAnnounced = (): Set<string> => {
  try {
    const raw = sessionStorage.getItem(ANNOUNCED_SESSION_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch (error) {
    addLog("warn", "Could not read the C64s already announced during Demo Mode", buildErrorLogDetails(error as Error));
    return new Set();
  }
};

const writeAnnounced = (ids: Set<string>) => {
  try {
    sessionStorage.setItem(ANNOUNCED_SESSION_KEY, JSON.stringify([...ids]));
  } catch (error) {
    addLog("warn", "Could not store the C64s announced during Demo Mode", buildErrorLogDetails(error as Error));
  }
};

export type DemoModeSearchDeps = {
  chosenDeliberately: () => boolean;
  mayRun: () => boolean;
  /** True while a picker or the wizard already shows this C64 to the user. */
  isShownElsewhere: (candidate: DeviceDiscoveryCandidate) => boolean;
  search: () => Promise<DeviceDiscoveryCandidate[]>;
  announce: (found: DeviceDiscoveryCandidate[]) => void;
};

/**
 * Searches the network for a C64 now and then while Demo Mode is active, and announces each C64 once per
 * session. It reads only: it never connects, and it does not touch the simulated device.
 */
export const createDemoModeSearch = (deps: DemoModeSearchDeps) => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let searchesRun = 0;
  let epoch = 0;
  let running = false;
  let gapTimer: ReturnType<typeof setTimeout> | null = null;

  const arm = (delayMs = nextDemoSearchDelayMs(searchesRun, deps.chosenDeliberately())) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void tick(), delayMs);
  };

  const announceNew = (found: DeviceDiscoveryCandidate[]) => {
    const announced = readAnnounced();
    const fresh = found.filter((candidate) => !announced.has(candidate.id) && !deps.isShownElsewhere(candidate));
    if (fresh.length === 0) return;
    fresh.forEach((candidate) => announced.add(candidate.id));
    writeAnnounced(announced);
    deps.announce(fresh);
  };

  const tick = async () => {
    timer = null;
    const runEpoch = epoch;
    if (!deps.mayRun()) {
      arm(DEMO_SEARCH_RETRY_AFTER_SKIP_MS);
      return;
    }
    running = true;
    try {
      const found = await deps.search();
      if (runEpoch !== epoch) return;
      if (!deps.mayRun()) {
        arm(DEMO_SEARCH_RETRY_AFTER_SKIP_MS);
        return;
      }
      searchesRun += 1;
      announceNew(found);
    } catch (error) {
      if (runEpoch !== epoch) return;
      searchesRun += 1;
      addLog("warn", "Searching for a C64 during Demo Mode failed", buildErrorLogDetails(error as Error));
    } finally {
      running = false;
    }
    arm();
  };

  const searchNow = () => {
    if (running || deps.chosenDeliberately()) return;
    const mayRunNow = deps.mayRun();
    const waitMs = networkSwitchScanWaitMs();
    if (mayRunNow && waitMs > 0) {
      gapTimer ??= setTimeout(() => {
        gapTimer = null;
        searchNow();
      }, waitMs);
      return;
    }
    if (timer) clearTimeout(timer);
    searchesRun = 0;
    void tick().then(() => {
      if (mayRunNow) noteNetworkSwitchScanRan();
    });
  };

  return {
    enter: () => {
      if (!timer) arm();
    },
    searchNow,
    leave: () => {
      epoch += 1;
      if (timer) clearTimeout(timer);
      if (gapTimer) clearTimeout(gapTimer);
      timer = null;
      gapTimer = null;
      searchesRun = 0;
    },
  };
};
