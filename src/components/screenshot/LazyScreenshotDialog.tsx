/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Suspense, lazy, useSyncExternalStore } from "react";
import { getScreenshotState, subscribeScreenshot } from "@/lib/screenshot/screenshotStore";

const Dialog = lazy(async () => ({
  default: (await import("@/components/screenshot/ScreenshotDialog")).ScreenshotDialog,
}));

/** Shows a screenshot over whatever surface it was taken from. Loaded with the first one. */
export const LazyScreenshotDialog = () => {
  const { screenshot } = useSyncExternalStore(subscribeScreenshot, getScreenshotState, getScreenshotState);
  if (!screenshot) return null;
  return (
    <Suspense fallback={null}>
      <Dialog screenshot={screenshot} />
    </Suspense>
  );
};
