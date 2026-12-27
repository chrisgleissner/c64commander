/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useSyncExternalStore } from "react";
import { getScreenshotState, subscribeScreenshot } from "@/lib/screenshot/screenshotStore";

/** True while a screenshot is on its way, so that its buttons can say so. */
export const useScreenshotTaking = (): boolean =>
  useSyncExternalStore(
    subscribeScreenshot,
    () => getScreenshotState().taking,
    () => getScreenshotState().taking,
  );
