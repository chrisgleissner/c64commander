/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { buildBaseUrlFromDeviceHost, getC64APIConfigSnapshot, updateC64APIConfig, type DeviceInfo } from "@/lib/c64api";
import { searchUntilAborted } from "@/lib/connection/searchEndedOnAbort";
import {
  declineDemoMode,
  discoverConnection,
  probeDeviceReachability,
  type DiscoveryTrigger,
} from "@/lib/connection/connectionManager";
import { getDeviceDiscoveryState } from "@/lib/deviceDiscovery/discoveryManager";
import { isUltimateProduct } from "@/lib/deviceDiscovery/ultimateProduct";
import { normalizeConfiguredHost } from "@/lib/connection/hostEdit";
import type { ProbeInfoResult } from "@/lib/connection/probeInfo";
import { isUntouchedBootstrapDefault } from "@/lib/home/offlineArrangement";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { getPasswordForDevice } from "@/lib/secureStorage";
import { splitSavedDeviceHostAndHttpPort } from "@/lib/savedDevices/host";
import {
  deviceInfoMachineIdentity,
  isSameMachine,
  machineIdentityKey,
  savedEntryMachineIdentity,
  type MachineIdentity,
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
  readPassword: () => Promise<string | null>,
  isStale: () => boolean,
  signal?: AbortSignal,
): Promise<ProbeInfoResult | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let over = false;
  const ended = new Promise<null>((resolve) => {
    const end = () => {
      over = true;
      resolve(null);
    };
    timer = setTimeout(end, HOST_CHECK_DEADLINE_MS);
    onAbort = end;
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([
      readPassword().then((password) =>
        over || isStale()
          ? null
          : probeDeviceReachability({
              deviceHost,
              password,
              timeoutMs: HOST_CHECK_TIMEOUT_MS,
              signal,
              privateAnswer: true,
            }),
      ),
      ended,
    ]);
  } finally {
    over = true;
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
};

const bareName = (value: string) =>
  splitSavedDeviceHostAndHttpPort(value)
    .host.toLowerCase()
    .replace(/\.local$/, "");

/**
 * Whether the typed address is already tied to the C64 the selected entry stands for: the entry has this address,
 * its recorded hostname is the typed name, or a search found the same machine there. Only then may the entry's
 * saved password go with the check; any other address that asks for one is answered with the password prompt.
 */
const isTiedToSelected = (selected: SavedDevice, host: string): boolean => {
  const wanted = splitSavedDeviceHostAndHttpPort(host);
  const snapshot = getSavedDevicesSnapshot();
  const identity = savedEntryMachineIdentity(snapshot, selected.id);
  if (addressOf(selected.host, selected.httpPort) === addressOf(wanted.host, wanted.httpPort)) {
    return !findDevicesAt(host).some((other) =>
      isOtherKnownMachine(identity, savedEntryMachineIdentity(snapshot, other.id)),
    );
  }
  if (wanted.httpPort !== selected.httpPort) return false;
  if (identity.hostname && bareName(identity.hostname) === bareName(host)) return true;
  return getDeviceDiscoveryState().candidates.some(
    (candidate) =>
      candidate.httpPort === wanted.httpPort &&
      isSameMachine(candidate, identity) &&
      [candidate.address, candidate.host, ...(candidate.addresses ?? [])].some(
        (address) => address && bareName(address) === bareName(host),
      ),
  );
};

const isOtherKnownMachine = (first: MachineIdentity, second: MachineIdentity): boolean =>
  Boolean(machineIdentityKey(first) && machineIdentityKey(second) && !isSameMachine(first, second));

const identityOf = (answer: DeviceInfo) => ({
  lastKnownProduct: resolveCanonicalProductFamilyCode(answer.product),
  lastKnownHostname: answer.hostname?.trim() || null,
  lastKnownUniqueId: answer.unique_id?.trim() || null,
});

const addressOf = (host: string, httpPort: number) => `${host.toLowerCase()}:${httpPort}`;

const findDevicesAt = (host: string): SavedDevice[] => {
  const wanted = splitSavedDeviceHostAndHttpPort(host);
  return getSavedDevicesSnapshot().devices.filter(
    (device) => addressOf(device.host, device.httpPort) === addressOf(wanted.host, wanted.httpPort),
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
 * The saved entry a typed address belongs to. Among the entries that have the address, one known to be this machine
 * wins; a single entry whose machine is not known is used; several that cannot be told apart are ambiguous, and an
 * entry known to be another machine is never used. Without an entry at the address, the entry of this machine is
 * moved to it. Null means a new entry is needed.
 */
const reuseSavedDevice = (host: string, answer: DeviceInfo | null): string | null => {
  const snapshot = getSavedDevicesSnapshot();
  const machine = answer ? deviceInfoMachineIdentity(answer) : null;
  const atAddress = findDevicesAt(host).filter((device) => !isDifferentKnownMachine(device, answer));
  const sameMachine = machine
    ? atAddress.find((device) => isSameMachine(machine, savedEntryMachineIdentity(snapshot, device.id)))
    : undefined;
  if (sameMachine) return sameMachine.id;
  if (atAddress.length === 1) return atAddress[0].id;
  if (atAddress.length > 1) return null;
  const ofMachine = answer ? findDeviceOfMachine(answer) : null;
  if (ofMachine && answer) {
    const { host: bareHost, httpPort } = splitSavedDeviceHostAndHttpPort(host);
    updateSavedDevice(ofMachine.id, { host: bareHost, httpPort });
    updateSavedDevice(ofMachine.id, identityOf(answer));
    return ofMachine.id;
  }
  return null;
};

const isDifferentKnownMachine = (selected: SavedDevice, answer: DeviceInfo | null): boolean =>
  answer !== null &&
  isOtherKnownMachine(
    deviceInfoMachineIdentity(answer),
    savedEntryMachineIdentity(getSavedDevicesSnapshot(), selected.id),
  );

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
  updateC64APIConfig(buildBaseUrlFromDeviceHost(host), getC64APIConfigSnapshot().password, host, {
    keepStoredPassword: true,
  });
  // A new address clears the stored identity, so what the answering device reported is written after it.
  if (answer) updateSavedDevice(selected.id, identityOf(answer));
  const trigger = options.trigger ?? "settings";
  const search = () =>
    options.dismissInterstitial ? declineDemoMode({ retry: trigger }) : discoverConnection(trigger);
  searchUntilAborted(options.signal, search).catch((error: unknown) =>
    addLog("warn", "The connection search after a typed address failed", buildErrorLogDetails(error as Error)),
  );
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
  const identityConflict = isDifferentKnownMachine(selected, answer);
  const keepsConfiguredDevice =
    Boolean(selected.lastSuccessfulConnectionAt || selected.hasPassword) && (answer === null || identityConflict);

  if (
    ((selectedIsAtHost && identityConflict) || ((options.asNewDevice || keepsConfiguredDevice) && !selectedIsAtHost)) &&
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
): Promise<HostSaveOutcome> => {
  const submittedFor = getSelectedSavedDevice();
  const revisionOf = (device: SavedDevice | null) =>
    device ? [device.id, device.host, device.httpPort].join("|") : null;
  const submittedRevision = revisionOf(submittedFor);
  return runOneAtATime(async () => {
    const host = normalizeConfiguredHost(input, fallbackHost);
    const selectionChanged = () => revisionOf(getSelectedSavedDevice()) !== submittedRevision;
    if (options.signal?.aborted || selectionChanged()) return { status: "cancelled" as const, host };
    const readPassword = async () =>
      submittedFor && !options.asNewDevice && isTiedToSelected(submittedFor, host)
        ? getPasswordForDevice(submittedFor.id)
        : null;
    const probe = await probeWithinDeadline(host, readPassword, selectionChanged, options.signal);
    if (options.signal?.aborted || selectionChanged()) return { status: "cancelled" as const, host };
    if (!probe) {
      addLog("warn", "Checking the typed address did not finish in time", { host, deadlineMs: HOST_CHECK_DEADLINE_MS });
      return { status: "no-answer", host };
    }
    const verdict = verdictOf(probe);
    if (verdict !== "c64" && verdict !== "needs-password") return { status: verdict, host };
    return saveAnsweredHost(host, verdict === "c64" ? probe.deviceInfo : null, options);
  });
};
