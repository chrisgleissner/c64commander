/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
import { addLog } from "@/lib/logging";

/** A phone that flips between two networks must not start a LAN scan for every flip. */
export const NETWORK_SWITCH_SCAN_MIN_GAP_MS = 30_000;

let lastScanAtMs: number | null = null;

/** True when a scan started by a network switch may run now; the answer counts as the start of that scan. */
export const claimNetworkSwitchScan = (now = Date.now()) => {
  if (lastScanAtMs !== null && now - lastScanAtMs < NETWORK_SWITCH_SCAN_MIN_GAP_MS) {
    addLog("info", "A network switch did not start another search; one ran moments ago", {
      secondsSinceLastSearch: Math.round((now - lastScanAtMs) / 1000),
    });
    return false;
  }
  lastScanAtMs = now;
  return true;
};

export const resetNetworkSwitchScanLimitForTests = () => {
  lastScanAtMs = null;
};
