/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getConnectionSnapshot, subscribeConnection } from "@/lib/connection/connectionManager";
import { getDeviceDiscoveryState, subscribeDeviceDiscovery } from "@/lib/deviceDiscovery/discoveryManager";

/** Resolves true once `isDone` holds after a change reported by `subscribe`; false when `signal` aborts first. */
const waitUntil = (
  isDone: () => boolean,
  subscribe: ReadonlyArray<(listener: () => void) => () => void>,
  signal: AbortSignal,
): Promise<boolean> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    if (isDone()) return resolve(true);
    const finish = (done: boolean) => {
      unsubscribers.forEach((unsubscribe) => unsubscribe());
      signal.removeEventListener("abort", onAbort);
      resolve(done);
    };
    const onAbort = () => finish(false);
    const unsubscribers = subscribe.map((on) => on(() => isDone() && finish(true)));
    signal.addEventListener("abort", onAbort);
  });

/**
 * Resolves once the connection no longer searches. discoverConnection returns while its search is still armed, so
 * what it left behind is known only after this. The wait lasts as long as the search; `signal` ends it early.
 */
export const waitForConnectionSearchToEnd = (signal: AbortSignal): Promise<boolean> =>
  waitUntil(() => getConnectionSnapshot().state !== "DISCOVERING", [subscribeConnection], signal);

/** Candidates the user has not answered yet, while no C64 is connected. */
export const isChoiceOutstanding = (): boolean => {
  const discovery = getDeviceDiscoveryState();
  return (
    getConnectionSnapshot().state !== "REAL_CONNECTED" &&
    discovery.phase === "complete" &&
    discovery.candidates.length > 0 &&
    !discovery.acknowledged
  );
};

/** Resolves once nobody has a choice to make any more: it was dismissed, answered or has gone. */
export const waitForOutstandingChoiceToEnd = (signal: AbortSignal): Promise<boolean> =>
  waitUntil(() => !isChoiceOutstanding(), [subscribeConnection, subscribeDeviceDiscovery], signal);
