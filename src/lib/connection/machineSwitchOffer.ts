/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog } from "@/lib/logging";
import {
  clearMachineSwitchDeclinedForTests,
  isMachineSwitchDeclined,
  rememberMachineSwitchDeclined,
} from "@/lib/connection/machineSwitchDeclined";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";
import { getSavedDevicesSnapshot } from "@/lib/savedDevices/store";
import { isSameMachine, savedEntryMachineIdentity, type MachineIdentity } from "@/lib/savedDevices/machineIdentity";

export type MachineSwitchOffer = Readonly<{ deviceId: string; fromDeviceId: string; uniqueId: string }>;

export type MachineComparison = "same" | "different" | "unverified" | "unknown";

const normalizeId = (uniqueId: string | null | undefined) => uniqueId?.trim().toLowerCase() || null;

const normalizeName = (hostname: string | null | undefined) => hostname?.trim().toLowerCase() || null;

/** Both hostnames are known and differ. */
const namesConflict = (selected: MachineIdentity, answered: MachineIdentity) => {
  const selectedName = normalizeName(selected.hostname);
  const answeredName = normalizeName(answered.hostname);
  return Boolean(selectedName && answeredName && selectedName !== answeredName);
};

/**
 * "different" when both unique ids are known and unequal, or equal while both hostnames are known and unequal: the
 * user can set a unique id, so two machines may share one. "unverified" when the selected entry has no unique id yet
 * but the machine that answered has one: the entry may be any machine, so the user is asked. A missing id or a
 * missing hostname cannot tell the machines apart, so the app keeps its earlier behavior and switches.
 */
export const compareMachines = (selected: MachineIdentity, answered: MachineIdentity): MachineComparison => {
  if (isSameMachine(selected, answered)) return "same";
  const selectedId = normalizeId(selected.uniqueId);
  const answeredId = normalizeId(answered.uniqueId);
  if (selectedId && answeredId && selectedId !== answeredId) return "different";
  if (selectedId && selectedId === answeredId && namesConflict(selected, answered)) return "different";
  return !selectedId && answeredId ? "unverified" : "unknown";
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

/** The user said no: this machine is not offered again for that saved device, also after a restart. */
export const declineMachineSwitchOffer = () => {
  if (!offer) return;
  rememberMachineSwitchDeclined(offer.fromDeviceId, offer.uniqueId);
  addLog("info", "Switching to another C64 was declined", { deviceId: offer.deviceId });
  publish(null);
};

const dismissedThisSession = new Set<string>();
const dismissalKey = ({ fromDeviceId, uniqueId }: MachineSwitchOffer) => `${fromDeviceId}:${uniqueId}`;

/** The user closed the question without answering: it is not asked again until the app restarts. */
export const dismissMachineSwitchOffer = () => {
  if (!offer) return;
  dismissedThisSession.add(dismissalKey(offer));
  addLog("info", "The question about switching to another C64 was closed without an answer", {
    deviceId: offer.deviceId,
  });
  publish(null);
};

/** Asks the user whether to switch; asking again for the device already offered changes nothing. */
export const offerMachineSwitch = (next: MachineSwitchOffer) => {
  if (offer?.deviceId === next.deviceId || dismissedThisSession.has(dismissalKey(next))) return;
  addLog("info", "Another C64 answered; asking before switching to it", { deviceId: next.deviceId });
  publish(next);
};

type AnsweredDevice = { device: { id: string }; identity: MachineIdentity };

let pendingOffer: MachineSwitchOffer | null = null;

/** Forgets the offer a sweep held back, so one from an earlier sweep cannot be asked for later. */
export const dropPendingMachineSwitchOffer = () => {
  pendingOffer = null;
};

/**
 * Asks the user about the machine the last sweep held back. Called only once the search for the selected
 * machine came back empty; a search that finds it follows it instead and never asks.
 */
export const publishPendingMachineSwitchOffer = (): boolean => {
  if (!pendingOffer) return false;
  offerMachineSwitch(pendingOffer);
  pendingOffer = null;
  return true;
};

export const hasPendingMachineSwitchOffer = () => pendingOffer !== null;

/**
 * Like publishPendingMachineSwitchOffer, for a search that found machines. A phone's scan includes every saved
 * address, so the held-back machine is itself a candidate; only the selected machine among the candidates
 * makes the question moot.
 */
export const publishPendingMachineSwitchOfferUnlessSelectedFound = (
  candidates: readonly DeviceDiscoveryCandidate[],
): boolean => {
  const snapshot = getSavedDevicesSnapshot();
  const selected = snapshot.devices.find((device) => device.id === snapshot.selectedDeviceId);
  const identity = selected ? savedEntryMachineIdentity(snapshot, selected.id) : {};
  const selectedFound = candidates.some(
    (candidate) =>
      candidate.address === selected?.host ||
      (Boolean(identity.uniqueId) &&
        isSameMachine(identity, { uniqueId: candidate.uniqueId, hostname: candidate.hostname })),
  );
  return !selectedFound && publishPendingMachineSwitchOffer();
};

/**
 * Chooses which saved device to fall back to when the selected one does not answer. The same machine at
 * another address and a machine of unknown identity are taken as before. A machine known to be different, or
 * one that answers for an entry that has no unique id yet, is held back as a pending offer, not taken and not
 * offered yet, and not again once declined for that entry, so the app never moves the user to another C64 unasked.
 */
export const pickFallbackDevice = <T extends AnsweredDevice>(
  selectedId: string | null,
  answered: readonly T[],
): T | null => {
  pendingOffer = null;
  const snapshot = getSavedDevicesSnapshot();
  const selectedIdentity = selectedId ? savedEntryMachineIdentity(snapshot, selectedId) : {};
  const comparisons = answered.map((entry) => ({
    entry,
    kind: selectedId ? compareMachines(selectedIdentity, entry.identity) : "unknown",
  }));
  const taken = comparisons.find(({ kind }) => kind === "same") ?? comparisons.find(({ kind }) => kind === "unknown");
  if (taken) return taken.entry;
  const candidate = comparisons.find(
    ({ entry }) => selectedId && !isMachineSwitchDeclined(selectedId, normalizeId(entry.identity.uniqueId) ?? ""),
  );
  if (!candidate || !selectedId) {
    clearMachineSwitchOffer();
    return null;
  }
  const uniqueId = normalizeId(candidate.entry.identity.uniqueId) ?? "";
  pendingOffer = { deviceId: candidate.entry.device.id, fromDeviceId: selectedId, uniqueId };
  return null;
};

export const resetMachineSwitchOfferForTests = () => {
  offer = null;
  pendingOffer = null;
  dismissedThisSession.clear();
  listeners.clear();
  clearMachineSwitchDeclinedForTests();
};
