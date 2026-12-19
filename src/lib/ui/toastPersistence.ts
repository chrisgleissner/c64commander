/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

type ToastKind = { variant?: string | null; action?: unknown };

/** Longer than the default notice, so there is time to read the message and reach its button. */
export const ACTION_NOTICE_DURATION_MS = 10_000;

/** Only an error stays until the user closes it. */
export const staysUntilHandled = (toast: ToastKind): boolean => toast.variant === "destructive";

/** An error or a toast with a button is drawn again after a newer toast covered it. */
export const waitsWhenCovered = (toast: ToastKind): boolean => staysUntilHandled(toast) || Boolean(toast.action);

/** How long a toast that closes by itself stays on screen. */
export const selfClosingDurationMs = (toast: ToastKind, noticeDurationMs: number): number =>
  toast.action ? ACTION_NOTICE_DURATION_MS : noticeDurationMs;
