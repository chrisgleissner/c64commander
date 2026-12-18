/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { buildBaseUrlFromDeviceHost, updateC64APIConfig, type DeviceInfo } from "@/lib/c64api";
import {
  declineDemoMode,
  discoverConnection,
  probeDeviceReachability,
  type DiscoveryTrigger,
} from "@/lib/connection/connectionManager";
import { isUltimateProduct } from "@/lib/deviceDiscovery/ultimateProduct";
import { normalizeConfiguredHost } from "@/lib/connection/hostEdit";
import type { ProbeInfoResult } from "@/lib/connection/probeInfo";
import { isUntouchedBootstrapDefault } from "@/lib/home/offlineArrangement";
import { addLog } from "@/lib/logging";
import { getCachedPassword, getPasswordForDevice } from "@/lib/secureStorage";
import { splitSavedDeviceHostAndHttpPort } from "@/lib/savedDevices/host";
import {
  deviceInfoMachineIdentity,
  isSameMachine,
  machineIdentityKey,
  savedEntryMachineIdentity,
} from "@/lib/savedDevices/machineIdentity";
import {
  addSavedDevice,
  createSavedDeviceId,
  getSavedDevicesSnapshot,
  getSelectedSavedDevice,
  resolveCanonicalProductFamilyCode,
  updateSavedDevice,
  type SavedDevice,
} from "@/lib/savedDevices/store";

export type HostSaveOptions = {
  /** Keep the selected device as it is and save the address as another one. The caller then switches to `deviceId`. */
  asNewDevice?: boolean;
  /** The address was typed in the Demo Mode offer: saving it turns the simulated device down. */
  dismissInterstitial?: boolean;
  trigger?: DiscoveryTrigger;
  /** Aborted when the person who typed the address no longer wants it: nothing is saved after that. */
  signal?: AbortSignal;
};

/**
 * What came of checking a typed address. Only "saved" and "needs-password" change anything: a C64 is there, its
 * address is saved and, unless `switchRequired`, the app is already connecting to it. "no-answer" and
 * "not-a-c64" leave every saved device, the stored address and the connection exactly as they were.
 */
export type HostSaveOutcome =
  | { status: "saved" | "needs-password"; host: string; deviceId: string; switchRequired: boolean }
  | { status: "no-answer" | "refused" | "not-a-c64" | "busy" | "cancelled"; host: string };

const HOST_CHECK_TIMEOUT_MS = 4_000;
const HOST_CHECK_DEADLINE_MS = HOST_CHECK_TIMEOUT_MS + 2_000;
const DEFAULT_FTP_PORT = 21;
const DEFAULT_TELNET_PORT = 23;

const verdictOf = (
  probe: ProbeInfoResult,
): "c64" | "needs-password" | "not-a-c64" | "busy" | "refused" | "no-answer" => {
  if (probe.ok) return isUltimateProduct(probe.deviceInfo?.product) ? "c64" : "not-a-c64";
  if (probe.authRequired || probe.restOutcome === "auth") return "needs-password";
  if (probe.restOutcome === "not-ultimate") return "not-a-c64";
  if (probe.restOutcome === "http-error") return "busy";
  if (probe.restOutcome === "refused") return "refused";
  return "no-answer";
};

const probeWithinDeadline = async (
  deviceHost: string,
  password: string | null,
  signal?: AbortSignal,
): Promise<ProbeInfoResult | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const ended = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), HOST_CHECK_DEADLINE_MS);
    onAbort = () => resolve(null);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([
      probeDeviceReachability({ deviceHost, password, timeoutMs: HOST_CHECK_TIMEOUT_MS, signal }),
      ended,
    ]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
};

/**
 * An address is probed without credentials, so a mistyped address never receives a saved password. Only an address
 * that asks for one, while the selected device is the one being moved, is asked again with that device's password.
 */
const probeAddress = async (host: string, options: HostSaveOptions): Promise<ProbeInfoResult | null> => {
  const probe = await probeWithinDeadline(host, null, options.signal);
  if (!probe || options.asNewDevice || verdictOf(probe) !== "needs-password") return probe;
  const selected = getSelectedSavedDevice();
  const password = selected ? await getPasswordForDevice(selected.id) : null;
  if (!password || options.signal?.aborted) return probe;
  return probeWithinDeadline(host, password, options.signal);
};

const identityOf = (answer: DeviceInfo) => ({
  lastKnownProduct: resolveCanonicalProductFamilyCode(answer.product),
  lastKnownHostname: answer.hostname?.trim() || null,
  lastKnownUniqueId: answer.unique_id?.trim() || null,
});

const addressOf = (host: string, httpPort: number) => `${host.toLowerCase()}:${httpPort}`;

const findDeviceAt = (host: string): SavedDevice | null => {
  const wanted = splitSavedDeviceHostAndHttpPort(host);
  return (
    getSavedDevicesSnapshot().devices.find(
      (device) => addressOf(device.host, device.httpPort) === addressOf(wanted.host, wanted.httpPort),
    ) ?? null
  );
};

const findDeviceOfMachine = (answer: DeviceInfo): SavedDevice | null => {
  const snapshot = getSavedDevicesSnapshot();
  const machine = deviceInfoMachineIdentity(answer);
  return (
    snapshot.devices.find((device) => isSameMachine(machine, savedEntryMachineIdentity(snapshot, device.id))) ?? null
  );
};

/**
 * The saved entry a typed address belongs to. An entry that already has the address wins unless it is known to be
 * another machine, and nothing is moved. Otherwise the entry of this machine is moved to the address.
 */
const reuseSavedDevice = (host: string, answer: DeviceInfo | null): string | null => {
  const atAddress = findDeviceAt(host);
  if (atAddress && !isDifferentKnownMachine(atAddress, answer)) return atAddress.id;
  const ofMachine = answer ? findDeviceOfMachine(answer) : null;
  if (ofMachine && answer) {
    const { host: bareHost, httpPort } = splitSavedDeviceHostAndHttpPort(host);
    updateSavedDevice(ofMachine.id, { host: bareHost, httpPort });
    updateSavedDevice(ofMachine.id, identityOf(answer));
    return ofMachine.id;
  }
  return null;
};

const isDifferentKnownMachine = (selected: SavedDevice, answer: DeviceInfo | null): boolean => {
  if (!answer) return false;
  const snapshot = getSavedDevicesSnapshot();
  const answering = deviceInfoMachineIdentity(answer);
  const saved = savedEntryMachineIdentity(snapshot, selected.id);
  return Boolean(machineIdentityKey(answering) && machineIdentityKey(saved) && !isSameMachine(answering, saved));
};

const addAsNewDevice = (host: string, answer: DeviceInfo | null): string => {
  const { host: bareHost, httpPort } = splitSavedDeviceHostAndHttpPort(host);
  const identity = answer
    ? identityOf(answer)
    : { lastKnownProduct: null, lastKnownHostname: null, lastKnownUniqueId: null };
  const id = createSavedDeviceId();
  addSavedDevice({
    id,
    name: "",
    host: bareHost,
    type: identity.lastKnownProduct ?? "",
    typeSource: "INFERRED",
    httpPort,
    ftpPort: DEFAULT_FTP_PORT,
    telnetPort: DEFAULT_TELNET_PORT,
    ...identity,
    hasPassword: false,
  });
  return id;
};

const saveOverSelected = (selected: SavedDevice, host: string, answer: DeviceInfo | null, options: HostSaveOptions) => {
  updateC64APIConfig(buildBaseUrlFromDeviceHost(host), getCachedPassword() ?? undefined, host);
  // A new address clears the stored identity, so what the answering device reported is written after it.
  if (answer) updateSavedDevice(selected.id, identityOf(answer));
  const trigger = options.trigger ?? "settings";
  if (options.dismissInterstitial) void declineDemoMode({ retry: trigger });
  else void discoverConnection(trigger);
};

/**
 * Saves an address a C64 has already answered at. `answer` is null when it only asked for a password. A C64 that is
 * another machine than the connected selected device, or any C64 with `asNewDevice`, is saved as its own entry and
 * the caller switches to the returned `deviceId`; otherwise the selected device is updated in place.
 */
export const saveAnsweredHost = (
  host: string,
  answer: DeviceInfo | null,
  options: HostSaveOptions = {},
): Extract<HostSaveOutcome, { deviceId: string }> => {
  const selected = getSelectedSavedDevice();
  if (!selected) throw new Error(`Cannot save ${host}: no saved device is selected`);
  const status = answer ? "saved" : "needs-password";
  const wanted = splitSavedDeviceHostAndHttpPort(host);
  const selectedIsAtHost = addressOf(selected.host, selected.httpPort) === addressOf(wanted.host, wanted.httpPort);
  const sameMachineAsSelected =
    answer !== null &&
    isSameMachine(deviceInfoMachineIdentity(answer), savedEntryMachineIdentity(getSavedDevicesSnapshot(), selected.id));
  // The probe used the selected device's password: a password request means another machine or a changed password.
  const keepsConnectedDevice =
    Boolean(selected.lastSuccessfulConnectionAt) && (answer === null || isDifferentKnownMachine(selected, answer));

  if (
    (options.asNewDevice || keepsConnectedDevice) &&
    !selectedIsAtHost &&
    !sameMachineAsSelected &&
    !isUntouchedBootstrapDefault(selected)
  ) {
    const deviceId = reuseSavedDevice(host, answer) ?? addAsNewDevice(host, answer);
    if (deviceId !== selected.id) return { status, host, deviceId, switchRequired: true };
  }
  saveOverSelected(selected, host, answer, options);
  return { status, host, deviceId: selected.id, switchRequired: false };
};

let pending: Promise<unknown> = Promise.resolve();

/** Checks run one after another, so two typed addresses are never probed and saved at once. */
const runOneAtATime = <T>(task: () => Promise<T>): Promise<T> => {
  const result = pending.then(task);
  // The caller gets a failure through `result`; this only keeps the queue moving.
  pending = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
};

/**
 * Asks the typed address whether a C64 answers and saves it only if one does. Nothing is stored for the probe:
 * the saved device, the stored address and the running connection stay as they were until the answer is in.
 */
export const checkAndSaveHost = (
  input: string,
  fallbackHost: string,
  options: HostSaveOptions = {},
): Promise<HostSaveOutcome> =>
  runOneAtATime(async () => {
    const host = normalizeConfiguredHost(input, fallbackHost);
    if (options.signal?.aborted) return { status: "cancelled" as const, host };
    const probe = await probeAddress(host, options);
    if (options.signal?.aborted) return { status: "cancelled" as const, host };
    if (!probe) {
      addLog("warn", "Checking the typed address did not finish in time", { host, deadlineMs: HOST_CHECK_DEADLINE_MS });
      return { status: "no-answer", host };
    }
    const verdict = verdictOf(probe);
    if (verdict !== "c64" && verdict !== "needs-password") return { status: verdict, host };
    return saveAnsweredHost(host, verdict === "c64" ? probe.deviceInfo : null, options);
  });
