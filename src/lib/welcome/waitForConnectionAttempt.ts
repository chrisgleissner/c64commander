/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getConnectionSnapshot, subscribeConnection } from "@/lib/connection/connectionManager";

export const ATTEMPT_START_WINDOW_MS = 1_500;
export const ATTEMPT_MAX_MS = 20_000;

const isSearching = () => {
  const { state } = getConnectionSnapshot();
  return state === "DISCOVERING" || state === "UNKNOWN";
};

/**
 * Resolves when the connection attempt that was just started has ended. An attempt that never shows
 * itself within the start window counts as ended, and no wait lasts longer than the attempt limit.
 */
export const waitForConnectionAttempt = (): Promise<void> =>
  new Promise((resolve) => {
    let started = isSearching();
    const finish = () => {
      clearTimeout(startTimer);
      clearTimeout(limitTimer);
      unsubscribe();
      resolve();
    };
    const onChange = () => {
      if (isSearching()) started = true;
      else if (started) finish();
    };
    const unsubscribe = subscribeConnection(onChange);
    const startTimer = setTimeout(() => {
      if (!started) finish();
    }, ATTEMPT_START_WINDOW_MS);
    const limitTimer = setTimeout(finish, ATTEMPT_MAX_MS);
  });
