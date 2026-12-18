/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { applyC64APIRuntimeConfig, buildBaseUrlFromDeviceHost } from "@/lib/c64api";
import { buildDeviceHostWithHttpPort } from "@/lib/c64api/hostConfig";
import { verifyCurrentConnectionTarget } from "@/lib/connection/connectionManager";
import { setStoredFtpPort } from "@/lib/ftp/ftpConfig";
import { getPasswordForDevice } from "@/lib/secureStorage";
import { restoreSavedDeviceRuntime, type SavedDeviceRuntime } from "@/lib/savedDevices/runtimeVerification";
import {
  getSavedDeviceById,
  getSavedDevicesSnapshot,
  selectSavedDevice,
  type SavedDevice,
} from "@/lib/savedDevices/store";
import { setStoredTelnetPort } from "@/lib/telnet/telnetConfig";

/** Points the app's ports and API client at a saved entry, as selecting it in a switch does. */
export const applySavedDeviceTarget = (device: SavedDevice, password: string | null): string => {
  setStoredFtpPort(device.ftpPort);
  setStoredTelnetPort(device.telnetPort);
  const deviceHost = buildDeviceHostWithHttpPort(device.host, device.httpPort);
  applyC64APIRuntimeConfig(buildBaseUrlFromDeviceHost(deviceHost), password ?? undefined, deviceHost, {
    reason: "saved-device-switch",
  });
  return deviceHost;
};

const stillSelected = (deviceId: string) => getSavedDevicesSnapshot().selectedDeviceId === deviceId;

/**
 * Leaves one consistent state after a switch was given up once its selection and target were applied. The entry never
 * stays on "verifying". If it is still the selected entry, the earlier entry is selected and targeted again and its
 * connection is checked; if the user chose something else meanwhile, that choice is not touched.
 */
export const undoAbandonedSwitch = async (
  deviceId: string,
  fromDeviceId: string,
  runtimeBefore: SavedDeviceRuntime,
): Promise<void> => {
  restoreSavedDeviceRuntime(deviceId, runtimeBefore);
  const from = getSavedDeviceById(fromDeviceId);
  if (!from || !stillSelected(deviceId)) return;
  const password = from.hasPassword ? await getPasswordForDevice(from.id) : null;
  if (!stillSelected(deviceId)) return;
  if (from.id !== deviceId) selectSavedDevice(from.id);
  const deviceHost = applySavedDeviceTarget(from, password);
  await verifyCurrentConnectionTarget({ deviceHost, password });
};
