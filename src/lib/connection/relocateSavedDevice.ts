/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { logSetupJourney } from "@/lib/connection/setupJourneyLog";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";
import { isSameMachine, savedEntryMachineIdentity } from "@/lib/savedDevices/machineIdentity";
import { getSavedDevicesSnapshot, updateSavedDevice } from "@/lib/savedDevices/store";

export type DiscoverCandidates = () => Promise<readonly DeviceDiscoveryCandidate[]>;

/**
 * Looks for the selected C64 on the network and, when the same machine (unique id and hostname)
 * answers at another address, moves its saved entry there. A router that hands out a new address
 * after a restart is the usual cause.
 */
export const relocateSelectedDevice = async (
  discover: DiscoverCandidates,
  isCurrent = () => true,
): Promise<boolean> => {
  const snapshot = getSavedDevicesSnapshot();
  const selected = snapshot.devices.find((device) => device.id === snapshot.selectedDeviceId);
  if (!selected) return false;
  const identity = savedEntryMachineIdentity(snapshot, selected.id);
  if (!identity.uniqueId) return false;
  const candidates = await discover();
  const match = candidates.find(
    (candidate) =>
      isSameMachine(identity, { uniqueId: candidate.uniqueId, hostname: candidate.hostname }) &&
      candidate.address !== selected.host,
  );
  if (!match || !isCurrent()) return false;
  const latest = getSavedDevicesSnapshot();
  const current = latest.devices.find((device) => device.id === latest.selectedDeviceId);
  if (
    !current ||
    current.id !== selected.id ||
    current.host !== selected.host ||
    current.httpPort !== selected.httpPort ||
    !isSameMachine(identity, savedEntryMachineIdentity(latest, current.id))
  ) {
    return false;
  }
  updateSavedDevice(selected.id, { host: match.address, httpPort: match.httpPort });
  // Moving clears the identity, because a new address may be another machine; this one answered
  // as the same machine, so it keeps it.
  updateSavedDevice(selected.id, { lastKnownUniqueId: identity.uniqueId, lastKnownHostname: identity.hostname });
  logSetupJourney("info", "Connection setup", { step: "relocated" });
  return true;
};
