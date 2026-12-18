/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import {
  getSavedDevicesSnapshot,
  updateRuntime,
  type DeviceSwitchStatus,
  type VerifiedSavedDeviceIdentity,
} from "@/lib/savedDevices/store";

/** What the app knows during this run about the machine behind one saved entry. */
export type SavedDeviceRuntime = {
  status: DeviceSwitchStatus | null;
  verified: VerifiedSavedDeviceIdentity | null;
  actualDeviceId: string | null;
};

export const readSavedDeviceRuntime = (deviceId: string): SavedDeviceRuntime => {
  const current = getSavedDevicesSnapshot();
  return {
    status: current.runtimeStatuses[deviceId] ?? null,
    verified: current.verifiedByDeviceId[deviceId] ?? null,
    actualDeviceId: current.actualDeviceIdByDeviceId[deviceId] ?? null,
  };
};

const without = <Value>(record: Record<string, Value>, key: string): Record<string, Value> => {
  const { [key]: _removed, ...rest } = record;
  return rest;
};

/** Puts the runtime data of one entry back as `runtime` was read, so a verification that was undone leaves no trace. */
export const restoreSavedDeviceRuntime = (deviceId: string, runtime: SavedDeviceRuntime): void => {
  updateRuntime((current) => ({
    ...current,
    runtimeStatuses: runtime.status
      ? { ...current.runtimeStatuses, [deviceId]: runtime.status }
      : without(current.runtimeStatuses, deviceId),
    verifiedByDeviceId: { ...current.verifiedByDeviceId, [deviceId]: runtime.verified },
    actualDeviceIdByDeviceId: { ...current.actualDeviceIdByDeviceId, [deviceId]: runtime.actualDeviceId },
  }));
};
