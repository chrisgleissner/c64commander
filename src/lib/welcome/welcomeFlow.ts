/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { WelcomeChoice } from "@/lib/welcome/welcomeState";

export type WelcomeStep = "intro" | "choose" | "connect" | "connected" | "sid-player" | "demo";

/** Every path has the same three screens: the greeting, the question and the answer's own screen. */
export const WELCOME_STEP_COUNT = 3;

export const stepForChoice = (choice: WelcomeChoice): WelcomeStep => (choice === "c64" ? "connect" : choice);

/** The connect step becomes the connected step by itself when the C64 answers. */
export const resolveStep = (step: WelcomeStep, c64Connected: boolean): WelcomeStep =>
  step === "connect" && c64Connected ? "connected" : step;

export const stepBefore = (step: WelcomeStep): WelcomeStep => {
  if (step === "intro" || step === "choose") return "intro";
  return "choose";
};

export const stepNumber = (step: WelcomeStep): number => {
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

/** Where the left soft key goes: nowhere on the first step, otherwise one step back. */
export const backActionOf = (step: WelcomeStep): "none" | "back" => (step === "intro" ? "none" : "back");
