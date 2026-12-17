/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { WelcomeChoice, WelcomeMode } from "@/lib/welcome/welcomeState";

export type WelcomeStep = "intro" | "choose" | "connect" | "connected" | "sid-player" | "demo";

/** Every path has the same three screens: the greeting, the question and the answer's own screen. */
export const WELCOME_STEP_COUNT = 3;

/** An updated installation skips the greeting and the question: it has one screen to connect and one to confirm. */
export const SINGLE_PATH_STEP_COUNT = 2;

export const isSinglePath = (mode: WelcomeMode): boolean => mode !== "first-run";

export const firstStepOf = (mode: WelcomeMode): WelcomeStep => (isSinglePath(mode) ? "connect" : "intro");

export const stepCountOf = (mode: WelcomeMode): number =>
  isSinglePath(mode) ? SINGLE_PATH_STEP_COUNT : WELCOME_STEP_COUNT;

export const stepForChoice = (choice: WelcomeChoice): WelcomeStep => (choice === "c64" ? "connect" : choice);

/** The connect step becomes the connected step by itself when the C64 answers. */
export const resolveStep = (step: WelcomeStep, c64Connected: boolean): WelcomeStep =>
  step === "connect" && c64Connected ? "connected" : step;

export const stepBefore = (step: WelcomeStep): WelcomeStep => {
  if (step === "intro" || step === "choose") return "intro";
  return "choose";
};

export const stepNumber = (step: WelcomeStep, mode: WelcomeMode = "first-run"): number => {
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
 * Where the left soft key goes. On the first step of the full path, and on an updated installation's
 * only path, there is nothing to go back to, except an address form that Back closes.
 */
export const backActionOf = (
  step: WelcomeStep,
  mode: WelcomeMode = "first-run",
  addressOpen = false,
): "none" | "back" => {
  if (isSinglePath(mode)) return addressOpen ? "back" : "none";
  return step === "intro" ? "none" : "back";
};
