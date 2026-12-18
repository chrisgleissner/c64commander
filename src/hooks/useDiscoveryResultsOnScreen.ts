/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect } from "react";
import { registerDiscoveryResultsOnScreen } from "@/lib/deviceDiscovery/resultsOnScreen";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

/** Marks these C64s as shown while the calling component is mounted. */
export function useDiscoveryResultsOnScreen(candidates: readonly DeviceDiscoveryCandidate[]) {
  useEffect(() => registerDiscoveryResultsOnScreen(candidates), [candidates]);
}
