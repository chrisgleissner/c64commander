/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { isSidPlayerActive, subscribeAppMode } from "@/lib/appMode/appModeStore";
import { getConnectionSnapshot, isDemoModePinnedByUser, subscribeConnection } from "@/lib/connection/connectionManager";
import { getC64APIConfigSnapshot, resolveDeviceHostFromStorage } from "@/lib/c64api";
import { normalizeReachabilityHost } from "@/lib/connection/activeReachabilityHosts";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { NetworkRouting } from "@/lib/native/networkRouting";
import { getPlatform } from "@/lib/native/platform";

/** A C64 is wanted unless the app is a SID player or the user chose Demo Mode. */
export const isC64Wanted = () =>
  !isSidPlayerActive() && !(getConnectionSnapshot().state === "DEMO_ACTIVE" && isDemoModePinnedByUser());

/** The simulated device answers at a local address of its own, so a recovery probe goes to the saved C64 instead. */
const selectedC64Host = () =>
  normalizeReachabilityHost(
    getConnectionSnapshot().state === "DEMO_ACTIVE"
      ? resolveDeviceHostFromStorage()
      : getC64APIConfigSnapshot().deviceHost,
  );

const warn = (message: string, error: unknown) =>
  addLog("warn", message, { ...buildErrorLogDetails(error instanceof Error ? error : new Error(String(error))) });

let told: string | null = null;
let probeHost: string | null = null;
let latestInstall = 0;

const send = (request: { wanted: boolean; host?: string }): Promise<void> => {
  const key = JSON.stringify(request);
  if (key === told) return Promise.resolve();
  told = key;
  return NetworkRouting.setC64Wanted(request)
    .then(() => undefined)
    .catch((error) => {
      told = null;
      warn("Could not tell the platform whether a C64 is wanted; the app keeps its current network routing", error);
    });
};

const tell = (): Promise<void> => {
  if (probeHost !== null) return send({ wanted: true, host: probeHost });
  const wanted = isC64Wanted();
  const host = wanted ? selectedC64Host() : null;
  return send(host === null ? { wanted } : { wanted, host });
};

/**
 * Runs [task], a probe of an address that is typed but not saved yet, with the app routed to the local network
 * that holds that address, also when the address is a name that a local network has to resolve first. The saved
 * C64 is routed again afterwards, whatever the probe's outcome. Resolves to null when [signal] ended the wait.
 */
export const withProbeRouting = async <T>(
  host: string,
  task: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T | null> => {
  const probe = getPlatform() === "android" ? normalizeReachabilityHost(host) : null;
  if (probe === null) return task();
  probeHost = probe;
  told = JSON.stringify({ wanted: true, host: probe });
  try {
    const { routeProbe } = await import("@/lib/connection/probeRouting");
    if ((await routeProbe(probe, signal)) === "cancelled") return null;
    return await task();
  } finally {
    probeHost = null;
    void tell();
  }
};

/** Keeps the platform told whether a C64 is wanted and which address it has. Android only: nothing to bind elsewhere. */
export const installC64Routing = () => {
  if (getPlatform() !== "android") return () => {};
  const install = ++latestInstall;
  told = null;
  const unsubscribeMode = subscribeAppMode(() => void tell());
  const unsubscribeConnection = subscribeConnection(() => void tell());
  const onChange = () => void tell();
  window.addEventListener("c64u-connection-change", onChange);
  void tell();
  return () => {
    unsubscribeMode();
    unsubscribeConnection();
    window.removeEventListener("c64u-connection-change", onChange);
    if (install === latestInstall) void send({ wanted: false });
  };
};
