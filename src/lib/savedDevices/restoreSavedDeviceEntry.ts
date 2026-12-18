/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { updateSnapshot, type DeviceSwitchSummary, type SavedDevice } from "@/lib/savedDevices/store";

/** Puts one saved device and its verification summary back exactly as they were, without the side effects of an edit. */
export const restoreSavedDeviceEntry = (device: SavedDevice, summary: DeviceSwitchSummary | undefined) =>
  updateSnapshot((envelope) => {
    const { [device.id]: _replaced, ...otherSummaries } = envelope.summaries;
    return {
      ...envelope,
      devices: envelope.devices.map((entry) => (entry.id === device.id ? { ...device } : entry)),
      summaries: summary ? { ...otherSummaries, [device.id]: { ...summary } } : otherSummaries,
    };
  });
