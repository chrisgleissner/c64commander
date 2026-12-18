/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { restoreSavedDeviceEntry } from "@/lib/savedDevices/restoreSavedDeviceEntry";
import {
  getSavedDevicesSnapshot,
  removeSavedDevice,
  type DeviceSwitchSummary,
  type SavedDevice,
} from "@/lib/savedDevices/store";
import { clearPasswordForDevice, setPasswordForDevice } from "@/lib/secureStorage";

export type PersistedCandidateWrite = {
  deviceId: string;
  earlier: SavedDevice | null;
  earlierSummary: DeviceSwitchSummary | undefined;
  earlierPassword: string | null | undefined;
  written: { host: string; httpPort: number };
};

const unchangedSince = ({ deviceId, written }: PersistedCandidateWrite) => {
  const current = getSavedDevicesSnapshot().devices.find((device) => device.id === deviceId);
  return current !== undefined && current.host === written.host && current.httpPort === written.httpPort;
};

/**
 * Takes back what saving a found C64 wrote: the entry is removed when the attempt added it, or restored when it
 * existed, and a password the attempt stored goes back to what it was. An entry whose address was changed since by
 * someone else is left alone.
 */
export const undoPersistedCandidate = async (write: PersistedCandidateWrite): Promise<void> => {
  if (!unchangedSince(write)) return;
  if (write.earlier) restoreSavedDeviceEntry(write.earlier, write.earlierSummary);
  else removeSavedDevice(write.deviceId);
  if (write.earlierPassword === undefined) return;
  if (write.earlierPassword === null) await clearPasswordForDevice(write.deviceId);
  else await setPasswordForDevice(write.deviceId, write.earlierPassword);
};
