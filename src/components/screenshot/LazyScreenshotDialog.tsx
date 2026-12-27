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
const Notice = lazy(async () => ({
  default: (await import("@/components/screenshot/ScreenshotNotice")).ScreenshotNotice,
}));

/** Shows the notice and the dialog of a screenshot over any surface. Loaded with the first one. */
export const LazyScreenshotDialog = () => {
  const { notice, screenshot, savedPlace } = useSyncExternalStore(
    subscribeScreenshot,
    getScreenshotState,
    getScreenshotState,
  );
  return (
    <Suspense fallback={null}>
      {notice && <Notice key={notice.screenshot.filename} notice={notice} />}
      {screenshot && <Dialog screenshot={screenshot} savedPlace={savedPlace} />}
    </Suspense>
  );
};
