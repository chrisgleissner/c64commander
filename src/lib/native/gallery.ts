/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Capacitor, registerPlugin } from "@capacitor/core";
import { isNativePlatform } from "./platform";

export interface GalleryPlugin {
  /**
   * Saves a PNG as a picture of its own. Android 10 and later put it into `Pictures/<album>`, which the gallery shows.
   * Older versions would need access to the whole storage for that, so there the system asks where to save it.
   * `saved` is false when the user closed that question.
   */
  savePng(options: { filename: string; album: string; data: string }): Promise<{ saved: boolean; album: boolean }>;
}

const Gallery = registerPlugin<GalleryPlugin>("Gallery");

/** Only Android has the plugin. The iOS share sheet offers "Save Image" itself. */
export const isGalleryAvailable = (): boolean => isNativePlatform() && Capacitor.isPluginAvailable("Gallery");

export const savePngToGallery = (options: { filename: string; album: string; data: string }) =>
  Gallery.savePng(options);
