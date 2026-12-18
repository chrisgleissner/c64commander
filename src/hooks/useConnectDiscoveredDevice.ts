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
import { persistDiscoveredDevice, resolveDiscoveredCandidateIdentity } from "@/lib/deviceDiscovery/discoveryManager";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";
import { getSavedDevicesSnapshot } from "@/lib/savedDevices/store";
import {
  isCanceledSavedDeviceSwitch,
  isSupersededSavedDeviceSwitch,
} from "@/lib/savedDevices/savedDeviceSwitchOutcome";
import { undoPersistedCandidate, type PersistedCandidateWrite } from "@/lib/savedDevices/undoPersistedCandidate";
import { getPasswordForDevice, setPasswordForDevice } from "@/lib/secureStorage";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { reportUserError } from "@/lib/uiErrors";

const isOfflineSwitchResult = (value: unknown): value is { ok: false; error?: string | null } =>
  typeof value === "object" && value !== null && "ok" in value && (value as { ok?: unknown }).ok === false;

/**
 * Connects to a device the search found: saves it, stores its password when one was given, switches to it and
 * checks that it answers. The startup picker and the welcome both use it, so "Use" means the same in both.
 */
export type ConnectAttempt = {
  /** False once the caller no longer wants this attempt, so it stops saving and switching and reports nothing. */
  isCurrent: () => boolean;
  /** Called with the id of the saved entry the attempt is about to switch to. */
  onPersisted?: (deviceId: string) => void;
  /** The caller shows its own recovery when the connection fails, so no error toast is raised. */
  failureIsNotShown?: boolean;
};

/** How a connection to a found C64 ended. "canceled" and "superseded" mean the caller has nothing to report. */
export type ConnectOutcome = "connected" | "failed" | "canceled" | "superseded";

const attemptsPerDevice = new Map<string, number>();
const countAttempt = (deviceId: string, change: 1 | -1) =>
  attemptsPerDevice.set(deviceId, (attemptsPerDevice.get(deviceId) ?? 0) + change);

const giveUp = async (write: PersistedCandidateWrite): Promise<"canceled"> => {
  if ((attemptsPerDevice.get(write.deviceId) ?? 0) <= 1) await undoPersistedCandidate(write);
  return "canceled";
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
      const isCurrent = () => attempt?.isCurrent() ?? true;
      let write: PersistedCandidateWrite | null = null;
      try {
        // HARD12-003: persist without selecting, then store the password (a native
        // keystore write that can throw) BEFORE switching. switchSavedDevice selects
        // and verifies the device anyway, so a keystore failure here cannot strand a
        // half-selected device — the user stays on their current device.
        const identity = await resolveDiscoveredCandidateIdentity(candidate, password);
        if (!isCurrent()) return "canceled";
        const before = getSavedDevicesSnapshot();
        const persisted = persistDiscoveredDevice(identity, { select: false, passwordPresent: Boolean(password) });
        const entry = getSavedDevicesSnapshot().devices.find((device) => device.id === persisted.deviceId);
        write = {
          deviceId: persisted.deviceId,
          earlier: before.devices.find((device) => device.id === persisted.deviceId) ?? null,
          earlierSummary: before.summaries[persisted.deviceId],
          earlierPassword: undefined,
          written: { host: entry?.host ?? persisted.host, httpPort: entry?.httpPort ?? 80 },
        };
        countAttempt(persisted.deviceId, 1);
        attempt?.onPersisted?.(persisted.deviceId);
        if (password) {
          write.earlierPassword = await getPasswordForDevice(persisted.deviceId);
          await setPasswordForDevice(persisted.deviceId, password);
        }
        if (!isCurrent()) return await giveUp(write);
        const verification = await (attempt
          ? switchSavedDevice(persisted.deviceId, { isCurrent })
          : switchSavedDevice(persisted.deviceId));
        if (isCanceledSavedDeviceSwitch(verification)) return await giveUp(write);
        if (isSupersededSavedDeviceSwitch(verification)) return "superseded";
        if (!isCurrent()) return "canceled";
        if (isOfflineSwitchResult(verification)) {
          throw new Error(
            verification.error ??
              `Unable to connect to ${persisted.host}. The device was discovered, but did not answer the follow-up connection check.`,
          );
        }
        if (announceSelection) toast({ title: "Discovered device selected" });
        onConnected();
        return "connected";
      } catch (error) {
        if (!isCurrent()) {
          addLog("warn", "A connection attempt that was given up ended with an error", {
            ...buildErrorLogDetails(error as Error),
            candidate: candidate.address,
          });
          return write ? await giveUp(write).catch(() => "canceled" as const) : "canceled";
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
        if (write) countAttempt(write.deviceId, -1);
        setBusyCandidateId(null);
      }
    },
    [announceSelection, onConnected, switchSavedDevice],
  );

  return { busyCandidateId, connectCandidate };
}
