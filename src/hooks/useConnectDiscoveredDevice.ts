/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback, useState } from "react";
import { toast } from "@/hooks/use-toast";
import { useSavedDeviceSwitching } from "@/hooks/useSavedDeviceSwitching";
import { buildDeviceHostWithHttpPort } from "@/lib/c64api/hostConfig";
import { boundedStep } from "@/lib/connection/boundedStep";
import { claimConnection } from "@/lib/connection/connectionClaim";
import { readSavedPasswordFor } from "@/lib/connection/passwordDestination";
import { probeDeviceReachability } from "@/lib/connection/connectionManager";
import {
  candidateAsAnswered,
  persistDiscoveredDevice,
  resolveDiscoveredCandidateIdentity,
} from "@/lib/deviceDiscovery/discoveryManager";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";
import {
  describeSwitchFailure,
  isCanceledSavedDeviceSwitch,
  isOfflineSwitchResult,
  isSupersededSavedDeviceSwitch,
} from "@/lib/savedDevices/savedDeviceSwitchOutcome";
import { updateSavedDevice } from "@/lib/savedDevices/store";
import { onRoutedNetwork } from "@/lib/connection/routedProbe";
import { setPasswordForDevice } from "@/lib/secureStorage";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { reportUserError } from "@/lib/uiErrors";

/**
 * Connects to a device the search found: asks it at its address with the given password first, and only when it
 * answers saves it, switches to it and stores the password. The startup picker and the welcome both use it, so
 * "Use" means the same in both. Nothing is saved or changed before the device has answered.
 */
export type ConnectAttempt = {
  /** False once the caller no longer wants this attempt, so it stops saving and switching and reports nothing. */
  isCurrent: () => boolean;
  /** The caller shows its own recovery when the connection fails, so no error toast is raised. */
  failureIsNotShown?: boolean;
  /** Called with the saved entry the attempt is about to switch to, and whether the attempt added it. */
  onPersisted?: (device: { deviceId: string; created: boolean }) => void;
};

/** How a connection to a found C64 ended. "canceled" and "superseded" mean the caller has nothing to report. */
export type ConnectOutcome = "connected" | "failed" | "canceled" | "superseded";

const rememberPassword = async (deviceId: string, password: string): Promise<void> => {
  try {
    await boundedStep("Storing the password", setPasswordForDevice(deviceId, password));
    updateSavedDevice(deviceId, { hasPassword: true });
  } catch (error) {
    addLog("warn", "The password of a connected C64 could not be stored", {
      ...buildErrorLogDetails(error as Error),
      deviceId,
    });
    toast({
      title: "Password not saved",
      description: "The C64 is connected, but the app could not store its password. Enter it again next time.",
    });
  }
};

export function useConnectDiscoveredDevice(onConnected: () => void, options: { announceSelection?: boolean } = {}) {
  const { announceSelection = true } = options;
  const switchSavedDevice = useSavedDeviceSwitching();
  const [busyCandidateId, setBusyCandidateId] = useState<string | null>(null);

  const connectCandidate = useCallback(
    async (
      candidate: DeviceDiscoveryCandidate,
      password?: string,
      attempt?: ConnectAttempt,
    ): Promise<ConnectOutcome> => {
      setBusyCandidateId(candidate.id);
      const claim = claimConnection();
      const isCurrent = () => claim.isCurrent() && (attempt?.isCurrent() ?? true);
      try {
        const identity = await resolveDiscoveredCandidateIdentity(candidate, password);
        if (!isCurrent()) return "canceled";
        const sentPassword = password ?? (await readSavedPasswordFor(identity));
        if (!isCurrent()) return "canceled";
        const deviceHost = buildDeviceHostWithHttpPort(identity.address, identity.httpPort);
        const answer = await onRoutedNetwork(deviceHost, () =>
          probeDeviceReachability({ deviceHost, password: sentPassword, recordOutcome: false, privateAnswer: true }),
        );
        if (!isCurrent()) return "canceled";
        if (!answer.ok) {
          throw new Error(
            describeSwitchFailure(
              answer,
              `Unable to connect to ${identity.address}. The device was discovered, but did not answer the follow-up connection check.`,
            ),
          );
        }
        const persisted = persistDiscoveredDevice(candidateAsAnswered(identity, answer.deviceInfo), { select: false });
        attempt?.onPersisted?.({ deviceId: persisted.deviceId, created: persisted.created });
        const verification = await switchSavedDevice(persisted.deviceId, { isCurrent, password, claim });
        if (isCanceledSavedDeviceSwitch(verification)) return "canceled";
        if (isSupersededSavedDeviceSwitch(verification)) return "superseded";
        if (!isCurrent()) return "canceled";
        if (isOfflineSwitchResult(verification)) {
          throw new Error(
            describeSwitchFailure(
              verification,
              `Unable to connect to ${persisted.host}. The device was discovered, but did not answer the follow-up connection check.`,
            ),
          );
        }
        if (password) await rememberPassword(persisted.deviceId, password);
        if (!isCurrent()) return "canceled";
        if (announceSelection) toast({ title: "Discovered device selected" });
        onConnected();
        return "connected";
      } catch (error) {
        if (!isCurrent()) {
          addLog("warn", "A connection attempt that was given up ended with an error", {
            ...buildErrorLogDetails(error as Error),
            candidate: candidate.address,
          });
          return "canceled";
        }
        if (attempt?.failureIsNotShown) {
          addLog("warn", "Connecting to a discovered device failed", buildErrorLogDetails(error as Error));
          return "failed";
        }
        reportUserError({
          operation: "DEVICE_DISCOVERY_SELECT",
          title: "Unable to select discovered device",
          description: (error as Error).message,
          error,
          deviceHost: candidate.address,
        });
        return "failed";
      } finally {
        setBusyCandidateId(null);
      }
    },
    [announceSelection, onConnected, switchSavedDevice],
  );

  return { busyCandidateId, connectCandidate };
}
