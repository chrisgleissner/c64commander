/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Suspense, lazy, useEffect } from "react";
import { LazyDialogBoundary } from "@/components/diagnostics/LazyDialogBoundary";
import { addLog } from "@/lib/logging";

const loadOverlay = () => import("@/components/diagnostics/GlobalDiagnosticsOverlay");

const Overlay = lazy(async () => ({ default: (await loadOverlay()).GlobalDiagnosticsOverlay }));

export const preloadGlobalDiagnosticsOverlay = (load: () => Promise<unknown> = loadOverlay): Promise<void> =>
  load().then(
    () => undefined,
    (error: unknown) => {
      const failure = error instanceof Error ? error : new Error(String(error));
      addLog("warn", "The diagnostics overlay could not be preloaded", {
        error: failure.message,
        stack: failure.stack,
      });
    },
  );

/**
 * The diagnostics overlay stays out of the startup bundle, which has a size budget. It starts loading right after
 * the first render. An open request made earlier waits in session storage until the overlay mounts.
 */
export const LazyGlobalDiagnosticsOverlay = () => {
  useEffect(() => {
    void preloadGlobalDiagnosticsOverlay();
  }, []);
  return (
    <LazyDialogBoundary
      operation="DIAGNOSTICS_LOAD"
      title="Diagnostics could not be opened"
      description="Its code did not load. Reload the app and try again."
    >
      <Suspense fallback={null}>
        <Overlay />
      </Suspense>
    </LazyDialogBoundary>
  );
};
