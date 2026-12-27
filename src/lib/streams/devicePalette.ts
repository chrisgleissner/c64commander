/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { DEVICE_VIC_PALETTE_ID, activeVicPalette, setActiveVicPaletteDefinition, type VicPalette } from "./vicPalette";
import { loadVicPaletteId } from "@/lib/config/appSettings";

const STREAM_PALETTE_ID = "device-stream";

/** The palette that the colors of the stream replaced. */
let replaced: VicPalette | null = null;

/** Drops the colors of an earlier stream, because the next one may come without colors or from another C64. */
export const forgetPaletteOfStream = (): void => {
  if (replaced && activeVicPalette().id === STREAM_PALETTE_ID) setActiveVicPaletteDefinition(replaced);
  replaced = null;
};

/** Paints with the colors the C64 sends beside a Wi-Fi picture, if the user follows the colors of the device. */
export const showPaletteOfDevice = (colors: Uint8Array): void => {
  if (loadVicPaletteId() !== DEVICE_VIC_PALETTE_ID) return;
  if (activeVicPalette().id !== STREAM_PALETTE_ID) replaced = activeVicPalette();
  setActiveVicPaletteDefinition({
    id: STREAM_PALETTE_ID,
    name: "Device",
    description: "The colors that the C64 sends with its picture",
    rgb: Array.from(
      { length: 16 },
      (_, index) => [colors[3 * index], colors[3 * index + 1], colors[3 * index + 2]] as const,
    ),
  });
};
