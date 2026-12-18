/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getConnectionSnapshot, subscribeConnection } from "@/lib/connection/connectionManager";

/** The longest a caller waits for a connection search to end; the search has its own, shorter limits. */
export const SEARCH_SETTLE_MAX_WAIT_MS = 30_000;

/**
 * Resolves once the connection is no longer searching. discoverConnection returns while its search is still armed,
 * so what it left behind is known only after this resolves. The wait is bounded and releases its subscription.
 */
export const waitForConnectionSearchToEnd = (maxWaitMs = SEARCH_SETTLE_MAX_WAIT_MS): Promise<void> =>
  new Promise((resolve) => {
    if (getConnectionSnapshot().state !== "DISCOVERING") {
      resolve();
      return;
    }
    let unsubscribe: () => void = () => undefined;
    const timer = setTimeout(() => finish(), maxWaitMs);
    const finish = () => {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    unsubscribe = subscribeConnection(() => {
      if (getConnectionSnapshot().state !== "DISCOVERING") finish();
    });
  });
