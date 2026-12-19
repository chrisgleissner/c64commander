/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { variant } from "@/generated/variant";
import { useConnectionProbeState } from "@/hooks/useConnectionState";
import { useSavedDevices } from "@/hooks/useSavedDevices";
import { getC64APIConfigSnapshot } from "@/lib/c64api";
import {
  diagnoseConnection,
  type ConnectionDiagnosis,
  type ConnectionFacts,
  type SituationId,
} from "@/lib/connection/connectionHelp";
import { getConnectionHelpCopy, servicesOffFrom, type ConnectionHelpCopy } from "@/lib/connection/connectionHelpCopy";
import { buildConnectionFacts, deviceFamilyFromProduct, noteDiagnosis } from "@/lib/connection/connectionFacts";
import {
  getConnectionHelpState,
  getNetworkServices,
  getProbeRecord,
  subscribeConnectionHelpState,
  type ConnectionHelpState,
  type NetworkServices,
} from "@/lib/connection/connectionHelpState";
import { getRepairConsent, subscribeRepairConsent, type RepairConsent } from "@/lib/connection/repairConsent";
import {
  getPhoneNetwork,
  getWifiSettingsAvailable,
  subscribePhoneNetwork,
  subscribeWifiSettings,
} from "@/lib/connection/networkStatusWatch";
import type { ConnectionSnapshot } from "@/lib/connection/connectionManager";
import { getPlatform } from "@/lib/native/platform";

export type ConnectionHelpOptions = Pick<
  ConnectionFacts,
  "featureNeeds" | "servicesFromConfig" | "consent" | "ftp" | "telnet"
> & {
  /** Only the Live View card reads stream failures; elsewhere a stale one must not hijack the card. */
  includeStreamStart?: boolean;
};

export type ConnectionHelpResult = {
  facts: ConnectionFacts;
  diagnosis: ConnectionDiagnosis;
  copy: ConnectionHelpCopy;
};

export const resolveConnectionHelpPlatform = (platform: string): ConnectionFacts["platform"] =>
  platform === "android" || platform === "ios" ? platform : "web";

type ConnectionHelpInputs = {
  connectionHelp: ConnectionHelpState;
  connection: Pick<ConnectionSnapshot, "state" | "deviceInfo">;
  savedDevices: Parameters<typeof buildConnectionFacts>[0]["savedDevices"];
  selectedHost: string | null;
  platform: ConnectionFacts["platform"];
  phoneNetwork: ConnectionFacts["phoneNetwork"];
  wifiSettingsAvailable: boolean;
  /** The stored answer for the connected device; an explicit option wins. */
  consent?: RepairConsent;
  options: ConnectionHelpOptions;
};

const servicesFromSnapshot = (services: NetworkServices | null): ConnectionFacts["servicesFromConfig"] =>
  services ? { ftp: services.ftp ?? undefined, telnet: services.telnet ?? undefined } : undefined;

/** Pure, so the wiring between the stores and the classifier is tested without rendering. */
export const deriveConnectionHelp = (inputs: ConnectionHelpInputs, variantId: string): ConnectionHelpResult => {
  const attemptedHost = inputs.connectionHelp.manualHost ?? inputs.selectedHost ?? undefined;
  const record = getProbeRecord(attemptedHost);
  const connected = inputs.connection.state === "REAL_CONNECTED" && !inputs.connectionHelp.manualHost;
  const product = inputs.connection.deviceInfo?.product ?? record?.product ?? null;
  const facts = buildConnectionFacts({
    platform: inputs.platform,
    phoneNetwork: inputs.phoneNetwork,
    attemptedHost,
    probe: connected
      ? { ok: true, deviceInfo: null, error: null, restOutcome: "ok" }
      : record
        ? { ok: record.outcome === "ok", deviceInfo: null, error: null, restOutcome: record.outcome }
        : null,
    savedDevices: inputs.savedDevices,
    discovery: inputs.connectionHelp.discovery,
    product,
    servicesFromConfig:
      inputs.options.servicesFromConfig ??
      (connected ? servicesFromSnapshot(getNetworkServices(attemptedHost)) : undefined),
    consent: inputs.options.consent ?? inputs.consent,
    featureNeeds: inputs.options.featureNeeds,
    ftp: inputs.options.ftp,
    telnet: inputs.options.telnet,
    streamStartError: inputs.options.includeStreamStart ? inputs.connectionHelp.streamStartError : undefined,
    streamStopped: inputs.options.includeStreamStart ? inputs.connectionHelp.streamStopped : undefined,
  });
  const diagnosis = diagnoseConnection(facts);
  const copy = getConnectionHelpCopy(diagnosis.id, {
    variant: variantId,
    platform: inputs.platform,
    family: product ? deviceFamilyFromProduct(product) : undefined,
    address: attemptedHost,
    phoneNetwork: inputs.phoneNetwork,
    wifiSettingsAvailable: inputs.wifiSettingsAvailable,
    servicesOff: servicesOffFrom(facts.servicesFromConfig),
  });
  return { facts, diagnosis, copy };
};

export function useConnectionHelp(options: ConnectionHelpOptions = {}): ConnectionHelpResult {
  const connectionHelp = useSyncExternalStore(
    subscribeConnectionHelpState,
    getConnectionHelpState,
    getConnectionHelpState,
  );
  const phoneNetwork = useSyncExternalStore(subscribePhoneNetwork, getPhoneNetwork, getPhoneNetwork);
  const wifiSettingsAvailable = useSyncExternalStore(
    subscribeWifiSettings,
    getWifiSettingsAvailable,
    getWifiSettingsAvailable,
  );
  const connection = useConnectionProbeState();
  const savedDevices = useSavedDevices();
  const uniqueId = connection.deviceInfo?.unique_id ?? null;
  const storedConsent = useSyncExternalStore(
    subscribeRepairConsent,
    () => getRepairConsent(uniqueId),
    () => getRepairConsent(uniqueId),
  );
  const { featureNeeds, servicesFromConfig, consent, ftp, telnet, includeStreamStart } = options;
  const result = useMemo(
    () =>
      deriveConnectionHelp(
        {
          connectionHelp,
          connection,
          savedDevices: savedDevices.devices,
          selectedHost: getC64APIConfigSnapshot().deviceHost ?? null,
          platform: resolveConnectionHelpPlatform(getPlatform()),
          phoneNetwork,
          wifiSettingsAvailable,
          consent: uniqueId ? storedConsent : undefined,
          options: { featureNeeds, servicesFromConfig, consent, ftp, telnet, includeStreamStart },
        },
        variant.appId,
      ),
    [
      connectionHelp,
      connection,
      phoneNetwork,
      wifiSettingsAvailable,
      savedDevices,
      uniqueId,
      storedConsent,
      featureNeeds,
      servicesFromConfig,
      consent,
      ftp,
      telnet,
      includeStreamStart,
    ],
  );
  const { id } = result.diagnosis;
  const likelyKey = result.diagnosis.likely.join(",");
  useEffect(() => {
    noteDiagnosis({ id, likely: likelyKey ? (likelyKey.split(",") as SituationId[]) : [] });
  }, [id, likelyKey]);
  return result;
}
