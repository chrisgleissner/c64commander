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
} from "@/lib/connection/connectionDoctor";
import { getDoctorCopy, type DoctorCopy } from "@/lib/connection/connectionDoctorCopy";
import { buildConnectionFacts, deviceFamilyFromProduct, noteDiagnosis } from "@/lib/connection/connectionFacts";
import { getDoctorState, getProbeRecord, subscribeDoctorState, type DoctorState } from "@/lib/connection/doctorState";
import { getPhoneNetworkTransport } from "@/lib/connection/networkStatusWatch";
import type { ConnectionSnapshot } from "@/lib/connection/connectionManager";
import { getPlatform } from "@/lib/native/platform";

export type ConnectionDoctorOptions = Pick<
  ConnectionFacts,
  "featureNeeds" | "servicesFromConfig" | "consent" | "ftp" | "telnet"
> & {
  /** Only the Live View card reads stream start failures; elsewhere a stale one must not hijack the card. */
  includeStreamStart?: boolean;
};

export type ConnectionDoctorResult = {
  facts: ConnectionFacts;
  diagnosis: ConnectionDiagnosis;
  copy: DoctorCopy;
};

export const resolveDoctorPlatform = (platform: string): ConnectionFacts["platform"] =>
  platform === "android" || platform === "ios" ? platform : "web";

type DoctorInputs = {
  doctor: DoctorState;
  connection: Pick<ConnectionSnapshot, "state" | "deviceInfo">;
  savedDevices: Parameters<typeof buildConnectionFacts>[0]["savedDevices"];
  selectedHost: string | null;
  platform: ConnectionFacts["platform"];
  phoneNetwork: ConnectionFacts["phoneNetwork"];
  options: ConnectionDoctorOptions;
};

/** Pure, so the wiring between the stores and the classifier is tested without rendering. */
export const deriveConnectionDoctor = (inputs: DoctorInputs, variantId: string): ConnectionDoctorResult => {
  const attemptedHost = inputs.doctor.manualHost ?? inputs.selectedHost ?? undefined;
  const record = getProbeRecord(attemptedHost);
  const connected = inputs.connection.state === "REAL_CONNECTED" && !inputs.doctor.manualHost;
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
    discovery: inputs.doctor.discovery,
    product,
    servicesFromConfig: inputs.options.servicesFromConfig,
    consent: inputs.options.consent,
    featureNeeds: inputs.options.featureNeeds,
    ftp: inputs.options.ftp,
    telnet: inputs.options.telnet,
    streamStartError: inputs.options.includeStreamStart ? inputs.doctor.streamStartError : undefined,
    routeError: inputs.doctor.routeError,
  });
  const diagnosis = diagnoseConnection(facts);
  const copy = getDoctorCopy(diagnosis.id, {
    variant: variantId,
    platform: inputs.platform,
    family: product ? deviceFamilyFromProduct(product) : undefined,
    address: attemptedHost,
  });
  return { facts, diagnosis, copy };
};

export function useConnectionDoctor(options: ConnectionDoctorOptions = {}): ConnectionDoctorResult {
  const doctor = useSyncExternalStore(subscribeDoctorState, getDoctorState, getDoctorState);
  const connection = useConnectionProbeState();
  const savedDevices = useSavedDevices();
  const { featureNeeds, servicesFromConfig, consent, ftp, telnet, includeStreamStart } = options;
  const result = useMemo(
    () =>
      deriveConnectionDoctor(
        {
          doctor,
          connection,
          savedDevices: savedDevices.devices,
          selectedHost: getC64APIConfigSnapshot().deviceHost ?? null,
          platform: resolveDoctorPlatform(getPlatform()),
          phoneNetwork: getPhoneNetworkTransport(),
          options: { featureNeeds, servicesFromConfig, consent, ftp, telnet, includeStreamStart },
        },
        variant.appId,
      ),
    [doctor, connection, savedDevices, featureNeeds, servicesFromConfig, consent, ftp, telnet, includeStreamStart],
  );
  const { id } = result.diagnosis;
  const likelyKey = result.diagnosis.likely.join(",");
  useEffect(() => {
    noteDiagnosis({ id, likely: likelyKey ? (likelyKey.split(",") as SituationId[]) : [] });
  }, [id, likelyKey]);
  return result;
}
