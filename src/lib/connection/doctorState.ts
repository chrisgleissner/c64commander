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
 * What the connection doctor knows beyond the connection snapshot: how the last probe ended, what
 * discovery found, and how the last stream start or route call failed. Each is recorded where it
 * happens, so no caller has to pass it down.
 */
export type ProbeRecord = { outcome: RestProbeOutcome; product: string | null };

/** Each service as the device last reported it; null when the item was missing or unrecognized. */
export type NetworkServices = Readonly<Record<"wrc" | "ftp" | "telnet" | "dma" | "ident", boolean | null>>;

export type DoctorState = Readonly<{
  /** Keyed by lower-cased device host, so a sweep of other saved devices cannot overwrite the target. */
  probes: Readonly<Record<string, ProbeRecord>>;
  /** A host the user typed, which wins over the selected device until it connects. */
  manualHost: string | null;
  discovery: { ran: boolean; count: number };
  streamStartError: unknown;
  routeError: unknown;
  /** Keyed like probes. */
  services: Readonly<Record<string, NetworkServices>>;
  /** The background setup watch is looking for the C64. */
  setupWatching: boolean;
  /** A repair is switching services on and checking their ports. */
  repairing: boolean;
}>;

const INITIAL_STATE: DoctorState = {
  probes: {},
  manualHost: null,
  discovery: { ran: false, count: 0 },
  streamStartError: undefined,
  routeError: undefined,
  services: {},
  setupWatching: false,
  repairing: false,
};

let state: DoctorState = INITIAL_STATE;
const listeners = new Set<() => void>();

const update = (next: Partial<DoctorState>) => {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
};

export const getDoctorState = () => state;

export const subscribeDoctorState = (listener: () => void) => {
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

export const recordManualHost = (host: string | null) => update({ manualHost: host });

export const recordDiscoveryResult = (count: number) => {
  if (state.discovery.ran && state.discovery.count === count) return;
  logSetupJourney("info", "Connection setup", { step: "discovery", count });
  update({ discovery: { ran: true, count } });
};

/** Pass null once a stream started, so a fixed cable clears the card. */
export const recordStreamStartResult = (error: unknown) => update({ streamStartError: error ?? undefined });

export const recordRouteResult = (error: unknown) => update({ routeError: error ?? undefined });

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

export const resetDoctorStateForTests = () => {
  state = INITIAL_STATE;
  listeners.clear();
};
