/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback } from "react";
import { useConnectDiscoveredDevice } from "@/hooks/useConnectDiscoveredDevice";
import { transitionToOfflineNoDemo } from "@/lib/connection/connectionManager";
import {
  beginAutoConnect,
  getAutoConnect,
  markAutoConnected,
  takeBackAutoConnected,
} from "@/lib/connection/autoConnectSingle";
import { acknowledgeDeviceDiscoveryResults } from "@/lib/deviceDiscovery/discoveryManager";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";
import { setStoredFtpPort } from "@/lib/ftp/ftpConfig";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { getSavedDevicesSnapshot } from "@/lib/savedDevices/store";
import { setStoredTelnetPort } from "@/lib/telnet/telnetConfig";

/** Puts the connection back to offline on the device that is selected again after a C64 was taken back. */
export const returnToOffline = async (): Promise<void> => {
  const { devices, selectedDeviceId } = getSavedDevicesSnapshot();
  const selected = devices.find((device) => device.id === selectedDeviceId);
  if (selected) {
    setStoredFtpPort(selected.ftpPort);
    setStoredTelnetPort(selected.telnetPort);
  }
  await transitionToOfflineNoDemo("manual");
};

/** Connects to the C64 that was found, and takes it back when the connection does not work. */
export function useAutoConnect() {
  const { connectCandidate } = useConnectDiscoveredDevice(acknowledgeDeviceDiscoveryResults, {
    announceSelection: false,
  });
  return useCallback(
    (candidate: DeviceDiscoveryCandidate) => {
      if (!beginAutoConnect(candidate)) return;
      connectCandidate(candidate)
        .then(async (connected) => {
          const { phase, candidate: current } = getAutoConnect();
          const stillWaiting = phase === "connecting" && current === candidate;
          if (connected && stillWaiting) {
            markAutoConnected();
            return;
          }
          if (stillWaiting) takeBackAutoConnected();
          if (stillWaiting || connected) await returnToOffline();
        })
        .catch((error: unknown) => {
          addLog("warn", "Connecting to the only C64 that was found failed", buildErrorLogDetails(error as Error));
          takeBackAutoConnected();
        });
    },
    [connectCandidate],
  );
}
