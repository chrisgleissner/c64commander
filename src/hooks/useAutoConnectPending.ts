/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useState, useSyncExternalStore } from "react";
import { useCandidateInteractionVersion } from "@/hooks/useCandidateInteraction";
import { useConnectionState } from "@/hooks/useConnectionState";
import { isAutoConnectPendingFor } from "@/lib/connection/autoConnectEligibility";
import {
  getAutoConnect,
  isAutoConnectPending,
  msUntilAutomaticResultGoesStale,
  subscribeAutoConnect,
} from "@/lib/connection/autoConnectSingle";
import type { DeviceDiscoveryCandidate, DeviceDiscoveryPhase, DeviceDiscoveryState } from "@/lib/deviceDiscovery/types";

/**
 * True while the app is about to connect to the only C64 that was found, so a screen that would ask about it waits.
 * Given the discovery state, the answer follows the rule of the controller that connects: a dismissed, stale or
 * user-started result is not pending, and a result that goes stale while it is held back is released at that moment.
 * A connection that is already under way keeps the answer true, however old its result has become.
 * The welcome's own search passes its candidates and phase only.
 */
export function useAutoConnectPending(discovery: DeviceDiscoveryState): boolean;
export function useAutoConnectPending(
  candidates: readonly DeviceDiscoveryCandidate[],
  phase: DeviceDiscoveryPhase,
): boolean;
export function useAutoConnectPending(
  source: DeviceDiscoveryState | readonly DeviceDiscoveryCandidate[],
  phase?: DeviceDiscoveryPhase,
): boolean {
  const connection = useConnectionState();
  const auto = useSyncExternalStore(subscribeAutoConnect, getAutoConnect, getAutoConnect);
  useCandidateInteractionVersion();
  const [, reevaluate] = useState(0);
  const staleInMs = "candidates" in source ? msUntilAutomaticResultGoesStale(source) : null;
  useEffect(() => {
    if (staleInMs === null) return undefined;
    const timer = setTimeout(() => reevaluate((count) => count + 1), staleInMs + 1);
    return () => clearTimeout(timer);
  }, [staleInMs]);
  if (auto.phase !== "idle") return true;
  if ("candidates" in source) return isAutoConnectPendingFor(source, connection.state);
  return isAutoConnectPending(source, connection.state, phase ?? "idle");
}
