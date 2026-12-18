/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const onScreen = new Map<symbol, ReadonlySet<string>>();

/** Records that a component currently shows these C64s to the user. Returns the function that removes them. */
export const registerDiscoveryResultsOnScreen = (candidates: readonly DeviceDiscoveryCandidate[]): (() => void) => {
  const token = Symbol("discovery-results-on-screen");
  onScreen.set(token, new Set(candidates.map((candidate) => candidate.id)));
  return () => {
    onScreen.delete(token);
  };
};

export const isDiscoveryResultOnScreen = (candidate: DeviceDiscoveryCandidate): boolean =>
  [...onScreen.values()].some((ids) => ids.has(candidate.id));
