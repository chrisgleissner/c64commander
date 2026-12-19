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

type SupersedeOptions = { keepSearch?: boolean };

/** `keepSearch` leaves the superseded run's search in place until a later claim, as when a pick from it has not connected. */
export const supersedeDiscoveryRuns = ({ keepSearch = false }: SupersedeOptions = {}): number => {
  if (ownedScan !== null && !keepSearch) {
    ownedScan = null;
    discardDeviceDiscovery();
  }
  runToken += 1;
  return runToken;
};

export const joinCurrentDiscoveryRun = () => {
  const token = runToken;
  return { id: token, isCurrent: () => token === runToken };
};

export const beginNewDiscoveryRun = (options: SupersedeOptions = {}) => {
  const token = supersedeDiscoveryRuns(options);
  return { id: token, isCurrent: () => token === runToken };
};

/**
 * Awaits a search for the current run. A search the run started is discarded when the run is superseded, so it
 * publishes nothing more. A search the run only joined belongs to whoever started it and is never discarded here.
 */
export const awaitSearchOwnedByRun = async <Result>(
  search: Promise<Result>,
  { joined }: { joined: boolean },
): Promise<Result> => {
  if (joined) return await search;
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
