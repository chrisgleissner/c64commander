/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog } from "@/lib/logging";
import { logSetupJourney } from "@/lib/connection/setupJourneyLog";
import type { ContributorKey } from "@/lib/diagnostics/healthModel";

export type RepairConsent = "accepted" | "declined" | "not-asked";

type OptionalServiceKey = Extract<ContributorKey, "FTP" | "TELNET">;

const REPAIR_CONSENT_KEY = "c64u_repair_consent";
const OPTIONAL_SERVICES: readonly OptionalServiceKey[] = ["FTP", "TELNET"];

const listeners = new Set<() => void>();

const isConsent = (value: unknown): value is RepairConsent => value === "accepted" || value === "declined";

const readAnswers = (): Record<string, RepairConsent> => {
  if (typeof localStorage === "undefined") return {};
  const raw = localStorage.getItem(REPAIR_CONSENT_KEY);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const answers: Record<string, RepairConsent> = {};
    for (const [key, answer] of Object.entries(parsed)) {
      if (isConsent(answer)) answers[key] = answer;
    }
    return answers;
  } catch (error) {
    addLog("warn", "Repair consent store is unreadable; treating every device as not asked", {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    return {};
  }
};

export const getRepairConsent = (uniqueId: string | null | undefined): RepairConsent => {
  const key = uniqueId?.trim();
  if (!key) return "not-asked";
  return readAnswers()[key] ?? "not-asked";
};

export const setRepairConsent = (uniqueId: string | null | undefined, answer: RepairConsent): void => {
  const key = uniqueId?.trim();
  if (!key || typeof localStorage === "undefined") return;
  const answers = readAnswers();
  if ((answers[key] ?? "not-asked") === answer) return;
  if (answer === "not-asked") {
    delete answers[key];
  } else {
    answers[key] = answer;
  }
  localStorage.setItem(REPAIR_CONSENT_KEY, JSON.stringify(answers));
  logSetupJourney("info", "Connection setup", { step: "consent", answer });
  listeners.forEach((listener) => listener());
};

export const subscribeRepairConsent = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The optional services whose failures must not degrade the badge: both, once the user declined the repair. */
export const getDeclinedServices = (uniqueId: string | null | undefined): readonly OptionalServiceKey[] =>
  getRepairConsent(uniqueId) === "declined" ? OPTIONAL_SERVICES : [];
