/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { splitNormalizedDeviceHost } from "@/lib/c64api/hostConfig";
import { getFirmwareErrorsFromError, getHttpStatusFromError } from "@/lib/c64api/transportErrors";
import type {
  ConnectionDiagnosis,
  ConnectionFacts,
  DeviceFamily,
  PhoneNetwork,
  RepairConsent,
  ServiceProbe,
  StreamStartOutcome,
} from "@/lib/connection/connectionDoctor";
import type { ProbeInfoResult } from "@/lib/connection/probeInfo";
import { inferConnectedDeviceCode } from "@/lib/diagnostics/targetDisplayMapper";
import { isHostResolveError } from "@/lib/streams/unicastStart";
import { addLog } from "@/lib/logging";

const DEFAULT_HTTP_PORT = 80;

type SavedDeviceHistory = { host: string; httpPort?: number | null; lastSuccessfulConnectionAt: string | null };

const hostKey = (host: string, httpPort?: number | null) => {
  const split = splitNormalizedDeviceHost(host);
  return `${split.host.toLowerCase()}:${httpPort ?? split.httpPort ?? DEFAULT_HTTP_PORT}`;
};

/** True when the attempted host is a saved device that answered /v1/info at least once before. */
export const isKnownGoodBefore = (attemptedHost: string | undefined, savedDevices: readonly SavedDeviceHistory[]) => {
  if (!attemptedHost) return false;
  const attempted = hostKey(attemptedHost);
  return savedDevices.some(
    (device) => Boolean(device.lastSuccessfulConnectionAt) && hostKey(device.host, device.httpPort) === attempted,
  );
};

const NO_CABLE_FIRMWARE_ERRORS = [/No Operational Network Interface/i, /Wired Ethernet link is down/i];

export const streamStartOutcomeFromError = (error: unknown): StreamStartOutcome => {
  if (!error) return "ok";
  if (isHostResolveError(error)) return "phone-unreachable";
  const firmwareErrors = getFirmwareErrorsFromError(error);
  if (
    getHttpStatusFromError(error) === 500 &&
    firmwareErrors.some((message) => NO_CABLE_FIRMWARE_ERRORS.some((pattern) => pattern.test(message)))
  ) {
    return "no-cable";
  }
  return "other";
};

/** A 404 without a JSON body comes from a firmware that lacks the route; a JSON 404 is the route answering. */
export const isMissingRouteError = (error: unknown) =>
  getHttpStatusFromError(error) === 404 &&
  (error as { c64uResponseBodyIsJson?: unknown } | null)?.c64uResponseBodyIsJson !== true;

export const deviceFamilyFromProduct = (product?: string | null): DeviceFamily => {
  const code = inferConnectedDeviceCode(product);
  if (code === "c64u" || code === "u2") return code;
  return code ? "u64" : "unknown";
};

export type ConnectionFactInputs = {
  platform: ConnectionFacts["platform"];
  phoneNetwork?: PhoneNetwork;
  attemptedHost?: string;
  probe?: ProbeInfoResult | null;
  savedDevices?: readonly SavedDeviceHistory[];
  discovery?: { ran: boolean; count: number };
  product?: string | null;
  ftp?: ServiceProbe;
  telnet?: ServiceProbe;
  servicesFromConfig?: ConnectionFacts["servicesFromConfig"];
  consent?: RepairConsent;
  featureNeeds?: ConnectionFacts["featureNeeds"];
  streamStartError?: unknown;
  routeError?: unknown;
};

const withDefined = (facts: ConnectionFacts): ConnectionFacts =>
  Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)) as ConnectionFacts;

export const buildConnectionFacts = (inputs: ConnectionFactInputs): ConnectionFacts => {
  const product = inputs.product ?? inputs.probe?.deviceInfo?.product;
  return withDefined({
    platform: inputs.platform,
    phoneNetwork: inputs.phoneNetwork,
    attemptedHost: inputs.attemptedHost,
    restOutcome: inputs.probe?.restOutcome,
    knownGoodBefore:
      inputs.attemptedHost && inputs.savedDevices
        ? isKnownGoodBefore(inputs.attemptedHost, inputs.savedDevices)
        : undefined,
    discoveryRan: inputs.discovery?.ran || undefined,
    discoveredCount: inputs.discovery?.ran ? inputs.discovery.count : undefined,
    deviceFamily: product ? deviceFamilyFromProduct(product) : undefined,
    ftp: inputs.ftp,
    telnet: inputs.telnet,
    servicesFromConfig: inputs.servicesFromConfig,
    consent: inputs.consent,
    featureNeeds: inputs.featureNeeds,
    streamStart:
      inputs.streamStartError === undefined ? undefined : streamStartOutcomeFromError(inputs.streamStartError),
    missingRoute: inputs.routeError === undefined ? undefined : isMissingRouteError(inputs.routeError) || undefined,
  });
};

let lastLoggedDiagnosis: string | null = null;

/** Logs a change of situation once; a situation that holds is not repeated. */
export const noteDiagnosis = (diagnosis: ConnectionDiagnosis) => {
  const key = `${diagnosis.id}|${diagnosis.likely.join(",")}`;
  if (key === lastLoggedDiagnosis) return;
  lastLoggedDiagnosis = key;
  addLog("info", "Connection doctor", { situation: diagnosis.id, likely: diagnosis.likely });
};

export const resetDiagnosisLogForTests = () => {
  lastLoggedDiagnosis = null;
};
