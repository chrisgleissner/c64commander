/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { getSavedDevicesSnapshot } from "@/lib/savedDevices/store";
import { isSameMachine, savedEntryMachineIdentity, type MachineIdentity } from "@/lib/savedDevices/machineIdentity";

export type MachineSwitchOffer = Readonly<{ deviceId: string; fromDeviceId: string; uniqueId: string }>;

export type MachineComparison = "same" | "different" | "unknown";

const DECLINED_SESSION_KEY = "c64u_machine_switch_declined";

const normalizeId = (uniqueId: string | null | undefined) => uniqueId?.trim().toLowerCase() || null;

/**
 * "different" only when both unique ids are known and unequal. A missing id on either side, or equal ids with
 * differing hostnames, cannot tell the machines apart, so the app keeps its earlier behavior and switches.
 */
export const compareMachines = (selected: MachineIdentity, answered: MachineIdentity): MachineComparison => {
  if (isSameMachine(selected, answered)) return "same";
  const selectedId = normalizeId(selected.uniqueId);
  const answeredId = normalizeId(answered.uniqueId);
  return selectedId && answeredId && selectedId !== answeredId ? "different" : "unknown";
};

const readDeclined = (): Set<string> => {
  try {
    const raw = sessionStorage.getItem(DECLINED_SESSION_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch (error) {
    addLog("warn", "Could not read the C64s whose switch was declined", buildErrorLogDetails(error as Error));
    return new Set();
  }
};

const writeDeclined = (ids: Set<string>) => {
  try {
    sessionStorage.setItem(DECLINED_SESSION_KEY, JSON.stringify([...ids]));
  } catch (error) {
    addLog("warn", "Could not store the C64s whose switch was declined", buildErrorLogDetails(error as Error));
  }
};

let offer: MachineSwitchOffer | null = null;
const listeners = new Set<() => void>();

const publish = (next: MachineSwitchOffer | null) => {
  offer = next;
  listeners.forEach((listener) => listener());
};

export const getMachineSwitchOffer = () => offer;

export const subscribeMachineSwitchOffer = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const clearMachineSwitchOffer = () => {
  if (offer) publish(null);
};

/** The user said no: this machine is not offered again for the rest of the session. */
export const declineMachineSwitchOffer = () => {
  if (!offer) return;
  const declined = readDeclined();
  declined.add(offer.uniqueId);
  writeDeclined(declined);
  addLog("info", "Switching to another C64 was declined", { deviceId: offer.deviceId });
  publish(null);
};

/** Asks the user whether to switch; asking again for the device already offered changes nothing. */
export const offerMachineSwitch = (next: MachineSwitchOffer) => {
  if (offer?.deviceId === next.deviceId) return;
  addLog("info", "Another C64 answered; asking before switching to it", { deviceId: next.deviceId });
  publish(next);
};

type AnsweredDevice = { device: { id: string }; identity: MachineIdentity };

/**
 * Chooses which saved device to fall back to when the selected one does not answer. The same machine at
 * another address and a machine of unknown identity are taken as before. A machine known to be different is
 * only offered, and not again once declined, so the app never moves the user to another C64 unasked.
 */
export const pickFallbackDevice = <T extends AnsweredDevice>(
  selectedId: string | null,
  answered: readonly T[],
): { reachable: T | null; offered: boolean } => {
  const snapshot = getSavedDevicesSnapshot();
  const selectedIdentity = selectedId ? savedEntryMachineIdentity(snapshot, selectedId) : {};
  const comparisons = answered.map((entry) => ({ entry, kind: compareMachines(selectedIdentity, entry.identity) }));
  const taken = comparisons.find(({ kind }) => kind === "same") ?? comparisons.find(({ kind }) => kind === "unknown");
  if (taken) return { reachable: taken.entry, offered: false };
  const declined = readDeclined();
  const candidate = comparisons.find(({ entry }) => !declined.has(normalizeId(entry.identity.uniqueId) ?? ""));
  if (!candidate || !selectedId) return { reachable: null, offered: false };
  const uniqueId = normalizeId(candidate.entry.identity.uniqueId) ?? "";
  offerMachineSwitch({ deviceId: candidate.entry.device.id, fromDeviceId: selectedId, uniqueId });
  return { reachable: null, offered: true };
};

export const resetMachineSwitchOfferForTests = () => {
  offer = null;
  listeners.clear();
  try {
    sessionStorage.removeItem(DECLINED_SESSION_KEY);
  } catch (error) {
    addLog("warn", "Could not clear the declined switches", buildErrorLogDetails(error as Error));
  }
};
