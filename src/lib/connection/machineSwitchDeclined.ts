/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
import { addLog, buildErrorLogDetails } from "@/lib/logging";

const DECLINED_STORAGE_KEY = "c64u_machine_switch_declined_by_device";

type DeclinedByDevice = Record<string, string[]>;

const readDeclined = (): DeclinedByDevice => {
  try {
    const raw = localStorage.getItem(DECLINED_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as DeclinedByDevice) : {};
  } catch (error) {
    addLog("warn", "Could not read the C64s whose switch was declined", buildErrorLogDetails(error as Error));
    return {};
  }
};

const writeDeclined = (declined: DeclinedByDevice) => {
  try {
    localStorage.setItem(DECLINED_STORAGE_KEY, JSON.stringify(declined));
  } catch (error) {
    addLog("warn", "Could not store the C64s whose switch was declined", buildErrorLogDetails(error as Error));
  }
};

const dismissedThisSession = new Map<string, Set<string>>();

export const isMachineSwitchDeclined = (fromDeviceId: string, machineKey: string) =>
  (readDeclined()[fromDeviceId] ?? []).includes(machineKey);

export const rememberMachineSwitchDeclined = (fromDeviceId: string, machineKey: string) => {
  const declined = readDeclined();
  declined[fromDeviceId] = [...new Set([...(declined[fromDeviceId] ?? []), machineKey])];
  writeDeclined(declined);
};

/** A question closed without an answer is not asked again until the app restarts. */
export const dismissMachineSwitchForSession = (fromDeviceId: string, machineKey: string) => {
  dismissedThisSession.set(fromDeviceId, (dismissedThisSession.get(fromDeviceId) ?? new Set()).add(machineKey));
};

export const isMachineSwitchDismissed = (fromDeviceId: string, machineKey: string) =>
  dismissedThisSession.get(fromDeviceId)?.has(machineKey) ?? false;

/** The saved device was deleted or now points at another machine: its answers belonged to the machine it had. */
export const forgetMachineSwitchDeclined = (fromDeviceId: string) => {
  dismissedThisSession.delete(fromDeviceId);
  const declined = readDeclined();
  if (!(fromDeviceId in declined)) return;
  delete declined[fromDeviceId];
  writeDeclined(declined);
};

/** The machine's saved entry was deleted: a machine that later has the same identity key is asked about again. */
export const forgetMachineSwitchDeclinedAbout = (machineKey: string | null) => {
  if (!machineKey) return;
  dismissedThisSession.forEach((keys) => keys.delete(machineKey));
  const declined = readDeclined();
  let changed = false;
  for (const [fromDeviceId, keys] of Object.entries(declined)) {
    const kept = keys.filter((key) => key !== machineKey);
    if (kept.length === keys.length) continue;
    changed = true;
    if (kept.length > 0) declined[fromDeviceId] = kept;
    else delete declined[fromDeviceId];
  }
  if (changed) writeDeclined(declined);
};

export const clearMachineSwitchDeclinedForTests = () => {
  dismissedThisSession.clear();
  try {
    localStorage.removeItem(DECLINED_STORAGE_KEY);
  } catch (error) {
    addLog("warn", "Could not clear the declined switches", buildErrorLogDetails(error as Error));
  }
};
