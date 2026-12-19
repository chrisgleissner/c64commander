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
import { getRuntimeArchiveOverride } from "@/lib/archive/demoOverride";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { savedEntryMachineIdentity } from "@/lib/savedDevices/machineIdentity";
import { DEFAULT_SAVED_DEVICE_HTTP_PORT, splitSavedDeviceHostAndHttpPort } from "@/lib/savedDevices/host";
import { getSavedDevicesSnapshot, subscribeSavedDevices } from "@/lib/savedDevices/store";
import { NetworkRouting } from "@/lib/native/networkRouting";
import { getPlatform } from "@/lib/native/platform";

/** A C64 is wanted unless the app is a SID player or the user chose Demo Mode. */
export const isC64Wanted = () =>
  !isSidPlayerActive() && !(getConnectionSnapshot().state === "DEMO_ACTIVE" && isDemoModePinnedByUser());

/** The simulated device answers at a local address of its own, so a recovery probe goes to the saved C64 instead. */
const selectedC64Address = () =>
  getConnectionSnapshot().state === "DEMO_ACTIVE" || getRuntimeArchiveOverride() !== null
    ? resolveDeviceHostFromStorage()
    : getC64APIConfigSnapshot().deviceHost;

const selectedC64Host = () => normalizeReachabilityHost(selectedC64Address());

/** Only a port other than the default is sent, so the platform asks the C64 on the port it really uses. */
const portField = (address: string | null | undefined) => {
  const { httpPort } = splitSavedDeviceHostAndHttpPort(address);
  return httpPort === DEFAULT_SAVED_DEVICE_HTTP_PORT ? {} : { httpPort };
};

const selectedC64Identity = () => {
  const snapshot = getSavedDevicesSnapshot();
  return savedEntryMachineIdentity(snapshot, snapshot.selectedDeviceId).uniqueId ?? undefined;
};

const warn = (message: string, error: unknown) =>
  addLog("warn", message, { ...buildErrorLogDetails(error instanceof Error ? error : new Error(String(error))) });

type RoutingRequest = { wanted: boolean; host?: string; identity?: string; httpPort?: number };

let told: string | null = null;
/** The route of the newest probe. An older probe that ends later leaves it alone. */
let probeRoute: RoutingRequest | null = null;
let latestInstall = 0;
let installedInstall: number | null = null;

const send = (request: RoutingRequest) => {
  const key = JSON.stringify(request);
  if (key === told) return;
  told = key;
  void NetworkRouting.setC64Wanted(request).catch((error) => {
    told = null;
    warn("Could not tell the platform whether a C64 is wanted; the app keeps its current network routing", error);
  });
};

const tell = () => {
  if (probeRoute !== null) return send(probeRoute);
  const wanted = isC64Wanted();
  const host = wanted ? selectedC64Host() : null;
  if (host === null) return send({ wanted });
  const identity = selectedC64Identity();
  const port = portField(selectedC64Address());
  return send(identity === undefined ? { wanted, host, ...port } : { wanted, host, identity, ...port });
};

/**
 * Runs [task], a probe of a C64 that may not be saved or selected yet, with the app routed to the local network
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
  const port = portField(host);
  const identity = probe === selectedC64Host() ? selectedC64Identity() : undefined;
  const route: RoutingRequest = { wanted: true, host: probe, ...(identity === undefined ? {} : { identity }), ...port };
  probeRoute = route;
  told = JSON.stringify(route);
  try {
    const { routeProbe } = await import("@/lib/connection/probeRouting");
    if ((await routeProbe(probe, signal, port.httpPort, identity)) === "cancelled") return null;
    return await task();
  } finally {
    if (probeRoute === route) {
      probeRoute = null;
      if (installedInstall === null) send({ wanted: false });
      else void tell();
    }
  }
};

/** Keeps the platform told whether a C64 is wanted and which address it has. Android only: nothing to bind elsewhere. */
export const installC64Routing = () => {
  if (getPlatform() !== "android") return () => {};
  const install = ++latestInstall;
  installedInstall = install;
  told = null;
  const unsubscribeMode = subscribeAppMode(() => void tell());
  const unsubscribeConnection = subscribeConnection(() => void tell());
  const unsubscribeSaved = subscribeSavedDevices(() => void tell());
  const onChange = () => void tell();
  window.addEventListener("c64u-connection-change", onChange);
  void tell();
  return () => {
    unsubscribeMode();
    unsubscribeConnection();
    unsubscribeSaved();
    window.removeEventListener("c64u-connection-change", onChange);
    if (install === latestInstall) {
      installedInstall = null;
      send({ wanted: false });
    }
  };
};
