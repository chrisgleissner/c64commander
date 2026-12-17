/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { discoverConnection, getConnectionSnapshot } from "@/lib/connection/connectionManager";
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

const checkConnection = async (settled: NetworkTypeSettled, mayRun: () => boolean) => {
  if (!mayRun() || isNetworkKnownOffline()) return;
  const { state } = getConnectionSnapshot();
  if (state === "REAL_CONNECTED") {
    await revalidateConnectionOnResume();
    return;
  }
  if (!settled.atHomeNetwork) return;
  if (state === "OFFLINE_NO_DEMO") await discoverConnection("resume");
  else if (state === "DEMO_ACTIVE") await discoverConnection("background");
};

export type NetworkTypeRecoveryOptions = {
  /** The caller's gate for automatic work: the app must be visible and background searches allowed. */
  mayRun: () => boolean;
};

/**
 * A change of network type while the phone stays online (mobile data to Wi-Fi, Wi-Fi to mobile data) is
 * treated like regaining a network: the connection is checked once and, on a home network, searched for.
 * Reports are debounced, and a switch that arrives during a check is handled once after it, so checks
 * never overlap.
 */
export const installNetworkTypeRecovery = (options: NetworkTypeRecoveryOptions) => {
  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  let latest: NetworkTypeSettled | null = null;
  let running = false;
  let again = false;

  const run = async () => {
    quietTimer = null;
    const settled = latest;
    latest = null;
    if (!settled) return;
    if (running) {
      latest = settled;
      again = true;
      return;
    }
    running = true;
    try {
      addLog("info", "Network type changed; checking the connection", { to: settled.to });
      settledListeners.forEach((listener) => listener(settled));
      await checkConnection(settled, options.mayRun);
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

  const unsubscribe = subscribeNetworkTransport((change) => {
    if (!isNetworkTypeSwitch(change)) return;
    latest = { to: change.to, atHomeNetwork: HOME_TRANSPORTS.has(change.to) };
    arm();
  });

  return () => {
    unsubscribe();
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = null;
    latest = null;
    again = false;
  };
};
