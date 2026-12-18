/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getAppMode, loadStartupMode } from "@/lib/appMode/appModeStore";
import type { ConnectionState } from "@/lib/connection/connectionManager";
import { hasNeverConnectedDevice } from "@/lib/connection/demoOfferMemory";
import { isDemoModeChosenDeliberately } from "@/lib/connection/demoOfferAcceptance";
import {
  isAutomaticDiscoveryTrigger,
  type DeviceDiscoveryCandidate,
  type DeviceDiscoveryPhase,
  type DeviceDiscoveryState,
} from "@/lib/deviceDiscovery/types";
import { restoreSavedDeviceEntry } from "@/lib/savedDevices/restoreSavedDeviceEntry";
import {
  readSavedDeviceRuntime,
  restoreSavedDeviceRuntime,
  type SavedDeviceRuntime,
} from "@/lib/savedDevices/runtimeVerification";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import {
  getSavedDevicesSnapshot,
  removeSavedDevice,
  selectSavedDevice,
  updateSavedDevice,
  type DeviceSwitchSummary,
  type SavedDevice,
} from "@/lib/savedDevices/store";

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
  if (candidates.length !== 1) return null;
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
 * taken yet.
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

export type SavedDevicesBefore = Readonly<{
  selectedDeviceId: string;
  devices: readonly SavedDevice[];
  summaries: Readonly<Record<string, DeviceSwitchSummary>>;
}>;

export const captureSavedDevices = (): SavedDevicesBefore => {
  const { selectedDeviceId, devices, summaries } = getSavedDevicesSnapshot();
  return {
    selectedDeviceId,
    devices: devices.map((device) => ({ ...device })),
    summaries: Object.fromEntries(Object.entries(summaries).map(([id, summary]) => [id, { ...summary }])),
  };
};

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The entry the connection wrote to, with the address it wrote and the verification data the entry had then. */
export type AutoConnectAttempt = Readonly<{
  deviceId: string;
  written: Readonly<{ host: string; httpPort: number }>;
  runtimeBefore: SavedDeviceRuntime;
}>;

const NO_RUNTIME: SavedDeviceRuntime = { status: null, verified: null, actualDeviceId: null };

/**
 * Undoes what the connection to the found C64 wrote: the entry it added is removed, or the entry it changed gets its
 * earlier values, with the verification data it had. An entry whose address was changed since by someone else is
 * theirs and stays as it is. The earlier device is selected again only while the attempt's entry is still the
 * selected one, so entries other actions added or a device the user selected since stay as they are.
 * Returns whether the earlier device was selected again.
 */
export const restoreSavedDevices = (before: SavedDevicesBefore, attempt: AutoConnectAttempt | null): boolean => {
  if (!attempt) return false;
  const attemptedDeviceId = attempt.deviceId;
  const { devices: current, summaries, selectedDeviceId } = getSavedDevicesSnapshot();
  const attemptWasSelected = selectedDeviceId === attemptedDeviceId;
  const earlier = before.devices.find((device) => device.id === attemptedDeviceId);
  const now = current.find((device) => device.id === attemptedDeviceId);
  if (now && (now.host !== attempt.written.host || now.httpPort !== attempt.written.httpPort)) return false;
  if (now && earlier) {
    const earlierSummary = before.summaries[earlier.id];
    if (!sameValue(now, earlier) || !sameValue(summaries[earlier.id], earlierSummary)) {
      restoreSavedDeviceEntry(earlier, earlierSummary);
    }
  } else if (now) {
    removeSavedDevice(attemptedDeviceId);
  }
  if (now) restoreSavedDeviceRuntime(attemptedDeviceId, earlier ? attempt.runtimeBefore : NO_RUNTIME);
  if (!attemptWasSelected) return false;
  const earlierSelected = getSavedDevicesSnapshot().devices.find((device) => device.id === before.selectedDeviceId);
  if (!earlierSelected) return false;
  selectSavedDevice(earlierSelected.id);
  const lastUsedAt = before.devices.find((device) => device.id === earlierSelected.id)?.lastUsedAt ?? null;
  updateSavedDevice(earlierSelected.id, { lastUsedAt });
  return true;
};

export type AutoConnectPhase = "idle" | "connecting" | "confirming";

export type AutoConnectSnapshot = Readonly<{
  phase: AutoConnectPhase;
  candidate: DeviceDiscoveryCandidate | null;
  before: SavedDevicesBefore | null;
  attempt: AutoConnectAttempt | null;
}>;

const IDLE: AutoConnectSnapshot = { phase: "idle", candidate: null, before: null, attempt: null };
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

/** Marks the connection to the found C64 as started and remembers the saved devices as they are now. */
export const beginAutoConnect = (candidate: DeviceDiscoveryCandidate): boolean => {
  if (snapshot.phase !== "idle") return false;
  addLog("info", "Connecting to the only C64 that was found", { address: candidate.address });
  publish({ phase: "connecting", candidate, before: captureSavedDevices(), attempt: null });
  return true;
};

/** The saved entry the connection is about to use, so taking the C64 back undoes only what was written to it. */
export const recordAutoConnectAttempt = (deviceId: string) => {
  const entry = getSavedDevicesSnapshot().devices.find((device) => device.id === deviceId);
  if (snapshot.phase !== "connecting" || !entry) return;
  const written = { host: entry.host, httpPort: entry.httpPort };
  publish({ ...snapshot, attempt: { deviceId, written, runtimeBefore: readSavedDeviceRuntime(deviceId) } });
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

/**
 * The connection did not work, or the user said it is not their C64. The saved devices go back to how they were and
 * the C64 is not connected to by itself again in this session. Returns whether the earlier device is selected again,
 * which is when the caller returns the connection to offline. Otherwise another connection owns it.
 */
export const takeBackAutoConnected = (): boolean => {
  const { candidate, before, attempt } = snapshot;
  if (!candidate || !before) return false;
  const declined = readDeclined();
  declined.add(candidateKey(candidate));
  writeDeclined(declined);
  const restored = restoreSavedDevices(before, attempt);
  addLog("info", "The C64 that was found was taken back", { address: candidate.address });
  publish(IDLE);
  return restored;
};

/**
 * The screen that started the connection was left before it finished. The saved devices go back to how they were,
 * and the C64 stays available to connect to later. Returns whether the earlier device is selected again.
 */
export const abandonAutoConnect = (): boolean => {
  const { phase, before, attempt } = snapshot;
  if (phase !== "connecting" || !before) return false;
  const restored = restoreSavedDevices(before, attempt);
  publish(IDLE);
  return restored;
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
