/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addErrorLog } from "@/lib/logging";

export const WELCOME_STATE_KEY = "c64u_welcome_state:v1";

export type WelcomeChoice = "c64" | "sid-player" | "demo";

/** A new installation, an updated one that never connected, or a wizard the user opened by hand. */
export type WelcomeMode = "first-run" | "update" | "manual";

const WELCOME_CHOICES: readonly WelcomeChoice[] = ["c64", "sid-player", "demo"];

export interface WelcomeState {
  completedAt: number | null;
  skippedAt: number | null;
  /** What the person said they came for. Kept after Skip, so later launches know who they are. */
  choice: WelcomeChoice | null;
}

export const EMPTY_WELCOME_STATE: WelcomeState = { completedAt: null, skippedAt: null, choice: null };

const isWelcomeChoice = (value: unknown): value is WelcomeChoice => WELCOME_CHOICES.includes(value as WelcomeChoice);

export const loadWelcomeState = (): WelcomeState => {
  if (typeof localStorage === "undefined") return { ...EMPTY_WELCOME_STATE };
  try {
    const raw = localStorage.getItem(WELCOME_STATE_KEY);
    if (!raw) return { ...EMPTY_WELCOME_STATE };
    const parsed = JSON.parse(raw) as Partial<WelcomeState> | null;
    if (!parsed || typeof parsed !== "object") return { ...EMPTY_WELCOME_STATE };
    return {
      completedAt: typeof parsed.completedAt === "number" ? parsed.completedAt : null,
      skippedAt: typeof parsed.skippedAt === "number" ? parsed.skippedAt : null,
      choice: isWelcomeChoice(parsed.choice) ? parsed.choice : null,
    };
  } catch (error) {
    addErrorLog("Failed to read the welcome state", { error: (error as Error).message, stack: (error as Error).stack });
    return { ...EMPTY_WELCOME_STATE };
  }
};

export const saveWelcomeState = (state: WelcomeState): void => {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(WELCOME_STATE_KEY, JSON.stringify(state));
  } catch (error) {
    addErrorLog("Failed to persist the welcome state", {
      error: (error as Error).message,
      stack: (error as Error).stack,
    });
  }
};
