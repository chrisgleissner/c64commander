/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog } from "@/lib/logging";
import { reportUserError } from "@/lib/uiErrors";
import type { C64Screenshot } from "./c64Screenshot";

/** The screenshot that the dialog shows. `taking` covers the time until there is one. */
export interface ScreenshotState {
  taking: boolean;
  screenshot: C64Screenshot | null;
}

let state: ScreenshotState = { taking: false, screenshot: null };
const listeners = new Set<() => void>();

const update = (next: ScreenshotState) => {
  state = next;
  listeners.forEach((listener) => listener());
};

export const getScreenshotState = (): ScreenshotState => state;

export const subscribeScreenshot = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Takes a screenshot and shows it with Share and Save. A second press while one is on its way changes nothing. */
export const requestScreenshot = async (): Promise<void> => {
  if (state.taking) return;
  update({ taking: true, screenshot: null });
  let screenshot: C64Screenshot | null = null;
  try {
    // Loaded with the first screenshot, to keep the main bundle small.
    const { takeC64Screenshot } = await import("./c64Screenshot");
    screenshot = await takeC64Screenshot();
    addLog("info", "Screenshot taken", { filename: screenshot.filename, bytes: screenshot.png.size });
  } catch (error) {
    reportUserError({
      operation: "SCREENSHOT_TAKE",
      title: "Could not take the screenshot",
      description:
        error instanceof Error && error.name === "ScreenshotError" ? error.message : "Something went wrong. Try again.",
      error,
    });
  }
  update({ taking: false, screenshot });
};

export const dismissScreenshot = (): void => update({ ...state, screenshot: null });
