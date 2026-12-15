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
import { loadWelcomeState, saveWelcomeState, type WelcomeChoice, type WelcomeState } from "@/lib/welcome/welcomeState";

export type WelcomeDueInputs = {
  state: WelcomeState;
  startupMode: StartupMode;
  neverConnected: boolean;
  tour: TourState;
};

/**
 * A new installation: no welcome answer yet, the default start-up mode, no device ever reached and no tour
 * taken. Anything else is an install that predates the welcome, which never sees it.
 */
export const isWelcomeDue = ({ state, startupMode, neverConnected, tour }: WelcomeDueInputs): boolean =>
  state.completedAt === null &&
  state.skippedAt === null &&
  startupMode === "default" &&
  neverConnected &&
  tour.completedAt === null &&
  tour.skippedAt === null;

/*
 * Whether the welcome is on screen is a fact of this session, not something re-derived from storage.
 * Choosing SID Player or Demo Mode changes the start-up mode, which would make a derived answer flip
 * to "not due" while the welcome is still showing its last step.
 */
let open = false;
const listeners = new Set<() => void>();

const setOpen = (next: boolean) => {
  if (open === next) return;
  open = next;
  listeners.forEach((listener) => listener());
};

/** Every surface that competes with the welcome asks this one function whether it may appear. */
export const isWelcomeActive = (): boolean => open;

export const subscribeWelcome = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Opens the welcome when this is a new installation. Called once, before the first connection attempt starts. */
export const beginWelcomeIfDue = (): boolean => {
  if (open) return true;
  const due = isWelcomeDue({
    state: loadWelcomeState(),
    startupMode: loadStartupMode(),
    neverConnected: hasNeverConnectedDevice(),
    tour: loadTourState(),
  });
  if (due) {
    addLog("info", "Welcome opened on a new installation");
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

/** Skipping ends the welcome and the tour that would follow it, and keeps what was chosen so far. */
export const skipWelcome = (now: number = Date.now()): void => {
  saveWelcomeState({ ...loadWelcomeState(), skippedAt: now });
  const tour = loadTourState();
  saveTourState({ ...tour, skippedAt: tour.skippedAt ?? now });
  setOpen(false);
};

/** Somebody who said they own a C64 and has never reached one gets Home's connection help, not a Demo Mode offer. */
export const welcomeChoiceWithholdsDemoOffer = (): boolean =>
  loadWelcomeState().choice === "c64" && hasNeverConnectedDevice();

export const resetWelcomeSessionForTests = (): void => {
  open = false;
  listeners.clear();
};
