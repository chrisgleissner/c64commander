/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useRef } from "react";
import { logSetupJourney } from "@/lib/connection/setupJourneyLog";
import { ConnectionCriticalGuardDialog } from "@/components/config/ConnectionCriticalGuardDialog";
import { useConnectionHelp } from "@/hooks/useConnectionHelp";
import { useConnectionState } from "@/hooks/useConnectionState";
import { useFirstSetupWatch, useSetupWatch } from "@/hooks/useSetupWatch";
import { useWelcomeActive } from "@/hooks/useWelcomeActive";
import { toast } from "@/hooks/use-toast";
import { SETUP_FOUND } from "@/lib/connection/connectionHelpActionMessages";
import { getC64API } from "@/lib/c64api";
import { useAppMode } from "@/lib/appMode/appModeStore";
import { registerRepairActionHandler } from "@/lib/connection/connectionHelpActions";
import { openConnectionHelp } from "@/lib/connection/connectionHelpSheet";
import { getConnectionSnapshot } from "@/lib/connection/connectionManager";
import { takeDeviceSnapshot } from "@/lib/connection/deviceServiceSnapshot";
import { recordSetupWatching } from "@/lib/connection/connectionHelpState";
import { handleRepairAction } from "@/lib/connection/repairActionHandler";
import { hasNeverConnectedDevice } from "@/lib/connection/demoOfferMemory";

const SETUP_OFFERS = new Set(["finish-setup"]);

/**
 * The app-wide side of connection help: it reads the service state of each newly connected C64,
 * offers setup once per C64 and session, watches for a C64 that is being set up, runs repairs, and
 * hosts the dialog that guards settings which would cut the app off.
 */
/** The connect that follows a find takes a few seconds; a connection long after the watch ended is not its doing. */
const SETUP_FOUND_TOAST_WINDOW_MS = 30_000;

export function ConnectionHelpAutomation() {
  const connection = useConnectionState();
  const sidPlayer = useAppMode() === "sid-player";
  const welcomeActive = useWelcomeActive();
  const connectionHelp = useConnectionHelp();
  const deviceInfo = connection.state === "REAL_CONNECTED" ? connection.deviceInfo : null;
  const offeredTo = useRef(new Set<string>());

  useEffect(() => {
    if (hasNeverConnectedDevice()) logSetupJourney("info", "Connection setup", { step: "first-launch" });
  }, []);

  useEffect(
    () =>
      registerRepairActionHandler((actionId, situation) => {
        const snapshot = getConnectionSnapshot();
        const info = snapshot.state === "REAL_CONNECTED" ? snapshot.deviceInfo : null;
        return handleRepairAction(actionId, situation, {
          api: getC64API(),
          uniqueId: info?.unique_id ?? null,
          product: info?.product ?? null,
          firmware: info?.firmware_version ?? null,
        });
      }),
    [],
  );

  const connected = deviceInfo !== null;
  const uniqueId = deviceInfo?.unique_id ?? null;
  const product = deviceInfo?.product ?? null;
  const firmware = deviceInfo?.firmware_version ?? null;
  useEffect(() => {
    if (!connected) return;
    const api = getC64API();
    void takeDeviceSnapshot(api, { host: api.getDeviceHost(), product, firmware });
  }, [connected, uniqueId, product, firmware]);

  const situation = connectionHelp.diagnosis.id;
  useEffect(() => {
    if (sidPlayer || !uniqueId || !SETUP_OFFERS.has(situation) || offeredTo.current.has(uniqueId)) return;
    offeredTo.current.add(uniqueId);
    // The welcome shows this offer inline on its own screen, so the sheet is not opened over it.
    if (!welcomeActive) openConnectionHelp();
  }, [sidPlayer, situation, uniqueId, welcomeActive]);

  // The welcome runs its own watch while its connect screen is open.
  const watchedSituation =
    sidPlayer || welcomeActive || connection.state === "REAL_CONNECTED" || connection.state === "DEMO_ACTIVE"
      ? null
      : situation;
  const neverConnected = hasNeverConnectedDevice();
  const watchedHost = connectionHelp.facts.attemptedHost ?? null;
  const setupCardWatching = useSetupWatch(neverConnected ? null : watchedSituation, watchedHost);
  const firstSetupWatching = useFirstSetupWatch(neverConnected ? watchedSituation : null, watchedHost);
  const watching = setupCardWatching || firstSetupWatching;
  useEffect(() => recordSetupWatching(watching), [watching]);

  const watch = useRef<{ running: boolean; endedAt: number | null }>({ running: false, endedAt: null });
  useEffect(() => {
    const seen = watch.current;
    if (!connected) {
      if (watching) seen.running = true;
      else if (seen.running) watch.current = { running: false, endedAt: Date.now() };
      return;
    }
    const watchedRecently =
      seen.running || (seen.endedAt !== null && Date.now() - seen.endedAt <= SETUP_FOUND_TOAST_WINDOW_MS);
    watch.current = { running: false, endedAt: null };
    if (watchedRecently) toast({ title: SETUP_FOUND, alwaysVisible: true });
  }, [connected, watching]);

  return <ConnectionCriticalGuardDialog />;
}
