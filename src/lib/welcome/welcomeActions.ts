/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { loadStartupMode, saveStartupModeByUser, type AppMode } from "@/lib/appMode/appModeStore";
import { enterSidPlayer, switchToFullApp } from "@/lib/appMode";
import {
  getConnectionSnapshot,
  pinDemoModeByUserChoice,
  transitionToOfflineNoDemo,
} from "@/lib/connection/connectionManager";
import {
  acknowledgeDeviceDiscoveryResults,
  discardDeviceDiscovery,
  discardUserStartedDeviceDiscovery,
} from "@/lib/deviceDiscovery/discoveryManager";
import { clearHistoryBaseline } from "@/lib/navigation/navigateBack";
import { requestTourStart } from "@/lib/tour/tourState";
import { tourStepsFor } from "@/lib/tour/steps";
import { closeWelcome, completeWelcome, recordWelcomeChoice, skipWelcome } from "@/lib/welcome/welcomeSession";
import type { WelcomeChoice, WelcomeMode } from "@/lib/welcome/welcomeState";

export const chooseSidPlayer = async (): Promise<void> => {
  recordWelcomeChoice("sid-player");
  await enterSidPlayer();
};

export const chooseDemo = async (): Promise<void> => {
  recordWelcomeChoice("demo");
  saveStartupModeByUser("demo");
  discardDeviceDiscovery();
  await pinDemoModeByUserChoice();
};

/** Somebody in SID Player who wants to connect a C64 leaves SID Player first; the C64's pages are not there before. */
export const leaveSidPlayer = (): Promise<void> => switchToFullApp();

/** Going back from a choice's screen puts the app as the welcome found it, and searches for a C64 again. */
export const undoChoice = async (choice: WelcomeChoice | null): Promise<void> => {
  if (choice === "sid-player" || choice === "demo") await switchToFullApp();
};

/** The tour's first step only greets, which the welcome has just done, so the tour opens on its second. */
export const tourStepAfterGreeting = (appMode: AppMode): string | undefined => tourStepsFor(appMode)[1]?.id;

/**
 * A new installation continues into the tour. An updated one has taken the tour already and ends here. One the user
 * opened by hand only closes, and leaves the page the user came from as it is.
 */
export const finishWelcome = (mode: WelcomeMode = "first-run"): void => {
  if (mode === "manual") {
    discardUserStartedDeviceDiscovery();
    acknowledgeDeviceDiscoveryResults();
    closeWelcome();
    return;
  }
  acknowledgeDeviceDiscoveryResults();
  completeWelcome();
  if (mode !== "first-run") return;
  const appMode: AppMode = loadStartupMode() === "sid-player" ? "sid-player" : "full";
  requestTourStart({ fromStepId: tourStepAfterGreeting(appMode) });
};

/**
 * A C64 that connects from the wizard ends a start-up mode that would ignore it: Demo Mode would start again on the
 * next launch, and SID Player would keep the C64's pages away.
 */
export const leaveStartupModeForConnectedC64 = (): void => {
  if (loadStartupMode() === "default") return;
  saveStartupModeByUser("default");
  clearHistoryBaseline();
};

/**
 * Skip ends the welcome and leaves the app offline on Home. A search still running is ended too, because
 * with the welcome gone its failure would offer Demo Mode, which nobody chose.
 */
export const leaveWelcome = async (mode: WelcomeMode = "first-run"): Promise<void> => {
  if (mode === "manual") {
    discardUserStartedDeviceDiscovery();
    closeWelcome();
    return;
  }
  const { state } = getConnectionSnapshot();
  discardDeviceDiscovery();
  if (loadStartupMode() !== "default") {
    saveStartupModeByUser("default");
    clearHistoryBaseline();
  }
  const offline = state !== "OFFLINE_NO_DEMO" ? transitionToOfflineNoDemo("manual") : undefined;
  skipWelcome();
  await offline;
};
