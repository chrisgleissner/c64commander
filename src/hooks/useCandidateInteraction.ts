/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useSyncExternalStore } from "react";
import {
  getCandidateInteractionVersion,
  setCandidateInteraction,
  subscribeCandidateInteraction,
} from "@/lib/deviceDiscovery/candidateInteraction";

/** Reports that a person is working in this surface while [active]; the report ends with the surface. */
export function useCandidateInteraction(source: string, active: boolean, pinnedCandidateIds: readonly string[] = []) {
  const pinned = pinnedCandidateIds.join("\n");
  useEffect(() => {
    setCandidateInteraction(source, active, pinned ? pinned.split("\n") : []);
    return () => setCandidateInteraction(source, false);
  }, [source, active, pinned]);
}

/** Re-renders when the interaction state changes, so a gate that reads it stays current. */
export function useCandidateInteractionVersion(): number {
  return useSyncExternalStore(
    subscribeCandidateInteraction,
    getCandidateInteractionVersion,
    getCandidateInteractionVersion,
  );
}
