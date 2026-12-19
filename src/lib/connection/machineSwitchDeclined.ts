/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { machineOfferKey, savedEntryMachineIdentity } from "@/lib/savedDevices/machineIdentity";
import type { SavedDevicesSnapshot } from "@/lib/savedDevices/store";

const DECLINED_STORAGE_KEY = "c64u_machine_switch_declined_by_device";

/** An answer about `machineKey`, given from a saved device that was `fromMachineKey` at the time. */
type Answer = { from: string; machine: string };
type DeclinedByDevice = Record<string, Answer[]>;

const isAnswer = (value: unknown): value is Answer =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Answer).from === "string" &&
  typeof (value as Answer).machine === "string";

const readDeclined = (): DeclinedByDevice => {
  try {
    const raw = localStorage.getItem(DECLINED_STORAGE_KEY);
    const stored = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    return Object.fromEntries(
      Object.entries(stored).map(([deviceId, answers]) => [
        deviceId,
        Array.isArray(answers) ? answers.filter(isAnswer) : [],
      ]),
    );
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

const dismissedThisSession = new Map<string, Answer[]>();

const hasAnswer = (answers: readonly Answer[] | undefined, from: string, machine: string) =>
  (answers ?? []).some((answer) => answer.from === from && answer.machine === machine);

const withAnswer = (answers: readonly Answer[] | undefined, from: string, machine: string): Answer[] =>
  hasAnswer(answers, from, machine) ? [...(answers ?? [])] : [...(answers ?? []), { from, machine }];

/**
 * An answer applies only while the saved device is still the machine it was when the answer was given
 * (`fromMachineKey`). A device edited to another machine, or one whose machine is not known yet, is asked again.
 */
export const isMachineSwitchDeclined = (fromDeviceId: string, fromMachineKey: string, machineKey: string) =>
  hasAnswer(readDeclined()[fromDeviceId], fromMachineKey, machineKey);

export const rememberMachineSwitchDeclined = (fromDeviceId: string, fromMachineKey: string, machineKey: string) => {
  const declined = readDeclined();
  declined[fromDeviceId] = withAnswer(declined[fromDeviceId], fromMachineKey, machineKey);
  writeDeclined(declined);
};

/** A question closed without an answer is not asked again until the app restarts. */
export const dismissMachineSwitchForSession = (fromDeviceId: string, fromMachineKey: string, machineKey: string) => {
  dismissedThisSession.set(
    fromDeviceId,
    withAnswer(dismissedThisSession.get(fromDeviceId), fromMachineKey, machineKey),
  );
};

export const isMachineSwitchDismissed = (fromDeviceId: string, fromMachineKey: string, machineKey: string) =>
  hasAnswer(dismissedThisSession.get(fromDeviceId), fromMachineKey, machineKey);

/** The saved device was deleted: nothing it answered applies any more. */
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
  dismissedThisSession.forEach((answers, deviceId) =>
    dismissedThisSession.set(
      deviceId,
      answers.filter((answer) => answer.machine !== machineKey),
    ),
  );
  const declined = readDeclined();
  let changed = false;
  for (const [fromDeviceId, answers] of Object.entries(declined)) {
    const kept = answers.filter((answer) => answer.machine !== machineKey);
    if (kept.length === answers.length) continue;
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

/** Answers about a machine end with its last saved entry. */
export const forgetDeclinesAboutRemovedMachine = (snapshot: SavedDevicesSnapshot, deviceId: string) => {
  const machineKey = machineOfferKey(savedEntryMachineIdentity(snapshot, deviceId));
  const stillSaved = snapshot.devices.some(
    (device) =>
      device.id !== deviceId && machineOfferKey(savedEntryMachineIdentity(snapshot, device.id)) === machineKey,
  );
  if (machineKey && !stillSaved) forgetMachineSwitchDeclinedAbout(machineKey);
};
