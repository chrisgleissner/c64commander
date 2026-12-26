/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { blobToBase64, shareFile } from "@/lib/config/settingsExportShare";
import { addLog } from "@/lib/logging";
import { canvasToPngBlob } from "./framePng";
import { isGalleryAvailable, savePngToGallery } from "@/lib/native/gallery";
import { isNativePlatform } from "@/lib/native/platform";
import { variant } from "@/generated/variant";
import type { C64Screenshot } from "./c64Screenshot";

const TITLE = "C64 screenshot";

/** A C64 picture is 384 pixels wide, which other apps enlarge with blur. Whole-number steps keep the pixels sharp. */
export const PICTURE_SCALE = 4;

const enlarge = async (png: Blob): Promise<Blob> => {
  if (typeof createImageBitmap !== "function") return png;
  try {
    const picture = await createImageBitmap(png);
    const canvas = document.createElement("canvas");
    canvas.width = picture.width * PICTURE_SCALE;
    canvas.height = picture.height * PICTURE_SCALE;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No 2d context to enlarge the picture");
    context.imageSmoothingEnabled = false;
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
    return await canvasToPngBlob(canvas);
  } catch (error) {
    addLog("warn", "Screenshot: the picture stays at its own size", { error: (error as Error)?.message });
    return png;
  }
};

const toFile = ({ png, filename }: C64Screenshot) => new File([png], filename, { type: "image/png" });

/** A browser may have no share sheet, or none that takes a picture. */
export const canShareScreenshot = (screenshot: C64Screenshot): boolean =>
  isNativePlatform() ||
  (typeof navigator.canShare === "function" && navigator.canShare({ files: [toFile(screenshot)] }));

/** iOS has no save of its own here: its share sheet offers "Save Image". */
export const canSaveScreenshot = (): boolean => !isNativePlatform() || isGalleryAvailable();

/** Opens the share sheet. False when the user closed it. */
export const shareScreenshot = async (screenshot: C64Screenshot): Promise<boolean> => {
  if (isNativePlatform()) {
    const { filename } = screenshot;
    const png = await enlarge(screenshot.png);
    return (await shareFile({ filename, title: TITLE, mimeType: "image/png", content: png })) !== "cancelled";
  }
  try {
    const png = await enlarge(screenshot.png);
    await navigator.share({ title: TITLE, files: [toFile({ ...screenshot, png })] });
    return true;
  } catch (error) {
    if ((error as Error)?.name !== "AbortError") throw error;
    addLog("info", "Screenshot share cancelled", { filename: screenshot.filename });
    return false;
  }
};

/** Saves the picture. Returns where it went, or null when the user closed the question where to put it. */
export const saveScreenshot = async (screenshot: C64Screenshot): Promise<string | null> => {
  const { filename } = screenshot;
  const png = await enlarge(screenshot.png);
  if (!isNativePlatform()) {
    await shareFile({ filename, title: TITLE, mimeType: "image/png", content: png });
    return `Downloaded as ${filename}`;
  }
  const album = variant.displayName;
  const result = await savePngToGallery({ filename, album, data: await blobToBase64(png) });
  if (!result.saved) return null;
  return result.album ? `Saved to the album ${album}` : `Saved as ${filename}`;
};
