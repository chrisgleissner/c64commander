/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { DEVICE_VIC_PALETTE_ID, setActiveVicPaletteDefinition } from "./vicPalette";
import { loadVicPaletteId } from "@/lib/config/appSettings";

/** Paints with the colours the C64 sends beside a Wi-Fi picture, if the user follows the colours of the device. */
export const showPaletteOfDevice = (colours: Uint8Array): void => {
  if (loadVicPaletteId() !== DEVICE_VIC_PALETTE_ID) return;
  setActiveVicPaletteDefinition({
    id: "device-stream",
    name: "Device",
    description: "The colors that the C64 sends with its picture",
    rgb: Array.from(
      { length: 16 },
      (_, index) => [colours[3 * index], colours[3 * index + 1], colours[3 * index + 2]] as const,
    ),
  });
};
