/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Suspense, lazy, useEffect } from "react";
import type { ConnectedHelpCardProps } from "@/components/connection/ConnectedHelpCard";
import { addLog } from "@/lib/logging";

const loadSheet = () => import("@/components/connection/ConnectionHelpSheet");
const loadAutomation = () => import("@/components/connection/ConnectionHelpAutomation");
const loadCard = () => import("@/components/connection/ConnectedHelpCard");
const loadSetupHint = () => import("@/components/connection/FirstLaunchSetupHint");

const Sheet = lazy(async () => ({ default: (await loadSheet()).ConnectionHelpSheet }));
const Automation = lazy(async () => ({ default: (await loadAutomation()).ConnectionHelpAutomation }));
const Card = lazy(async () => ({ default: (await loadCard()).ConnectedHelpCard }));
const SetupHint = lazy(async () => ({ default: (await loadSetupHint()).FirstLaunchSetupHint }));

/**
 * Connection help stays out of the startup bundle, which has a size budget. The app starts loading it
 * right after the first render, long before a startup dialog can need a card.
 */
export const LazyConnectionHelpHost = () => {
  useEffect(() => {
    Promise.all([loadSheet(), loadAutomation(), loadCard(), loadSetupHint()]).catch((error: unknown) => {
      const failure = error instanceof Error ? error : new Error(String(error));
      addLog("warn", "Connection help could not be preloaded", { error: failure.message, stack: failure.stack });
    });
  }, []);
  return (
    <>
      <Suspense fallback={null}>
        <Sheet />
      </Suspense>
      <Suspense fallback={null}>
        <Automation />
      </Suspense>
    </>
  );
};

export const LazyConnectedHelpCard = (props: ConnectedHelpCardProps) => (
  <Suspense fallback={props.allGood ?? null}>
    <Card {...props} />
  </Suspense>
);

export const LazyFirstLaunchSetupHint = () => (
  <Suspense fallback={null}>
    <SetupHint />
  </Suspense>
);
