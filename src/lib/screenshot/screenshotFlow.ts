/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getInputModality } from "@/lib/input/inputModality";
import { addLog } from "@/lib/logging";
import { reportUserError } from "@/lib/uiErrors";
import type { C64Screenshot } from "./c64Screenshot";
import { canSaveScreenshot, saveScreenshot } from "./screenshotOutput";
import { publishScreenshot } from "./screenshotStore";

/** Saves a screenshot and shows the notice for it. Also the second try after a failed save. */
export const saveAndAnnounce = async (screenshot: C64Screenshot): Promise<void> => {
  let place: string | null = null;
  try {
    // Where the app cannot save by itself, the dialog offers what there is.
    if (!canSaveScreenshot()) {
      publishScreenshot({ screenshot, savedPlace: null });
      return;
    }
    place = await saveScreenshot(screenshot);
  } catch (error) {
    reportUserError({
      operation: "SCREENSHOT_SAVE",
      title: "Could not save the screenshot",
      description: "Use Try again or Share on the screenshot notice.",
      error,
    });
  }
  // The focus ring stays inside an open sheet and cannot reach the notice, so a keypad gets the dialog.
  if (getInputModality() === "key-navigation") publishScreenshot({ notice: null, screenshot, savedPlace: place });
  else publishScreenshot({ notice: { screenshot, place } });
};

export const takeAndSave = async (): Promise<void> => {
  // Loaded with the first screenshot, to keep the main bundle small.
  const { takeC64Screenshot } = await import("./c64Screenshot");
  const screenshot = await takeC64Screenshot();
  addLog("info", "Screenshot taken", { filename: screenshot.filename, bytes: screenshot.png.size });
  await saveAndAnnounce(screenshot);
};
