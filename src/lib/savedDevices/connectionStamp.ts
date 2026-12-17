/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getSelectedSavedDevice, updateSavedDevice } from "@/lib/savedDevices/store";

/**
 * Records that the app completed a connection to the selected saved device. Only a completed connection
 * counts: finding a device in a search stores its address and identity but never calls this.
 */
export const stampSelectedSavedDeviceConnected = (): void => {
  const device = getSelectedSavedDevice();
  if (!device || device.lastSuccessfulConnectionAt) return;
  updateSavedDevice(device.id, { lastSuccessfulConnectionAt: new Date().toISOString() });
};
