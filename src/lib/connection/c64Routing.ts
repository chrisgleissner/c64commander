/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { isSidPlayerActive, subscribeAppMode } from "@/lib/appMode/appModeStore";
import { getConnectionSnapshot, isDemoModePinnedByUser, subscribeConnection } from "@/lib/connection/connectionManager";
import { getC64APIConfigSnapshot } from "@/lib/c64api";
import { normalizeReachabilityHost } from "@/lib/connection/activeReachabilityHosts";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { setAppBoundToLocalNetwork } from "@/lib/network/internetRequest";
import { NetworkRouting, type NativeRouting } from "@/lib/native/networkRouting";
import { getPlatform } from "@/lib/native/platform";

/** A C64 is wanted unless the app is a SID player or the user chose Demo Mode. */
export const isC64Wanted = () =>
  !isSidPlayerActive() && !(getConnectionSnapshot().state === "DEMO_ACTIVE" && isDemoModePinnedByUser());

const selectedC64Host = () => normalizeReachabilityHost(getC64APIConfigSnapshot().deviceHost);

const warn = (message: string, error: unknown) =>
  addLog("warn", message, { ...buildErrorLogDetails(error instanceof Error ? error : new Error(String(error))) });

const noteRouting = (routing: NativeRouting) => {
  setAppBoundToLocalNetwork(routing.bound === true);
};

/**
 * Keeps the platform told whether a C64 is wanted and which address it has, and the internet helper told whether
 * the app is bound to the local network. Android only: the other platforms have nothing to bind.
 */
export const installC64Routing = () => {
  if (getPlatform() !== "android") return () => {};
  let disposed = false;
  let told: string | null = null;
  const tell = () => {
    const wanted = isC64Wanted();
    const host = wanted ? selectedC64Host() : null;
    const request = host === null ? { wanted } : { wanted, host };
    const key = JSON.stringify(request);
    if (key === told) return;
    told = key;
    NetworkRouting.setC64Wanted(request).catch((error) => {
      told = null;
      warn("Could not tell the platform whether a C64 is wanted; the app keeps its current network routing", error);
    });
  };
  const unsubscribeMode = subscribeAppMode(tell);
  const unsubscribeConnection = subscribeConnection(tell);
  window.addEventListener("c64u-connection-change", tell);
  let removeListener: (() => void) | null = null;
  NetworkRouting.addListener("routingChange", noteRouting)
    .then((handle) => {
      if (disposed) void handle.remove();
      else removeListener = () => void handle.remove();
    })
    .catch((error) => warn("Could not listen for network routing changes; internet requests assume no binding", error));
  NetworkRouting.getRouting()
    .then(noteRouting)
    .catch((error) => warn("Could not read the network routing; internet requests assume no binding", error));
  tell();
  return () => {
    disposed = true;
    unsubscribeMode();
    unsubscribeConnection();
    window.removeEventListener("c64u-connection-change", tell);
    removeListener?.();
    setAppBoundToLocalNetwork(false);
  };
};
