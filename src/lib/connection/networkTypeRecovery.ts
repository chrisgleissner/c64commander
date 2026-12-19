/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { discoverConnection, getConnectionSnapshot } from "@/lib/connection/connectionManager";
import { networkSwitchScanWaitMs, noteNetworkSwitchScanRan } from "@/lib/connection/networkSwitchScanLimit";
import { revalidateConnectionOnResume } from "@/lib/connection/networkTransitions";
import {
  isNetworkKnownOffline,
  subscribeNetworkTransport,
  type NetworkTransportChange,
} from "@/lib/connection/networkStatusWatch";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import type { NativeNetworkTransport } from "@/lib/native/deviceDiscovery";

/** Reports from the platform arrive in bursts while a network switches; one quiet period makes one check. */
export const NETWORK_TYPE_QUIET_MS = 1500;

const KNOWN_TRANSPORTS: ReadonlySet<NativeNetworkTransport> = new Set(["wifi", "ethernet", "cellular", "vpn"]);
const HOME_TRANSPORTS: ReadonlySet<NativeNetworkTransport> = new Set(["wifi", "ethernet"]);

export type NetworkTypeSettled = { to: NativeNetworkTransport; atHomeNetwork: boolean };

type SettledListener = (settled: NetworkTypeSettled) => void;

const settledListeners = new Set<SettledListener>();

/** Called once per settled switch between two known network types, before the connection is checked. */
export const subscribeNetworkTypeSettled = (listener: SettledListener) => {
  settledListeners.add(listener);
  return () => {
    settledListeners.delete(listener);
  };
};

/** Only a move between two known types while the phone stays online counts; an unknown type says nothing. */
export const isNetworkTypeSwitch = (change: NetworkTransportChange) =>
  change.wasOnline &&
  change.isOnline &&
  KNOWN_TRANSPORTS.has(change.from) &&
  KNOWN_TRANSPORTS.has(change.to) &&
  change.from !== change.to;

const isBusyConnecting = (state: string) => state === "UNKNOWN" || state === "DISCOVERING";

/** "deferred": not now. `notBeforeMs` is 0 until something reopens the gate, else the end of the search gap. */
type CheckOutcome = { kind: "done" } | { kind: "deferred"; notBeforeMs: number };

const DONE: CheckOutcome = { kind: "done" };
const DEFERRED_UNTIL_REOPENED: CheckOutcome = { kind: "deferred", notBeforeMs: 0 };

/** A search started when the connection changed state during the call; it is still running when the call returns. */
const searchStarted = (transitionBefore: number | undefined) =>
  getConnectionSnapshot().lastTransitionAtMs !== transitionBefore;

const checkConnection = async (
  settled: NetworkTypeSettled,
  mayRun: () => boolean,
  isSuperseded: () => boolean,
): Promise<CheckOutcome> => {
  if (isNetworkKnownOffline()) return DONE;
  if (!mayRun() || isBusyConnecting(getConnectionSnapshot().state)) return DEFERRED_UNTIL_REOPENED;
  if (getConnectionSnapshot().state === "REAL_CONNECTED") {
    await revalidateConnectionOnResume();
    if (getConnectionSnapshot().state === "REAL_CONNECTED" || isSuperseded() || isNetworkKnownOffline()) return DONE;
    if (!mayRun() || isBusyConnecting(getConnectionSnapshot().state)) return DEFERRED_UNTIL_REOPENED;
  }
  const { state } = getConnectionSnapshot();
  if (!settled.atHomeNetwork) return DONE;
  if (state === "DEMO_ACTIVE") {
    await discoverConnection("background");
    return DONE;
  }
  if (state !== "OFFLINE_NO_DEMO") return DONE;
  const waitMs = networkSwitchScanWaitMs();
  if (waitMs > 0) return { kind: "deferred", notBeforeMs: Date.now() + waitMs };
  const transitionBefore = getConnectionSnapshot().lastTransitionAtMs;
  await discoverConnection("resume");
  if (searchStarted(transitionBefore)) noteNetworkSwitchScanRan();
  return DONE;
};

/** A switch that could not be handled when it arrived is still worth handling shortly after, not much later. */
export const DEFERRED_SWITCH_MAX_AGE_MS = 120_000;

export type NetworkTypeRecoveryOptions = {
  /** The caller's gate for automatic work: the app must be visible, background searches allowed and no picker open. */
  mayRun: () => boolean;
  /** Calls the given function whenever the gate may have opened; returns the unsubscribe function. */
  subscribeRetry?: (retry: () => void) => () => void;
};

type PendingSwitch = { settled: NetworkTypeSettled; replay: boolean; recordedAtMs: number };

/**
 * Every report of a changed network type, including one that is no switch (the network went away or came back),
 * invalidates the check that is pending or running, so work for a network the phone has left is never carried out.
 *
 * A change of network type while the phone stays online (mobile data to Wi-Fi, Wi-Fi to mobile data) is
 * treated like regaining a network: the connection is checked once and, on a home network, searched for.
 * Reports are debounced, and a switch that arrives during a check is handled once after it, so checks
 * never overlap. A switch that arrives while the connection is being set up, the app is hidden or a picker
 * is open is remembered and handled when that ends, unless it is older than DEFERRED_SWITCH_MAX_AGE_MS.
 */
export const installNetworkTypeRecovery = (options: NetworkTypeRecoveryOptions) => {
  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  let latest: PendingSwitch | null = null;
  let deferred: { settled: NetworkTypeSettled; atMs: number; notBeforeMs: number } | null = null;
  let gapTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSearchStartedAtMs = 0;
  let running = false;
  let again = false;
  let switchGeneration = 0;

  const run = async () => {
    quietTimer = null;
    const pending = latest;
    latest = null;
    if (!pending) return;
    if (running) {
      latest = pending;
      again = true;
      return;
    }
    running = true;
    const { settled, replay, recordedAtMs } = pending;
    const generation = switchGeneration;
    try {
      if (replay && lastSearchStartedAtMs >= recordedAtMs) {
        addLog("info", "A network type change was dropped; a search started after it", { to: settled.to });
        return;
      }
      addLog("info", "Network type changed; checking the connection", { to: settled.to, replay });
      if (!replay) settledListeners.forEach((listener) => listener(settled));
      const outcome = await checkConnection(settled, options.mayRun, () => generation !== switchGeneration);
      if (outcome.kind === "deferred") {
        deferred = { settled, atMs: recordedAtMs, notBeforeMs: outcome.notBeforeMs };
        if (gapTimer) clearTimeout(gapTimer);
        gapTimer = null;
        if (outcome.notBeforeMs > 0) gapTimer = setTimeout(retry, Math.max(0, outcome.notBeforeMs - Date.now()));
        addLog("info", "Network type change kept for later; the connection cannot be checked yet", { to: settled.to });
      }
    } catch (error) {
      addLog("warn", "Checking the connection after a network type change failed", {
        to: settled.to,
        ...buildErrorLogDetails(error as Error),
      });
    } finally {
      running = false;
      if (again) {
        again = false;
        arm();
      }
    }
  };

  const arm = () => {
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = setTimeout(() => void run(), NETWORK_TYPE_QUIET_MS);
  };

  function retry() {
    const { state, lastTransitionAtMs } = getConnectionSnapshot();
    if (state === "DISCOVERING") lastSearchStartedAtMs = lastTransitionAtMs ?? 0;
    if (!deferred || running || latest) return;
    if (Date.now() < deferred.notBeforeMs) return;
    if (Date.now() - deferred.atMs > DEFERRED_SWITCH_MAX_AGE_MS) {
      addLog("info", "A network type change was dropped; it was too old to act on", { to: deferred.settled.to });
      deferred = null;
      return;
    }
    if (!options.mayRun() || isBusyConnecting(state)) return;
    latest = { settled: deferred.settled, replay: true, recordedAtMs: deferred.atMs };
    deferred = null;
    arm();
  }

  const unsubscribe = subscribeNetworkTransport((change) => {
    if (!isNetworkTypeSwitch(change) && change.isOnline) return;
    switchGeneration += 1;
    deferred = null;
    again = false;
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = null;
    latest = null;
    if (!isNetworkTypeSwitch(change)) return;
    latest = {
      settled: { to: change.to, atHomeNetwork: HOME_TRANSPORTS.has(change.to) },
      replay: false,
      recordedAtMs: Date.now(),
    };
    arm();
  });
  const unsubscribeRetry = options.subscribeRetry?.(retry);

  return () => {
    unsubscribe();
    unsubscribeRetry?.();
    deferred = null;
    if (gapTimer) clearTimeout(gapTimer);
    gapTimer = null;
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = null;
    latest = null;
    again = false;
  };
};
