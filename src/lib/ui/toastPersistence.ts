/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

type ToastKind = { variant?: string | null; action?: unknown };

/** Only an error stays until the user closes it. */
export const staysUntilHandled = (toast: ToastKind): boolean => toast.variant === "destructive";

/** An error or a toast with a button is drawn again after a newer toast covered it. */
export const waitsWhenCovered = (toast: ToastKind): boolean => staysUntilHandled(toast) || Boolean(toast.action);

const SHORT_MESSAGE_WORDS = 8;
const EXTRA_MS_PER_WORD = 300;
const EXTRA_MS_TO_REACH_A_BUTTON = 4_000;
const LONGEST_MS = 10_000;

const countWords = (...texts: unknown[]): number =>
  texts.reduce<number>(
    (total, text) => total + (typeof text === "string" ? text.split(/\s+/).filter(Boolean).length : 0),
    0,
  );

/**
 * How long a toast that closes by itself stays: the setting for a short message, more for a longer
 * text and for a button, so that a slow reader can finish and reach the button, but never over 10 s.
 */
export const selfClosingDurationMs = (
  toast: { title?: unknown; description?: unknown; action?: unknown },
  shortMessageMs: number,
): number => {
  const extraWords = Math.max(0, countWords(toast.title, toast.description) - SHORT_MESSAGE_WORDS);
  const reachMs = toast.action ? EXTRA_MS_TO_REACH_A_BUTTON : 0;
  return Math.min(LONGEST_MS, shortMessageMs + extraWords * EXTRA_MS_PER_WORD + reachMs);
};
