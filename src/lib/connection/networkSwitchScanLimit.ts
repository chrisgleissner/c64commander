/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
/** A phone that flips between two networks must not start a LAN scan for every flip. */
export const NETWORK_SWITCH_SCAN_MIN_GAP_MS = 30_000;

let lastScanAtMs: number | null = null;

/** How long a scan started by a network switch has to wait; 0 when none ended in the last 30 seconds. */
export const networkSwitchScanWaitMs = (now = Date.now()) =>
  lastScanAtMs === null ? 0 : Math.max(0, NETWORK_SWITCH_SCAN_MIN_GAP_MS - (now - lastScanAtMs));

/** Records that a scan started by a network switch has ended, so the next one waits out the gap from now. */
export const noteNetworkSwitchScanRan = (endedAtMs = Date.now()) => {
  lastScanAtMs = endedAtMs;
};

export const resetNetworkSwitchScanLimitForTests = () => {
  lastScanAtMs = null;
};
