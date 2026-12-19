/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback } from "react";
import { useConnectDiscoveredDevice } from "@/hooks/useConnectDiscoveredDevice";
import { useSavedDeviceSwitching } from "@/hooks/useSavedDeviceSwitching";
import {
  beginAutoConnect,
  getAutoConnect,
  markAutoConnected,
  recordAutoConnectedDevice,
  takeBackAutoConnected,
} from "@/lib/connection/autoConnectSingle";
import { acknowledgeDeviceDiscoveryResults } from "@/lib/deviceDiscovery/discoveryManager";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { getSavedDeviceById, getSavedDevicesSnapshot, removeSavedDevice } from "@/lib/savedDevices/store";
import { clearPasswordForDevice } from "@/lib/secureStorage";

const removeEntryTheConnectionAdded = async (deviceId: string): Promise<void> => {
  if (!getSavedDeviceById(deviceId) || getSavedDevicesSnapshot().selectedDeviceId === deviceId) return;
  removeSavedDevice(deviceId);
  try {
    await clearPasswordForDevice(deviceId);
  } catch (error) {
    addLog("warn", "The password of a removed C64 entry could not be cleared", {
      ...buildErrorLogDetails(error as Error),
      deviceId,
    });
  }
};

/**
 * Declines the C64 that was found, switches back to the saved device that was selected before it, and then removes
 * the entry the connection added. An entry that existed before the connection stays, and so does one that is still
 * selected.
 */
export function useGoBackFromAutoConnected() {
  const switchSavedDevice = useSavedDeviceSwitching();
  return useCallback(async (): Promise<void> => {
    const { switchBackTo, removeDeviceId } = takeBackAutoConnected();
    if (switchBackTo && getSavedDeviceById(switchBackTo)) await switchSavedDevice(switchBackTo);
    if (removeDeviceId) await removeEntryTheConnectionAdded(removeDeviceId);
  }, [switchSavedDevice]);
}

/** Connects to the C64 that was found, and goes back to the earlier saved device when the connection does not work. */
export function useAutoConnect() {
  const { connectCandidate } = useConnectDiscoveredDevice(acknowledgeDeviceDiscoveryResults, {
    announceSelection: false,
  });
  const goBack = useGoBackFromAutoConnected();
  return useCallback(
    (candidate: DeviceDiscoveryCandidate) => {
      if (!beginAutoConnect(candidate)) return;
      const isWaiting = () => {
        const { phase, candidate: current } = getAutoConnect();
        return phase === "connecting" && current === candidate;
      };
      const run = async () => {
        let outcome: Awaited<ReturnType<typeof connectCandidate>> = "failed";
        try {
          outcome = await connectCandidate(candidate, undefined, {
            isCurrent: isWaiting,
            failureIsNotShown: true,
            onPersisted: recordAutoConnectedDevice,
          });
        } catch (error) {
          addLog("warn", "Connecting to the only C64 that was found failed", buildErrorLogDetails(error as Error));
        }
        if (!isWaiting()) return;
        if (outcome === "connected") markAutoConnected();
        else await goBack();
      };
      run().catch((error: unknown) =>
        addLog(
          "warn",
          "Switching back after the C64 that was found did not connect failed",
          buildErrorLogDetails(error as Error),
        ),
      );
    },
    [connectCandidate, goBack],
  );
}
