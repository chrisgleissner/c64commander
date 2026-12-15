/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { isConnectionCriticalConfigWrite } from "@/lib/config/connectionCriticalConfig";
import { logSetupJourney } from "@/lib/connection/setupJourneyLog";
import { addLog } from "@/lib/logging";

export type GuardRequest = Readonly<{ item: string; level: "warn" | "strong" }>;

type PendingGuard = { request: GuardRequest; resolve: (confirmed: boolean) => void };

let pending: PendingGuard | null = null;
const listeners = new Set<() => void>();

const publish = (next: PendingGuard | null) => {
  pending = next;
  listeners.forEach((listener) => listener());
};

export const getPendingGuard = (): GuardRequest | null => pending?.request ?? null;

export const subscribeGuard = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && pending) {
      addLog("warn", "Connection guard dialog went away with a question open; the write is not made", {
        item: pending.request.item,
      });
      answerGuard(false);
    }
  };
};

/** Resolves the open request; the dialog calls this once with the user's choice. */
export const answerGuard = (confirmed: boolean) => {
  const current = pending;
  if (!current) return;
  publish(null);
  logSetupJourney("info", "Connection setup", { step: "guard", level: current.request.level, confirmed });
  current.resolve(confirmed);
};

/**
 * Asks before a config write that could cut the app off from the C64, and resolves true when the
 * write may go ahead. A newer request answers the one it replaces with false, so no caller waits
 * forever.
 */
export const confirmConnectionCriticalWrite = (category: string, item: string, value: string | number) => {
  const level = isConnectionCriticalConfigWrite(category, item, String(value));
  if (level === "none") return Promise.resolve(true);
  if (listeners.size === 0) {
    addLog("warn", "Connection guard has no dialog mounted; writing without asking", { item, level });
    return Promise.resolve(true);
  }
  pending?.resolve(false);
  return new Promise<boolean>((resolve) => publish({ request: { item, level }, resolve }));
};

export const resetGuardForTests = () => {
  pending = null;
  listeners.clear();
};
