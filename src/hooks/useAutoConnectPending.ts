/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useSyncExternalStore } from "react";
import { useCandidateInteractionVersion } from "@/hooks/useCandidateInteraction";
import { useConnectionState } from "@/hooks/useConnectionState";
import { getAutoConnect, isAutoConnectPending, subscribeAutoConnect } from "@/lib/connection/autoConnectSingle";
import type { DeviceDiscoveryCandidate, DeviceDiscoveryPhase } from "@/lib/deviceDiscovery/types";

/** True while the app is about to connect to the only C64 that was found, so a screen that would ask about it waits. */
export function useAutoConnectPending(
  candidates: readonly DeviceDiscoveryCandidate[],
  phase: DeviceDiscoveryPhase,
): boolean {
  const connection = useConnectionState();
  useSyncExternalStore(subscribeAutoConnect, getAutoConnect, getAutoConnect);
  useCandidateInteractionVersion();
  return isAutoConnectPending(candidates, connection.state, phase);
}
