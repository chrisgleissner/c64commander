/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { loadStartupMode, type StartupMode } from "@/lib/appMode/appModeStore";
import { hasNeverConnectedDevice } from "@/lib/connection/demoOfferMemory";
import { addLog } from "@/lib/logging";
import { loadTourState, saveTourState, type TourState } from "@/lib/tour/tourState";
import {
  loadWelcomeState,
  saveWelcomeState,
  type WelcomeChoice,
  type WelcomeMode,
  type WelcomeState,
} from "@/lib/welcome/welcomeState";

export type WelcomeDueInputs = {
  state: WelcomeState;
  startupMode: StartupMode;
  neverConnected: boolean;
};

/**
 * Everybody who never reached a C64, kept the default start-up mode and has not answered the wizard sees it
 * once, whether they just installed the app or updated it.
 */
export const isWelcomeDue = ({ state, startupMode, neverConnected }: WelcomeDueInputs): boolean =>
  state.completedAt === null && state.skippedAt === null && startupMode === "default" && neverConnected;

/** Somebody who already finished or skipped the tour knows the app, so the wizard goes straight to the C64. */
export const welcomeModeFor = (tour: TourState): WelcomeMode =>
  tour.completedAt !== null || tour.skippedAt !== null ? "update" : "first-run";

/*
 * Whether the welcome is on screen is a fact of this session, not something re-derived from storage.
 * Choosing SID Player or Demo Mode changes the start-up mode, which would make a derived answer flip
 * to "not due" while the welcome is still showing its last step.
 */
let open = false;
let mode: WelcomeMode = "first-run";
const listeners = new Set<() => void>();

const setOpen = (next: boolean) => {
  if (open === next) return;
  open = next;
  listeners.forEach((listener) => listener());
};

/** Every surface that competes with the welcome asks this one function whether it may appear. */
export const isWelcomeActive = (): boolean => open;

export const getWelcomeMode = (): WelcomeMode => mode;

export const subscribeWelcome = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Opens the welcome for an installation that never connected. Called once, before the first connection attempt. */
export const beginWelcomeIfDue = (): boolean => {
  if (open) return true;
  const due = isWelcomeDue({
    state: loadWelcomeState(),
    startupMode: loadStartupMode(),
    neverConnected: hasNeverConnectedDevice(),
  });
  if (due) {
    mode = welcomeModeFor(loadTourState());
    addLog("info", "Welcome opened", { mode });
    setOpen(true);
  }
  return due;
};

export const recordWelcomeChoice = (choice: WelcomeChoice): void => {
  saveWelcomeState({ ...loadWelcomeState(), choice });
};

export const completeWelcome = (now: number = Date.now()): void => {
  saveWelcomeState({ ...loadWelcomeState(), completedAt: now });
  setOpen(false);
};

/** Skipping ends the welcome and a tour that would follow it, and keeps what was chosen so far. */
export const skipWelcome = (now: number = Date.now()): void => {
  saveWelcomeState({ ...loadWelcomeState(), skippedAt: now });
  const tour = loadTourState();
  if (tour.completedAt === null && tour.skippedAt === null) saveTourState({ ...tour, skippedAt: now });
  setOpen(false);
};

/** Somebody who said they own a C64 and has never reached one gets Home's connection help, not a Demo Mode offer. */
export const welcomeChoiceWithholdsDemoOffer = (): boolean =>
  loadWelcomeState().choice === "c64" && hasNeverConnectedDevice();

export const resetWelcomeSessionForTests = (): void => {
  open = false;
  mode = "first-run";
  listeners.clear();
};
