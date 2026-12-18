/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { WelcomeChoice, WelcomeMode } from "@/lib/welcome/welcomeState";

/**
 * `current` and `another` exist only in the wizard the user opens by hand: it shows which C64 is connected, and
 * the search for a second one.
 */
export type WelcomeStep = "intro" | "choose" | "connect" | "connected" | "sid-player" | "demo" | "current" | "another";

/** Every path has the same three screens: the greeting, the question and the answer's own screen. */
export const WELCOME_STEP_COUNT = 3;

/** An updated installation skips the greeting and the question: it has one screen to connect and one to confirm. */
export const SINGLE_PATH_STEP_COUNT = 2;

/** The wizard opened by hand is one screen that changes with the connection, so it shows no counter. */
export const MANUAL_STEP_COUNT = 1;

export const isSinglePath = (mode: WelcomeMode): boolean => mode !== "first-run";

export const firstStepOf = (mode: WelcomeMode): WelcomeStep => (isSinglePath(mode) ? "connect" : "intro");

export const stepCountOf = (mode: WelcomeMode): number =>
  mode === "manual" ? MANUAL_STEP_COUNT : mode === "update" ? SINGLE_PATH_STEP_COUNT : WELCOME_STEP_COUNT;

export const stepForChoice = (choice: WelcomeChoice): WelcomeStep => (choice === "c64" ? "connect" : choice);

/**
 * The connect step becomes the connected step by itself when the C64 answers. In the wizard opened by hand it
 * never does: a connected C64 is shown as the current one, until the user asks to connect another.
 */
export const resolveStep = (
  step: WelcomeStep,
  c64Connected: boolean,
  mode: WelcomeMode = "first-run",
  searchingForAnother = false,
): WelcomeStep => {
  if (step !== "connect") return step;
  if (mode === "manual" && searchingForAnother) return "another";
  if (!c64Connected) return step;
  return mode === "manual" ? "current" : "connected";
};

export const stepBefore = (step: WelcomeStep): WelcomeStep => {
  if (step === "intro" || step === "choose") return "intro";
  return "choose";
};

export const stepNumber = (step: WelcomeStep, mode: WelcomeMode = "first-run"): number => {
  if (mode === "manual") return 1;
  if (isSinglePath(mode)) return step === "connect" ? 1 : SINGLE_PATH_STEP_COUNT;
  if (step === "intro") return 1;
  if (step === "choose") return 2;
  return 3;
};

/** The choice a step belongs to, so Back from it can undo what entering it did. */
export const choiceOfStep = (step: WelcomeStep): WelcomeChoice | null => {
  if (step === "connect" || step === "connected") return "c64";
  if (step === "sid-player" || step === "demo") return step;
  return null;
};

/**
 * Where the left soft key goes. On the first step of the full path, and on an updated installation's only path,
 * there is nothing to go back to, except an address form that Back closes. The wizard opened by hand closes.
 */
export const backActionOf = (
  step: WelcomeStep,
  mode: WelcomeMode = "first-run",
  addressOpen = false,
): "none" | "back" | "close" => {
  if (mode === "manual") return addressOpen || step === "another" ? "back" : "close";
  if (isSinglePath(mode)) return addressOpen ? "back" : "none";
  return step === "intro" ? "none" : "back";
};
