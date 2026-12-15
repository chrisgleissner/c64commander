/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Suspense, lazy, useEffect } from "react";
import { addLog } from "@/lib/logging";

const loadInterstitial = () => import("@/components/DemoModeInterstitial");

const Interstitial = lazy(async () => ({ default: (await loadInterstitial()).DemoModeInterstitial }));

export const preloadDemoModeInterstitial = (load: () => Promise<unknown> = loadInterstitial): Promise<void> =>
  load().then(
    () => undefined,
    (error: unknown) => {
      const failure = error instanceof Error ? error : new Error(String(error));
      addLog("warn", "The Demo Mode offer could not be preloaded", { error: failure.message, stack: failure.stack });
    },
  );

/** The Demo Mode offer, loaded after startup so that it is ready before any connection attempt fails. */
export const LazyDemoModeInterstitial = () => {
  useEffect(() => {
    void preloadDemoModeInterstitial();
  }, []);
  return (
    <Suspense fallback={null}>
      <Interstitial />
    </Suspense>
  );
};
