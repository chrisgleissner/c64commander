/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Suspense, lazy, useSyncExternalStore } from "react";
import { useConnectionState } from "@/hooks/useConnectionState";
import { useWelcomeActive } from "@/hooks/useWelcomeActive";
import { useDeviceDiscovery } from "@/hooks/useDeviceDiscovery";
import {
  getAutoConnect,
  isAutoConnectPending,
  isAutomaticResultFresh,
  subscribeAutoConnect,
} from "@/lib/connection/autoConnectSingle";

const Controller = lazy(async () => ({
  default: (await import("@/components/connection/AutoConnectSingle")).AutoConnectSingle,
}));

/** Loads the automatic connection only once a search has found a C64 to connect to, so it costs nothing at startup. */
export const LazyAutoConnectSingle = () => {
  const discovery = useDeviceDiscovery();
  const connection = useConnectionState();
  const welcomeActive = useWelcomeActive();
  const auto = useSyncExternalStore(subscribeAutoConnect, getAutoConnect, getAutoConnect);
  const pending =
    !welcomeActive &&
    discovery.phase === "complete" &&
    !discovery.acknowledged &&
    isAutomaticResultFresh(discovery) &&
    isAutoConnectPending(discovery.candidates, connection.state, discovery.phase);
  if (!pending && auto.phase === "idle") return null;
  return (
    <Suspense fallback={null}>
      <Controller />
    </Suspense>
  );
};
