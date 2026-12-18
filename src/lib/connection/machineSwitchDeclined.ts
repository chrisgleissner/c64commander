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

/** `legacyUniqueId` is the unique id alone, which is how earlier versions stored a decline. */
export const isMachineSwitchDeclined = (fromDeviceId: string, machineKey: string, legacyUniqueId: string | null) => {
  const stored = readDeclined()[fromDeviceId] ?? [];
  return stored.includes(machineKey) || (legacyUniqueId !== null && stored.includes(legacyUniqueId));
};

export const rememberMachineSwitchDeclined = (fromDeviceId: string, machineKey: string) => {
  const declined = readDeclined();
  declined[fromDeviceId] = [...new Set([...(declined[fromDeviceId] ?? []), machineKey])];
  writeDeclined(declined);
};

/** Called when a saved device is deleted, so its answers do not stay in storage. */
export const forgetMachineSwitchDeclined = (fromDeviceId: string) => {
  const declined = readDeclined();
  if (!(fromDeviceId in declined)) return;
  delete declined[fromDeviceId];
  writeDeclined(declined);
};

/**
 * Called when a saved device is deleted: nobody can say any more that an answer about its machine, which an earlier
 * version stored as the unique id alone, was not about another machine that later got the same unique id.
 */
export const forgetMachineSwitchDeclinedAbout = (machineKey: string | null, uniqueId: string | null) => {
  const forgotten = new Set([machineKey, uniqueId?.trim().toLowerCase()].filter((key): key is string => Boolean(key)));
  if (forgotten.size === 0) return;
  const declined = readDeclined();
  let changed = false;
  for (const [fromDeviceId, keys] of Object.entries(declined)) {
    const kept = keys.filter((key) => !forgotten.has(key));
    if (kept.length === keys.length) continue;
    changed = true;
    if (kept.length > 0) declined[fromDeviceId] = kept;
    else delete declined[fromDeviceId];
  }
  if (changed) writeDeclined(declined);
};

export const clearMachineSwitchDeclinedForTests = () => {
  try {
    localStorage.removeItem(DECLINED_STORAGE_KEY);
  } catch (error) {
    addLog("warn", "Could not clear the declined switches", buildErrorLogDetails(error as Error));
  }
};
