/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useMemo } from "react";
import { useConnectionProbeState } from "@/hooks/useConnectionState";
import { useDeviceDiscovery } from "@/hooks/useDeviceDiscovery";
import type { DeviceDiscoveryCandidate, DeviceDiscoveryPhase } from "@/lib/deviceDiscovery/types";
import { foundDevicesFor, type WelcomeFoundDevice } from "@/lib/welcome/welcomeDevice";

const NO_CANDIDATES: readonly DeviceDiscoveryCandidate[] = [];

/** What the search has found so far, and whether it is still looking. */
export function useWelcomeFoundDevices(): {
  devices: WelcomeFoundDevice[];
  searching: boolean;
  phase: DeviceDiscoveryPhase;
  /** The search ended before it had asked every address it planned, so finding nothing is no verdict. */
  incomplete: boolean;
  /** The search that runs asks every address of the network, which only a request for it starts. */
  sweeping: boolean;
} {
  const discovery = useDeviceDiscovery();
  const connection = useConnectionProbeState();
  const connectedInfo = connection.state === "REAL_CONNECTED" ? connection.deviceInfo : null;
  const candidates = discovery.acknowledged ? NO_CANDIDATES : discovery.candidates;
  const devices = useMemo(() => foundDevicesFor(candidates, connectedInfo), [candidates, connectedInfo]);
  const searching =
    Boolean(discovery.sweepRequested) ||
    discovery.phase === "scanning" ||
    connection.state === "UNKNOWN" ||
    connection.state === "DISCOVERING";
  return {
    devices,
    searching,
    phase: discovery.phase,
    incomplete: discovery.incomplete,
    sweeping: Boolean(discovery.sweepRequested || discovery.scope === "sweep"),
  };
}
