/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Suspense, lazy, useEffect, useRef, useState } from "react";

import { useInterstitialActive } from "@/components/ui/interstitial-state";
import { useConnectionState } from "@/hooks/useConnectionState";
import { useDeviceDiscovery } from "@/hooks/useDeviceDiscovery";
import { useWelcomeActive } from "@/hooks/useWelcomeActive";
import { addErrorLog } from "@/lib/logging";
import {
  loadTourState,
  shouldOfferTourOnLaunch,
  subscribeTourStart,
  type TourStartRequest,
} from "@/lib/tour/tourState";

/**
 * Decides WHETHER the tour runs; the driver, loaded on demand, decides what it does.
 *
 * The two are split so the driver's step descriptors, spotlight geometry and scrim never reach the
 * index bundle. What stays eager is this: a subscription and one localStorage read.
 *
 * The first-launch offer waits for every startup interstitial to go (spec.md section 8.1) — the
 * splash and fade, a search for the device, the simulated-device offer and the welcome — because a
 * tour that began under one of them would spotlight a page nobody could see. The welcome starts the
 * tour itself when it ends, so the offer never competes with it.
 *
 * It does not navigate. An earlier version routed to Home before starting, which took a user who
 * had deep-linked somewhere else away from the page they asked for. The first step has no anchor,
 * and every step that does navigates to its own page anyway.
 */
const loadTourDriver = () => import("@/components/tour/TourDriver");
const TourDriver = lazy(loadTourDriver);

/** How long after the last interstitial closes before the tour is offered. */
const SETTLE_MS = 900;

export const TourHost = () => {
  const interstitialActive = useInterstitialActive();
  // Finding a device can end in a device picker seconds after launch; a tour begun meanwhile ran under it.
  // Any search counts, not only the ones the app starts: a retry from a first-run surface is a manual one.
  const connection = useConnectionState();
  const discovery = useDeviceDiscovery();
  const welcomeActive = useWelcomeActive();
  const findingDevice =
    connection.state === "UNKNOWN" || connection.state === "DISCOVERING" || discovery.phase === "scanning";
  const launchBusy = interstitialActive || findingDevice || welcomeActive;
  const [request, setRequest] = useState<TourStartRequest | null>(null);
  const offeredRef = useRef(false);

  useEffect(() => subscribeTourStart(setRequest), []);

  useEffect(() => {
    if (!welcomeActive) return;
    void loadTourDriver().catch((error: unknown) => {
      addErrorLog("Could not preload the tour during welcome", {
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
    });
  }, [welcomeActive]);

  // A sheet opened over a running tour (the collection download, say) ends it: two guides on one screen help nobody.
  useEffect(() => {
    if (request !== null && interstitialActive) setRequest(null);
  }, [interstitialActive, request]);

  useEffect(() => {
    if (request !== null || offeredRef.current || launchBusy) return undefined;
    if (!shouldOfferTourOnLaunch(loadTourState())) return undefined;
    const timer = setTimeout(() => {
      offeredRef.current = true;
      setRequest({});
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [launchBusy, request]);

  if (request === null) return null;

  return (
    <Suspense fallback={null}>
      <TourDriver request={request} onFinished={() => setRequest(null)} />
    </Suspense>
  );
};
