/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Suspense, lazy, useLayoutEffect } from "react";
import { useWelcomeActive } from "@/hooks/useWelcomeActive";
import { beginWelcomeIfDue } from "@/lib/welcome/welcomeSession";

const WelcomeFlow = lazy(() => import("@/components/welcome/WelcomeFlow"));

/**
 * Opens the welcome on a new installation. What stays eager is this host and one storage read: the
 * flow itself is loaded on demand, behind an opaque cover so the app never shows through meanwhile.
 *
 * The decision is taken in a layout effect, which runs before the connection controller's first
 * search, so that search already knows the welcome is open.
 */
export function WelcomeHost() {
  const active = useWelcomeActive();
  useLayoutEffect(() => {
    beginWelcomeIfDue();
  }, []);
  if (!active) return null;
  return (
    <Suspense fallback={<div className="fixed inset-0 z-[80] bg-background" data-testid="welcome-loading" />}>
      <WelcomeFlow />
    </Suspense>
  );
}
