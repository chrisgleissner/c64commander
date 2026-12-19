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
  dismissMachineSwitchForSession,
  isMachineSwitchDeclined,
  isMachineSwitchDismissed,
  rememberMachineSwitchDeclined,
} from "@/lib/connection/machineSwitchDeclined";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";
import { getSavedDevicesSnapshot, type SavedDevicesSnapshot } from "@/lib/savedDevices/store";
import {
  isSameMachine,
  machineOfferKey,
  savedEntryMachineIdentity,
  type MachineIdentity,
} from "@/lib/savedDevices/machineIdentity";

/** `machineKey` names the machine the offer is about by its unique id and hostname together. */
export type MachineSwitchOffer = Readonly<{ deviceId: string; fromDeviceId: string; machineKey: string }>;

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

const currentMachineKeyOf = (deviceId: string) =>
  machineOfferKey(savedEntryMachineIdentity(getSavedDevicesSnapshot(), deviceId));

/** The user said no: this machine is not offered again for that saved device, also after a restart. */
export const declineMachineSwitchOffer = () => {
  if (!offer) return;
  rememberMachineSwitchDeclined(offer.fromDeviceId, currentMachineKeyOf(offer.fromDeviceId), offer.machineKey);
  addLog("info", "Switching to another C64 was declined", { deviceId: offer.deviceId });
  publish(null);
};

/** The user closed the question without answering: it is not asked again until the app restarts. */
export const dismissMachineSwitchOffer = () => {
  if (!offer) return;
  dismissMachineSwitchForSession(offer.fromDeviceId, currentMachineKeyOf(offer.fromDeviceId), offer.machineKey);
  addLog("info", "The question about switching to another C64 was closed without an answer", {
    deviceId: offer.deviceId,
  });
  publish(null);
};

/**
 * Asks the user whether to switch; asking again for the device already offered changes nothing. Returns whether
 * the question is on screen for that device afterwards.
 */
export const offerMachineSwitch = (next: MachineSwitchOffer): boolean => {
  if (offer?.deviceId === next.deviceId) return true;
  if (isMachineSwitchDismissed(next.fromDeviceId, currentMachineKeyOf(next.fromDeviceId), next.machineKey))
    return false;
  addLog("info", "Another C64 answered; asking before switching to it", { deviceId: next.deviceId });
  publish(next);
  return true;
};

const isTurnedDown = (fromDeviceId: string, fromMachineKey: string, identity: MachineIdentity) => {
  const machineKey = machineOfferKey(identity);
  return (
    isMachineSwitchDismissed(fromDeviceId, fromMachineKey, machineKey) ||
    isMachineSwitchDeclined(fromDeviceId, fromMachineKey, machineKey)
  );
};

/** The candidate is the saved device: the same machine, or its address and port when no identity says otherwise. */
const candidateIsSavedDevice = (
  snapshot: SavedDevicesSnapshot,
  deviceId: string | null | undefined,
  candidate: DeviceDiscoveryCandidate,
) => {
  const device = snapshot.devices.find((entry) => entry.id === deviceId);
  if (!device) return false;
  const saved = savedEntryMachineIdentity(snapshot, device.id);
  const found = { uniqueId: candidate.uniqueId, hostname: candidate.hostname };
  if (isSameMachine(saved, found)) return true;
  const sameEndpoint = candidate.address === device.host && (candidate.httpPort ?? device.httpPort) === device.httpPort;
  return sameEndpoint && compareMachines(saved, found) !== "different";
};

/** Whether the search found the selected C64, at its saved address or as the same machine. */
export const isSelectedDeviceAmong = (candidates: readonly DeviceDiscoveryCandidate[]) => {
  const snapshot = getSavedDevicesSnapshot();
  return candidates.some((candidate) => candidateIsSavedDevice(snapshot, snapshot.selectedDeviceId, candidate));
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
  const asked = offerMachineSwitch(pendingOffer);
  pendingOffer = null;
  return asked;
};

export const hasPendingMachineSwitchOffer = () => pendingOffer !== null;

/** "others-found": the offer was dropped because the search found C64s the user was not asked about. */
export type PendingOfferOutcome = "none" | "asked" | "others-found";

/**
 * Like publishPendingMachineSwitchOffer, for a search that found machines but did not connect to the selected one.
 * A phone's scan includes every saved address, so the held-back machine and the selected machine can both be among
 * the candidates; neither is news to the user. A candidate that is neither is a C64 the user has not been asked
 * about: the offer is dropped, so the caller can show the search results and the user can choose among all of them.
 */
export const publishPendingMachineSwitchOfferUnlessOthersFound = (
  candidates: readonly DeviceDiscoveryCandidate[],
): PendingOfferOutcome => {
  if (!pendingOffer) return "none";
  const snapshot = getSavedDevicesSnapshot();
  const heldBackDeviceId = pendingOffer.deviceId;
  const isKnown = (candidate: DeviceDiscoveryCandidate) =>
    candidateIsSavedDevice(snapshot, heldBackDeviceId, candidate) ||
    candidateIsSavedDevice(snapshot, snapshot.selectedDeviceId, candidate);
  if (candidates.every(isKnown)) return publishPendingMachineSwitchOffer() ? "asked" : "none";
  pendingOffer = null;
  return "others-found";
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
    ({ entry }) => selectedId && !isTurnedDown(selectedId, machineOfferKey(selectedIdentity), entry.identity),
  );
  if (!candidate || !selectedId) {
    clearMachineSwitchOffer();
    return null;
  }
  const machineKey = machineOfferKey(candidate.entry.identity);
  pendingOffer = { deviceId: candidate.entry.device.id, fromDeviceId: selectedId, machineKey };
  return null;
};

export const resetMachineSwitchOfferForTests = () => {
  offer = null;
  pendingOffer = null;
  listeners.clear();
  clearMachineSwitchDeclinedForTests();
};
