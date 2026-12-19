/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getConnectionSnapshot, transitionToOfflineNoDemo } from "@/lib/connection/connectionManager";
import { joinCurrentDiscoveryRun } from "@/lib/connection/discoveryRun";
import { waitForConnectionSearchToEnd } from "@/lib/connection/searchSettled";
import { addLog, buildErrorLogDetails } from "@/lib/logging";

const endSearch = async (isOwnSearch: () => boolean): Promise<void> => {
  if (!isOwnSearch() || getConnectionSnapshot().state !== "DISCOVERING") return;
  addLog("info", "The connection search that followed a typed address was ended because the address was canceled");
  await transitionToOfflineNoDemo("manual");
};

/**
 * Runs the connection search that follows a typed address and ends it when `signal` aborts before it finished. The
 * address stays stored; nothing connects by itself because of the canceled attempt. A search is still armed when its
 * call returns, so the signal counts until the search has ended. A newer search is left alone.
 */
export const searchUntilAborted = async (
  signal: AbortSignal | undefined,
  search: () => Promise<void>,
): Promise<void> => {
  if (!signal) {
    await search();
    return;
  }
  if (signal.aborted) return;
  let isOwnSearch = () => true;
  const onAbort = () => {
    endSearch(isOwnSearch).catch((error: unknown) =>
      addLog("warn", "Ending the connection search of a canceled address failed", buildErrorLogDetails(error as Error)),
    );
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const running = search();
    isOwnSearch = joinCurrentDiscoveryRun().isCurrent;
    await running;
    await waitForConnectionSearchToEnd(signal);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
};
