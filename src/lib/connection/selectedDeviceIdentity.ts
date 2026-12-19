/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog } from "@/lib/logging";
import type { DeviceInfo } from "@/lib/c64api";
import {
  completeSavedDeviceVerification,
  getSavedDevicesSnapshot,
  getSelectedSavedDevice,
  resolveCanonicalProductFamilyCode,
} from "@/lib/savedDevices/store";

export const rememberSelectedSavedDeviceIdentity = (deviceInfo: DeviceInfo | null | undefined) => {
  const product = resolveCanonicalProductFamilyCode(deviceInfo?.product ?? null);
  if (!product) return;

  const selectedDevice = getSelectedSavedDevice();
  if (!selectedDevice) return;

  const hostname = deviceInfo?.hostname?.trim() || null;
  const uniqueId = deviceInfo?.unique_id?.trim() || null;

  // HARD12-011: while a switch is flipping the selection, an in-flight /v1/info from the previous device must
  // not restamp the new selection's identity, so deviceInfo whose unique id differs from the selected one is
  // rejected inside that window only.
  if (
    savedDeviceSwitchProbeWindow &&
    uniqueId &&
    selectedDevice.lastKnownUniqueId &&
    uniqueId !== selectedDevice.lastKnownUniqueId
  ) {
    addLog("debug", "Ignoring device identity from a different device during a saved-device switch", {
      arrivingUniqueId: uniqueId,
      selectedUniqueId: selectedDevice.lastKnownUniqueId,
    });
    return;
  }

  const savedDevices = getSavedDevicesSnapshot();
  const summary = savedDevices.summaries[selectedDevice.id];
  const runtimeVerified = savedDevices.verifiedByDeviceId[selectedDevice.id] ?? null;

  if (
    selectedDevice.lastKnownProduct === product &&
    selectedDevice.lastKnownHostname === hostname &&
    selectedDevice.lastKnownUniqueId === uniqueId &&
    summary?.lastVerifiedProduct === product &&
    runtimeVerified?.product === product
  ) {
    return;
  }

  completeSavedDeviceVerification(selectedDevice.id, {
    product: deviceInfo?.product ?? product,
    hostname,
    unique_id: uniqueId,
    firmware_version: deviceInfo?.firmware_version ?? null,
  });
};

// HARD12-011: true only between selectSavedDevice and applyC64APIRuntimeConfig
// during executeSavedDeviceSwitch — the window in which a late /v1/info from the
// previous device could otherwise restamp the newly selected device.
let savedDeviceSwitchProbeWindow = false;
export const setSavedDeviceSwitchProbeWindow = (open: boolean) => {
  savedDeviceSwitchProbeWindow = open;
};
