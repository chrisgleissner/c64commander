/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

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
