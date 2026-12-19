/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { RestProbeOutcome } from "@/lib/connection/probeInfo";

/**
 * "wifi-no-internet" and "ethernet-no-internet": that network has no internet and the app uses it anyway.
 * "wifi-unused" and "ethernet-unused": the same network is up, but the app's traffic still goes over mobile data.
 */
export type PhoneNetwork =
  | "wifi"
  | "ethernet"
  | "cellular"
  | "vpn"
  | "none"
  | "unknown"
  | "wifi-no-internet"
  | "ethernet-no-internet"
  | "wifi-unused"
  | "ethernet-unused";
export type DeviceFamily = "c64u" | "u64" | "u2" | "unknown";
export type ServiceProbe = "ok" | "refused" | "timeout" | "untested";
export type RepairConsent = "accepted" | "declined" | "not-asked";
export type StreamStartOutcome = "ok" | "no-cable" | "phone-unreachable" | "needs-firmware" | "other";

export type ConnectionFacts = {
  platform: "android" | "ios" | "web";
  phoneNetwork?: PhoneNetwork;
  attemptedHost?: string;
  restOutcome?: RestProbeOutcome;
  knownGoodBefore?: boolean;
  discoveryRan?: boolean;
  discoveredCount?: number;
  deviceFamily?: DeviceFamily;
  ftp?: ServiceProbe;
  telnet?: ServiceProbe;
  servicesFromConfig?: { ftp?: boolean; telnet?: boolean };
  consent?: RepairConsent;
  featureNeeds?: "ftp" | "telnet";
  streamStart?: StreamStartOutcome;
  /** A stream that was arriving has stopped and no restart follows. */
  streamStopped?: boolean;
};

export const SITUATION_IDS = [
  "phone-off-network",
  "wifi-not-used",
  "c64-forgot-settings",
  "c64-off-or-moved",
  "c64-remote-control-off",
  "c64-not-answering",
  "first-setup",
  "address-not-a-c64",
  "password-needed",
  "finish-setup",
  "file-access-off",
  "menu-access-off",
  "file-access-repair-failed",
  "menu-access-repair-failed",
  "live-view-needs-cable",
  "live-view-phone-unreachable",
  "live-view-needs-firmware",
  "live-view-stream-stopped",
  "all-good",
] as const;

export type SituationId = (typeof SITUATION_IDS)[number];

export type ConnectionDiagnosis = { id: SituationId; likely: SituationId[] };

const diagnosis = (id: SituationId, likely: SituationId[] = []): ConnectionDiagnosis => ({ id, likely });

const DEVICE_ANSWERED: ReadonlySet<RestProbeOutcome> = new Set(["ok", "auth", "not-ultimate", "http-error"]);
const UNUSED_NETWORK: ReadonlySet<PhoneNetwork> = new Set(["wifi-unused", "ethernet-unused"]);
const PHONE_OFF_HOME_NETWORK: ReadonlySet<PhoneNetwork> = new Set(["cellular", "none"]);

const deviceAnswered = (facts: ConnectionFacts) =>
  facts.restOutcome !== undefined && DEVICE_ANSWERED.has(facts.restOutcome);

const diagnoseUnreachable = (facts: ConnectionFacts): ConnectionDiagnosis | null => {
  if (facts.phoneNetwork && UNUSED_NETWORK.has(facts.phoneNetwork) && !deviceAnswered(facts)) {
    return diagnosis("wifi-not-used", ["c64-not-answering"]);
  }
  if (facts.phoneNetwork && PHONE_OFF_HOME_NETWORK.has(facts.phoneNetwork) && !deviceAnswered(facts)) {
    return diagnosis("phone-off-network", facts.phoneNetwork === "none" ? [] : ["c64-not-answering"]);
  }
  if (facts.knownGoodBefore && facts.restOutcome === "refused") {
    return diagnosis("c64-forgot-settings", ["c64-remote-control-off"]);
  }
  // Remote control switched off is refused at once; nothing answering at a known address means the
  // C64 is off, has a new address, or the phone is on another network.
  if (facts.knownGoodBefore && (facts.restOutcome === "timeout" || facts.restOutcome === "no-route")) {
    return diagnosis("c64-off-or-moved", ["phone-off-network"]);
  }
  switch (facts.restOutcome) {
    case "refused":
      return diagnosis("c64-remote-control-off", ["address-not-a-c64"]);
    case "no-route":
      return diagnosis("c64-not-answering", ["phone-off-network"]);
    case "timeout":
    case "dns":
    case "unknown":
    case "http-error":
      return diagnosis("c64-not-answering");
    case "not-ultimate":
      return diagnosis("address-not-a-c64");
    case "auth":
      return diagnosis("password-needed");
    default:
      break;
  }
  if (facts.discoveryRan && facts.discoveredCount === 0 && !facts.attemptedHost) {
    return diagnosis("c64-not-answering");
  }
  return null;
};

const serviceUnavailable = (configured: boolean | undefined, probed: ServiceProbe | undefined) =>
  configured === false || probed === "refused";

const diagnoseServices = (facts: ConnectionFacts): ConnectionDiagnosis | null => {
  const services = facts.servicesFromConfig;
  if (facts.consent === "not-asked" && services) {
    if (services.ftp === false || services.telnet === false) return diagnosis("finish-setup");
  }
  if (facts.featureNeeds === "ftp" && serviceUnavailable(services?.ftp, facts.ftp)) {
    return diagnosis("file-access-off");
  }
  if (facts.featureNeeds === "telnet" && serviceUnavailable(services?.telnet, facts.telnet)) {
    return diagnosis("menu-access-off");
  }
  return null;
};

// A U2 has no streams, so a Live View fact from one is a caller bug and is not reported.
const diagnoseLiveView = (facts: ConnectionFacts): ConnectionDiagnosis | null => {
  if (facts.deviceFamily === "u2") return null;
  if (facts.streamStart === "no-cable") return diagnosis("live-view-needs-cable");
  if (facts.streamStart === "phone-unreachable") return diagnosis("live-view-phone-unreachable");
  if (facts.streamStart === "needs-firmware") return diagnosis("live-view-needs-firmware");
  if (facts.streamStopped) return diagnosis("live-view-stream-stopped");
  return null;
};

/** Turns what the app knows about the connection into one situation; the first matching rule wins. */
export const diagnoseConnection = (facts: ConnectionFacts): ConnectionDiagnosis =>
  diagnoseUnreachable(facts) ?? diagnoseServices(facts) ?? diagnoseLiveView(facts) ?? diagnosis("all-good");
