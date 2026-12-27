/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { reportUserError } from "@/lib/uiErrors";
import type { C64Screenshot } from "./c64Screenshot";

/** A screenshot that was just taken. `place` says where it was saved, and is null when saving failed. */
export interface ScreenshotNoticeState {
  screenshot: C64Screenshot;
  place: string | null;
}

export interface ScreenshotState {
  taking: boolean;
  /** The short notice with the thumbnail and Share. */
  notice: ScreenshotNoticeState | null;
  /** The screenshot that the dialog shows. */
  screenshot: C64Screenshot | null;
  savedPlace: string | null;
}

let state: ScreenshotState = { taking: false, notice: null, screenshot: null, savedPlace: null };
const listeners = new Set<() => void>();

const update = (next: Partial<ScreenshotState>) => {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
};

/** For the flow that takes and saves, which is loaded on demand. */
export const publishScreenshot = (next: Partial<ScreenshotState>): void => update(next);

export const getScreenshotState = (): ScreenshotState => state;

export const subscribeScreenshot = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Takes a screenshot and saves it. A second press while one is on its way changes nothing. */
export const requestScreenshot = async (): Promise<void> => {
  if (state.taking) return;
  update({ taking: true });
  try {
    const { takeAndSave } = await import("./screenshotFlow");
    await takeAndSave();
  } catch (error) {
    reportUserError({
      operation: "SCREENSHOT_TAKE",
      title: "Could not take the screenshot",
      description:
        error instanceof Error && error.name === "ScreenshotError" ? error.message : "Something went wrong. Try again.",
      error,
    });
  }
  update({ taking: false });
};

export const openScreenshot = ({ screenshot, place }: ScreenshotNoticeState): void =>
  update({ notice: null, screenshot, savedPlace: place });

export const dismissScreenshotNotice = (): void => update({ notice: null });

export const dismissScreenshot = (): void => update({ screenshot: null });
