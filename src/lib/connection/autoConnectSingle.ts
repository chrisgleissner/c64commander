/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getAppMode, loadStartupMode } from "@/lib/appMode/appModeStore";
import type { ConnectionState } from "@/lib/connection/connectionManager";
import { isCandidateInteractionActive } from "@/lib/deviceDiscovery/candidateInteraction";
import { hasNeverConnectedDevice } from "@/lib/connection/demoOfferMemory";
import { isDemoModeChosenDeliberately } from "@/lib/connection/demoOfferAcceptance";
import {
  isAutomaticDiscoveryTrigger,
  type DeviceDiscoveryCandidate,
  type DeviceDiscoveryPhase,
  type DeviceDiscoveryState,
} from "@/lib/deviceDiscovery/types";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { getSavedDevicesSnapshot } from "@/lib/savedDevices/store";

const DECLINED_SESSION_KEY = "c64u_auto_connect_declined";

/** The connection states in which a search result is still waiting for somebody to act on it. */
const WAITING_STATES: ReadonlySet<ConnectionState> = new Set(["UNKNOWN", "DISCOVERING", "OFFLINE_NO_DEMO"]);

export const candidateKey = (candidate: DeviceDiscoveryCandidate): string =>
  (candidate.uniqueId ?? candidate.address).trim().toLowerCase();

const readDeclined = (): Set<string> => {
  try {
    const raw = sessionStorage.getItem(DECLINED_SESSION_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch (error) {
    addLog("warn", "Could not read the C64s that were declined", buildErrorLogDetails(error as Error));
    return new Set();
  }
};

const writeDeclined = (keys: Set<string>) => {
  try {
    sessionStorage.setItem(DECLINED_SESSION_KEY, JSON.stringify([...keys]));
  } catch (error) {
    addLog("warn", "Could not store the C64s that were declined", buildErrorLogDetails(error as Error));
  }
};

const isDeclined = (candidate: DeviceDiscoveryCandidate) => readDeclined().has(candidateKey(candidate));

/** Whether a found C64 must not be connected to by itself: the user turned it down, or an automatic connection is under way. */
export const isAutomaticConnectionBlocked = (candidate: DeviceDiscoveryCandidate): boolean =>
  isDeclined(candidate) || snapshot.phase !== "idle";

const onlyCandidateWithoutPassword = (
  candidates: readonly DeviceDiscoveryCandidate[],
): DeviceDiscoveryCandidate | null => {
  if (candidates.length !== 1 || isCandidateInteractionActive()) return null;
  const [only] = candidates;
  if (only.requiresPassword || isDeclined(only)) return null;
  if (!hasNeverConnectedDevice()) return null;
  if (isDemoModeChosenDeliberately() || loadStartupMode() === "demo" || getAppMode() === "sid-player") return null;
  return only;
};

/**
 * The one C64 the app connects to without asking: a search that has ended and found exactly one C64 that needs no
 * password, for somebody who has never connected and did not choose Demo Mode or SID Player. A C64 the user
 * declined in this session is not taken again. While the search runs a second C64 may still answer, so nothing is
 * taken yet. Nothing is taken while a person is working in the picker or the connection step.
 */
export const soleCandidateToAutoConnect = (
  candidates: readonly DeviceDiscoveryCandidate[],
  phase: DeviceDiscoveryPhase,
): DeviceDiscoveryCandidate | null => (phase === "complete" ? onlyCandidateWithoutPassword(candidates) : null);

export const AUTO_CONNECT_RESULT_MAX_AGE_MS = 60_000;

/**
 * Whether a search result may be connected to without asking: the app started the search itself, and an ended
 * search ended recently. A result from the Settings search, or one left over from before Demo Mode, is not.
 */
export const isAutomaticResultFresh = (
  discovery: Pick<DeviceDiscoveryState, "trigger" | "phase" | "completedAt">,
  nowMs = Date.now(),
): boolean => {
  if (!isAutomaticDiscoveryTrigger(discovery.trigger)) return false;
  if (discovery.phase !== "complete") return true;
  const completedAtMs = Date.parse(discovery.completedAt ?? "");
  return Number.isFinite(completedAtMs) && nowMs - completedAtMs <= AUTO_CONNECT_RESULT_MAX_AGE_MS;
};

/** How long a finished automatic result stays fresh from `nowMs`; null when it does not expire (running, not automatic). */
export const msUntilAutomaticResultGoesStale = (
  discovery: Pick<DeviceDiscoveryState, "trigger" | "phase" | "completedAt">,
  nowMs = Date.now(),
): number | null => {
  if (!isAutomaticDiscoveryTrigger(discovery.trigger) || discovery.phase !== "complete") return null;
  const completedAtMs = Date.parse(discovery.completedAt ?? "");
  if (!Number.isFinite(completedAtMs)) return null;
  return Math.max(0, completedAtMs + AUTO_CONNECT_RESULT_MAX_AGE_MS - nowMs);
};

/**
 * Whether a found C64 is about to be connected, or will be once the search ends if no other C64 answers, so the
 * screens that would ask about it keep quiet. A search that failed connects nothing, so it holds nothing back.
 */
export const isAutoConnectPending = (
  candidates: readonly DeviceDiscoveryCandidate[],
  state: ConnectionState,
  phase: DeviceDiscoveryPhase,
): boolean =>
  (phase === "scanning" || phase === "complete") &&
  WAITING_STATES.has(state) &&
  onlyCandidateWithoutPassword(candidates) !== null;

export type AutoConnectPhase = "idle" | "connecting" | "confirming";

export type AutoConnectSnapshot = Readonly<{
  phase: AutoConnectPhase;
  candidate: DeviceDiscoveryCandidate | null;
  /** The saved device that was selected when the connection began, which "not this one" switches back to. */
  previousDeviceId: string | null;
  /** The saved entry the connection switched to. */
  connectedDeviceId: string | null;
  /** Whether the connection added that entry, so taking it back may remove it again. */
  connectedDeviceCreated: boolean;
}>;

const IDLE: AutoConnectSnapshot = {
  phase: "idle",
  candidate: null,
  previousDeviceId: null,
  connectedDeviceId: null,
  connectedDeviceCreated: false,
};
let snapshot: AutoConnectSnapshot = IDLE;
const listeners = new Set<() => void>();

const publish = (next: AutoConnectSnapshot) => {
  snapshot = next;
  listeners.forEach((listener) => listener());
};

export const getAutoConnect = () => snapshot;

export const subscribeAutoConnect = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Marks the connection to the found C64 as started and remembers which saved device was selected. */
export const beginAutoConnect = (candidate: DeviceDiscoveryCandidate): boolean => {
  if (snapshot.phase !== "idle") return false;
  addLog("info", "Connecting to the only C64 that was found", { address: candidate.address });
  publish({
    phase: "connecting",
    candidate,
    previousDeviceId: getSavedDevicesSnapshot().selectedDeviceId,
    connectedDeviceId: null,
    connectedDeviceCreated: false,
  });
  return true;
};

/** The saved entry the connection is about to switch to, so "not this one" leaves a device chosen since alone. */
export const recordAutoConnectedDevice = ({ deviceId, created }: { deviceId: string; created: boolean }) => {
  if (snapshot.phase === "connecting") {
    publish({ ...snapshot, connectedDeviceId: deviceId, connectedDeviceCreated: created });
  }
};

/** The connection worked: the user is shown which C64 it is and can keep it or take it back. */
export const markAutoConnected = () => {
  if (snapshot.phase === "connecting") publish({ ...snapshot, phase: "confirming" });
};

/** The user kept the C64. */
export const keepAutoConnected = () => {
  if (snapshot.phase === "idle") return;
  addLog("info", "The C64 that was found was kept", { address: snapshot.candidate?.address });
  publish(IDLE);
};

export type AutoConnectTakeBack = {
  /** The saved device to switch back to like any other switch, or null when nothing is to be switched. */
  switchBackTo: string | null;
  /** The entry the connection added, to be removed once it is no longer the selected one, or null. */
  removeDeviceId: string | null;
};

/**
 * The connection did not work, or the user said it is not their C64. The C64 is not connected to by itself again in
 * this session. `switchBackTo` is the device selected before, and only while the entry of this C64 is still the
 * selected one. `removeDeviceId` is that entry when the connection added it.
 */
export const takeBackAutoConnected = (): AutoConnectTakeBack => {
  const { candidate, previousDeviceId, connectedDeviceId, connectedDeviceCreated } = snapshot;
  if (!candidate) return { switchBackTo: null, removeDeviceId: null };
  const declined = readDeclined();
  declined.add(candidateKey(candidate));
  writeDeclined(declined);
  addLog("info", "The C64 that was found was taken back", { address: candidate.address });
  publish(IDLE);
  const stillSelected = connectedDeviceId !== null && getSavedDevicesSnapshot().selectedDeviceId === connectedDeviceId;
  return {
    switchBackTo: stillSelected && previousDeviceId !== connectedDeviceId ? previousDeviceId : null,
    removeDeviceId: connectedDeviceCreated ? connectedDeviceId : null,
  };
};

/** The screen that started the connection was left before it finished; the C64 stays available to connect to later. */
export const abandonAutoConnect = () => {
  if (snapshot.phase === "connecting") publish(IDLE);
};

export const resetAutoConnectForTests = () => {
  snapshot = IDLE;
  listeners.clear();
  try {
    sessionStorage.removeItem(DECLINED_SESSION_KEY);
  } catch (error) {
    addLog("warn", "Could not clear the declined C64s", buildErrorLogDetails(error as Error));
  }
};
