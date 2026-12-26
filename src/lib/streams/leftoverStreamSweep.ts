/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { subscribeNetworkEdges } from "@/lib/connection/networkStatusWatch";
import { readNativeNetworkStatus } from "@/lib/connection/offlineStartup";
import { addLog } from "@/lib/logging";
import { isTransientConnectivityFailure } from "@/lib/uiErrors";
import { stopStreamAtHost } from "./foreignSenderStop";
import { STREAM_NAMES, isLoopbackHost, ownStream, readRecord, writeRecord } from "./leftoverDeviceStreams";
import { retryStop } from "./streamStopRetry";

/** A sweep is already waiting for the network; launch and every reconnect while offline share it. */
let waitingForNetwork = false;

/**
 * Tell the device to stop anything this app left running, then forget it.
 *
 * The record is cleared whether or not the stop succeeds, and a stop that failed is repeated a few
 * times during this launch. Retrying at every launch would mean an
 * unreachable or retired machine costing a request timeout on each start for as long as the entry
 * survives, and the case it would buy — the machine is off now and will come back still streaming —
 * does not happen, because the streams do not survive the device losing power.
 */
export const sweepLeftoverDeviceStreams = async (): Promise<void> => {
  const record = readRecord();
  const entries = STREAM_NAMES.flatMap((name) => {
    const host = record[name];
    return host && !isLoopbackHost(host) ? [{ name, host }] : [];
  });
  if (entries.length === 0) {
    writeRecord({});
    return;
  }
  // With no network there is no route to the device yet, so the sweep waits for one instead of failing now.
  const network = await readNativeNetworkStatus();
  if (network.supported && !network.online) {
    if (waitingForNetwork) return;
    waitingForNetwork = true;
    const unsubscribe = subscribeNetworkEdges((edge) => {
      if (edge !== "online") return;
      unsubscribe();
      waitingForNetwork = false;
      void sweepLeftoverDeviceStreams();
    });
    return;
  }
  writeRecord({});
  await Promise.all(
    entries.map(async ({ name, host }) => {
      const own = ownStream(record, name);
      try {
        await stopStreamAtHost(host, name, own);
        addLog("info", `Live View: stopped the ${name} stream left running on the device`, {
          service: "streams",
          host,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // A device that does not answer is off or elsewhere, and a device without power streams nothing.
        const level = isTransientConnectivityFailure(message) ? "info" : "warn";
        addLog(level, `Live View: could not stop the ${name} stream left running on the device`, {
          service: "streams",
          host,
          error: message,
        });
        // A record without a receiver cannot tell whose stream a late stop would end.
        if (own) retryStop({ host, stream: name, ...own }, error);
      }
    }),
  );
};
