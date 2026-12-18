/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog } from "@/lib/logging";
import { discardDeviceDiscovery } from "@/lib/deviceDiscovery/discoveryManager";

/**
 * Ownership of a connection run. A run is current until something else claims the connection: a newer run, a switch,
 * a state change or a user's choice. A run may change connection state only right after its last await, through
 * `isCurrent`, and the search it started stops publishing the moment it stops being current.
 */
let runToken = 0;
let ownedScan: number | null = null;
let scanSequence = 0;

export const supersedeDiscoveryRuns = (): number => {
  if (ownedScan !== null) {
    ownedScan = null;
    discardDeviceDiscovery();
  }
  runToken += 1;
  return runToken;
};

export const joinCurrentDiscoveryRun = () => {
  const token = runToken;
  return { isCurrent: () => token === runToken };
};

export const beginNewDiscoveryRun = () => {
  const token = supersedeDiscoveryRuns();
  return { isCurrent: () => token === runToken };
};

/** Awaits a search the current run started. Superseding the run discards the search, so it publishes nothing more. */
export const awaitSearchOwnedByRun = async <Result>(search: Promise<Result>): Promise<Result> => {
  const mine = ++scanSequence;
  ownedScan = mine;
  try {
    return await search;
  } finally {
    if (ownedScan === mine) ownedScan = null;
  }
};

export const RUN_TIME_LIMIT_MS = 60_000;

export type RunClaim = { isCurrent: () => boolean };

/**
 * Every foreground run ends in a settled state. A run that throws, or that has not finished within the limit, is
 * handed to `settle` while it still owns the connection, so the connection never stays in DISCOVERING.
 */
export const runWithTerminalOutcome = async (
  label: string,
  run: (claim: RunClaim) => Promise<void>,
  settle: (isCurrent: () => boolean) => Promise<void>,
): Promise<void> => {
  const claim: RunClaim = { isCurrent: () => false };
  const expired = Symbol("expired");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<typeof expired>((resolve) => {
    timer = setTimeout(() => resolve(expired), RUN_TIME_LIMIT_MS);
  });
  try {
    if ((await Promise.race([run(claim), limit])) === expired) {
      addLog("warn", "A connection run did not finish in time; settling it", { run: label });
      await settle(claim.isCurrent);
    }
  } catch (error) {
    addLog("warn", "A connection run failed; settling it", {
      run: label,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    await settle(claim.isCurrent);
    throw error;
  } finally {
    clearTimeout(timer);
  }
};
