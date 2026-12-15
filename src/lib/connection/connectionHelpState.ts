/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { RestProbeOutcome } from "@/lib/connection/probeInfo";
import { logSetupJourney } from "@/lib/connection/setupJourneyLog";

/**
 * What connection help knows beyond the connection snapshot: how the last probe ended, what
 * discovery found, and how the last stream start or route call failed. Each is recorded where it
 * happens, so no caller has to pass it down.
 */
export type ProbeRecord = { outcome: RestProbeOutcome; product: string | null };

/** Each service as the device last reported it; null when the item was missing or unrecognized. */
export type NetworkServices = Readonly<Record<"wrc" | "ftp" | "telnet" | "dma" | "ident", boolean | null>>;

export type ConnectionHelpState = Readonly<{
  /** Keyed by lower-cased device host, so a sweep of other saved devices cannot overwrite the target. */
  probes: Readonly<Record<string, ProbeRecord>>;
  /** A host the user typed, which wins over the selected device until it connects. */
  manualHost: string | null;
  discovery: { ran: boolean; count: number };
  /** The first failed start of the two mirror streams, which are recorded separately. */
  streamStartError: unknown;
  streamStartErrors: Readonly<Partial<Record<MirrorStream, unknown>>>;
  /** A stream that was arriving stopped and no restart follows; true while either stream is in that state. */
  streamStopped: boolean;
  streamsStopped: Readonly<Partial<Record<MirrorStream, boolean>>>;
  /** Keyed like probes. */
  services: Readonly<Record<string, NetworkServices>>;
  /** The background setup watch is looking for the C64. */
  setupWatching: boolean;
  /** A repair is switching services on and checking their ports. */
  repairing: boolean;
}>;

const INITIAL_STATE: ConnectionHelpState = {
  probes: {},
  manualHost: null,
  discovery: { ran: false, count: 0 },
  streamStartError: undefined,
  streamStartErrors: {},
  streamStopped: false,
  streamsStopped: {},
  services: {},
  setupWatching: false,
  repairing: false,
};

let state: ConnectionHelpState = INITIAL_STATE;
const listeners = new Set<() => void>();

const update = (next: Partial<ConnectionHelpState>) => {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
};

export const getConnectionHelpState = () => state;

export const subscribeConnectionHelpState = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const probeKey = (host: string) => host.trim().toLowerCase();

export const getProbeRecord = (host: string | null | undefined): ProbeRecord | null =>
  host ? (state.probes[probeKey(host)] ?? null) : null;

export const recordProbeOutcome = (host: string, outcome: RestProbeOutcome, product: string | null) => {
  const previous = getProbeRecord(host);
  if (previous?.outcome === outcome && previous.product === product) return;
  update({ probes: { ...state.probes, [probeKey(host)]: { outcome, product } } });
};

export const recordManualHost = (host: string | null) => {
  if (state.manualHost !== host) update({ manualHost: host });
};

export const recordDiscoveryResult = (count: number) => {
  if (state.discovery.ran && state.discovery.count === count) return;
  logSetupJourney("info", "Connection setup", { step: "discovery", count });
  update({ discovery: { ran: true, count } });
};

/** Pass null once a stream started, so a fixed cable clears the card. */
export type MirrorStream = "video" | "audio";

export const recordStreamStartResult = (stream: MirrorStream, error: unknown) => {
  const streamStartErrors = { ...state.streamStartErrors, [stream]: error ?? undefined };
  update({ streamStartErrors, streamStartError: streamStartErrors.video ?? streamStartErrors.audio });
};

export const recordStreamStopped = (stream: MirrorStream, stopped: boolean) => {
  if ((state.streamsStopped[stream] ?? false) === stopped) return;
  const streamsStopped = { ...state.streamsStopped, [stream]: stopped };
  update({ streamsStopped, streamStopped: Object.values(streamsStopped).some(Boolean) });
};

export const getNetworkServices = (host: string | null | undefined): NetworkServices | null =>
  host ? (state.services[probeKey(host)] ?? null) : null;

export const recordNetworkServices = (host: string, services: NetworkServices) =>
  update({ services: { ...state.services, [probeKey(host)]: services } });

export const recordSetupWatching = (setupWatching: boolean) => {
  if (state.setupWatching !== setupWatching) update({ setupWatching });
};

export const recordRepairing = (repairing: boolean) => {
  if (state.repairing !== repairing) update({ repairing });
};

export const resetConnectionHelpStateForTests = () => {
  state = INITIAL_STATE;
  listeners.clear();
};
