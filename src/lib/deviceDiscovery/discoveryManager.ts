/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { isUltimateProduct } from "@/lib/deviceDiscovery/ultimateProduct";
import { thisAppConnectionSurfaceCopy } from "@/lib/connection/connectionSurfaceCopy";
import { DeviceDiscovery, type NativeDeviceDiscoveryCandidate } from "@/lib/native/deviceDiscovery";
import { boundedStep } from "@/lib/connection/boundedStep";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { C64API, type DeviceInfo } from "@/lib/c64api";
import { assertDeviceTrafficAllowed } from "@/lib/appMode/deviceTrafficGate";
import {
  buildBaseUrlFromDeviceHost,
  buildDeviceHostWithHttpPort,
  getDeviceHostHttpPort,
  stripPortFromDeviceHost,
} from "@/lib/c64api/hostConfig";
import { stripSavedDeviceHttpPort } from "@/lib/savedDevices/host";
import {
  deviceInfoMachineIdentity,
  isSameMachine,
  machineIdentityKey,
  savedEntryMachineIdentity,
} from "@/lib/savedDevices/machineIdentity";
import {
  addSavedDevice,
  type DeviceSwitchSummary,
  type SavedDevice,
  getSavedDevicesSnapshot,
  resolveCanonicalProductFamilyCode,
  selectSavedDevice,
  updateSavedDevice,
} from "@/lib/savedDevices/store";
import {
  type DeviceDiscoveryCandidate,
  type DeviceDiscoveryResult,
  type DeviceDiscoveryState,
  type DeviceDiscoveryTrigger,
  type PersistedDiscoveredDevice,
  isAutomaticDiscoveryTrigger,
} from "@/lib/deviceDiscovery/types";

const DEFAULT_TIMEOUT_MS = 8000;
const NATIVE_SCAN_GRACE_MS = 5000;
const DEFAULT_CONNECT_TIMEOUT_MS = 650;
const DEFAULT_MAX_CONCURRENCY = 24;
const DEFAULT_HTTP_PORT = 80;
const DEFAULT_FTP_PORT = 21;
const DEFAULT_TELNET_PORT = 23;
const PRODUCT_HOST_CANDIDATES = [
  "c64u",
  "u64",
  "Ultimate",
  "Ultimate-II",
  "Ultimate-IIp",
  "Ultimate-IIpL",
  "Ultimate-64",
  "Ultimate-64-Elite",
  "Ultimate-64-II",
];

let state: DeviceDiscoveryState = Object.freeze({
  phase: "idle",
  trigger: null,
  startedAt: null,
  completedAt: null,
  candidates: [],
  scannedHosts: 0,
  elapsedMs: null,
  error: null,
  unsupported: false,
  acknowledged: false,
});
let activeDiscovery: Promise<DeviceDiscoveryResult> | null = null;
let activeSilentScan: Promise<Awaited<ReturnType<typeof scanAndResolveCandidates>>> | null = null;
let silentScanFound: DeviceDiscoveryCandidate[] = [];
let silentScanListener: ((candidates: DeviceDiscoveryCandidate[]) => void) | null = null;
let scanEpoch = 0;
let currentSequence: number | null = null;
let dismissal: { sequence: number; candidateIds: ReadonlySet<string> } | null = null;
let carriedDismissalIds: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((listener) => listener());

let heldBackForOffer = false;

const setState = (patch: Partial<DeviceDiscoveryState>) => {
  if (patch.acknowledged === false) heldBackForOffer = false;
  state = Object.freeze({ ...state, ...patch });
  emit();
};

/** A search is running, started by someone: a caller starting another one joins it. */
export const isDeviceDiscoveryRunning = () => activeDiscovery !== null || activeSilentScan !== null;

export const subscribeDeviceDiscovery = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const getDeviceDiscoveryState = () => state;

/**
 * Forget the scan in flight and any result it left: a scan that started before the person chose SID Player
 * may still be running natively, and its late result must not come back as a question about a machine.
 */
export const discardDeviceDiscovery = (): void => {
  scanEpoch += 1;
  activeDiscovery = null;
  currentSequence = null;
  dismissal = null;
  carriedDismissalIds = null;
  setState({
    phase: "idle",
    trigger: null,
    startedAt: null,
    completedAt: null,
    candidates: [],
    scannedHosts: 0,
    elapsedMs: null,
    error: null,
    unsupported: false,
    acknowledged: false,
  });
};

/**
 * Ends a search the user started, such as one from the connection wizard, and keeps one the app started by itself:
 * the startup or resume result may hold a choice nobody has made yet.
 */
export const discardUserStartedDeviceDiscovery = (): void => {
  if (isAutomaticDiscoveryTrigger(state.trigger)) return;
  discardDeviceDiscovery();
};

export const resetDeviceDiscoveryStateForTests = () => {
  activeDiscovery = null;
  currentSequence = null;
  dismissal = null;
  carriedDismissalIds = null;
  activeSilentScan = null;
  silentScanFound = [];
  silentScanListener = null;
  state = Object.freeze({
    phase: "idle",
    trigger: null,
    startedAt: null,
    completedAt: null,
    candidates: [],
    scannedHosts: 0,
    elapsedMs: null,
    error: null,
    unsupported: false,
    acknowledged: false,
  });
  emit();
};

/**
 * HARD19-028: mark the current completed discovery result as dismissed by the
 * user (the "Not now" / Open Settings actions on the startup/resume picker).
 * Until this is called, `hasAutomaticDiscoveryResultsAwaitingSelection`-style
 * gates keep every automatic reconnection path suspended so a pending pick is
 * not churned; once acknowledged, background reconnection resumes for this
 * result set. A fresh scan clears the flag, so a genuinely new result re-arms
 * the picker.
 */
export const acknowledgeDeviceDiscoveryResults = () => {
  heldBackForOffer = false;
  if (state.phase !== "complete" && state.phase !== "scanning") return;
  if (state.acknowledged) return;
  if (currentSequence !== null) {
    dismissal = { sequence: currentSequence, candidateIds: new Set(state.candidates.map((candidate) => candidate.id)) };
  }
  carriedDismissalIds = null;
  setState({ acknowledged: true });
};

/** Keeps a result from the picker while an offer about the selected C64 is shown; the user has not dismissed it. */
export const holdBackDeviceDiscoveryResults = () => {
  if (state.phase !== "complete" && state.phase !== "scanning") return;
  if (state.acknowledged) return;
  setState({ acknowledged: true });
  heldBackForOffer = true;
};

/** Shows a held back result again. A result the user dismissed stays dismissed. */
export const reopenDeviceDiscoveryResults = () => {
  if (heldBackForOffer && state.phase === "complete" && state.acknowledged) setState({ acknowledged: false });
};

/** A dismissal holds while later scans of the same sequence show nothing the user has not already dismissed. */
const stillDismissed = (candidates: DeviceDiscoveryCandidate[]) =>
  state.acknowledged &&
  (carriedDismissalIds === null || candidates.every((candidate) => carriedDismissalIds?.has(candidate.id)));

const normalizeToken = (value: string | null | undefined) => value?.trim().toLowerCase() ?? "";

// A user-set unique id can repeat across devices, so it identifies a candidate only together with the hostname.
const candidateKey = (candidate: {
  address: string;
  hostname?: string | null;
  product?: string | null;
  uniqueId?: string | null;
}) => {
  if (machineIdentityKey(candidate)) {
    return `id:${normalizeToken(candidate.uniqueId)}@${normalizeToken(candidate.hostname)}`;
  }
  const hostname = normalizeToken(candidate.hostname);
  const product = normalizeToken(candidate.product);
  if (hostname && product) return `host-product:${hostname}:${product}`;
  return `address:${normalizeToken(candidate.address)}`;
};

const candidateAddresses = (candidate: { address: string; addresses?: string[] }) =>
  Array.from(new Set([candidate.address, ...(candidate.addresses ?? [])].map((value) => value.trim()).filter(Boolean)));

type SavedDeviceMatchInput = Pick<NativeDeviceDiscoveryCandidate, "address" | "addresses"> & {
  host?: string | null;
  hostname?: string | null;
  uniqueId?: string | null;
};

const findSavedDeviceId = (candidate: SavedDeviceMatchInput) => {
  const savedDevices = getSavedDevicesSnapshot();
  const identityMatch = savedDevices.devices.find((device) =>
    isSameMachine(savedEntryMachineIdentity(savedDevices, device.id), candidate),
  );
  if (identityMatch) return identityMatch.id;
  // A known, different unique id rules a saved entry out, whatever its name or address says.
  const candidateId = normalizeToken(candidate.uniqueId);
  const unexcluded = savedDevices.devices.filter((device) => {
    const savedId = normalizeToken(savedEntryMachineIdentity(savedDevices, device.id).uniqueId);
    return !candidateId || !savedId || savedId === candidateId;
  });
  const hostname = normalizeToken(candidate.hostname);
  if (hostname) {
    const match = unexcluded.find(
      (device) => normalizeToken(device.lastKnownHostname) === hostname || normalizeToken(device.host) === hostname,
    );
    if (match) return match.id;
  }
  const addresses = new Set(candidateAddresses(candidate).map(normalizeToken));
  const host = normalizeToken(candidate.host);
  const match = unexcluded.find(
    (device) => addresses.has(normalizeToken(device.host)) || Boolean(host && normalizeToken(device.host) === host),
  );
  return match?.id ?? null;
};

const normalizeCandidate = (
  candidate: NativeDeviceDiscoveryCandidate,
  lastSeenAt: string,
): DeviceDiscoveryCandidate | null => {
  const requiresPassword = Boolean(candidate.requiresPassword);
  const product =
    candidate.product?.trim() ||
    (requiresPassword ? thisAppConnectionSurfaceCopy().passwordProtectedProduct : undefined);
  if (!product || !isUltimateProduct(product)) return null;
  const address = candidate.address.trim();
  if (!address) return null;
  const key = candidateKey(candidate);
  return {
    id: key,
    address,
    host: candidate.host?.trim() || null,
    httpPort: candidate.httpPort || DEFAULT_HTTP_PORT,
    source: Array.from(new Set(candidate.source.length ? candidate.source : ["lan-scan"])),
    product,
    firmwareVersion: candidate.firmwareVersion?.trim() || null,
    fpgaVersion: candidate.fpgaVersion?.trim() || null,
    coreVersion: candidate.coreVersion?.trim() || null,
    hostname: candidate.hostname?.trim() || null,
    uniqueId: candidate.uniqueId?.trim() || null,
    requiresPassword,
    addresses: candidateAddresses({ address, addresses: candidate.addresses }),
    alreadySavedDeviceId: findSavedDeviceId(candidate),
    confidence: "verified",
    lastSeenAt,
  };
};

export const rankDiscoveredCandidates = (candidates: DeviceDiscoveryCandidate[]) => {
  const savedDevices = getSavedDevicesSnapshot();
  const selected = savedDevices.devices.find((device) => device.id === savedDevices.selectedDeviceId) ?? null;
  return [...candidates].sort((left, right) => {
    const score = (candidate: DeviceDiscoveryCandidate) => {
      let value = 0;
      if (selected && candidate.alreadySavedDeviceId === selected.id) value += 1000;
      if (candidate.alreadySavedDeviceId) value += 500;
      if (candidate.uniqueId) value += 100;
      if (candidate.hostname) value += 50;
      if (candidate.source.includes("hostname")) value += 20;
      return value;
    };
    return score(right) - score(left) || left.address.localeCompare(right.address);
  });
};

// HARD27-020: a saved device on a non-default HTTP port has to be probed on THAT port,
// otherwise the rediscovery that exists to recover from an address change can never find
// it. Each entry is a `host:port` pair (bare host when the port is 80), which the native
// side parses back into a target; the port also widens the LAN sweep there.
const buildKnownHosts = () => {
  const savedDevices = getSavedDevicesSnapshot();
  const hosts = new Set<string>();
  for (const device of savedDevices.devices) {
    // A port written into the host string wins over the httpPort field, matching how the
    // runtime target is resolved at connection time.
    const embeddedPort = getDeviceHostHttpPort(device.host);
    const httpPort = embeddedPort === DEFAULT_HTTP_PORT ? device.httpPort : embeddedPort;
    // Both helpers substitute the default host for a blank input, so only non-blank
    // values are normalised — a device with no recorded hostname must add nothing.
    if (device.host.trim()) hosts.add(buildDeviceHostWithHttpPort(stripPortFromDeviceHost(device.host), httpPort));
    if (device.lastKnownHostname?.trim()) {
      hosts.add(buildDeviceHostWithHttpPort(stripPortFromDeviceHost(device.lastKnownHostname), httpPort));
    }
  }
  for (const host of PRODUCT_HOST_CANDIDATES) hosts.add(host);
  return Array.from(hosts);
};

const addDiscoveredCandidate = (
  candidates: Map<string, DeviceDiscoveryCandidate>,
  candidate: DeviceDiscoveryCandidate,
) => {
  const existing = candidates.get(candidate.id);
  if (!existing) {
    candidates.set(candidate.id, candidate);
    return;
  }
  candidates.set(candidate.id, {
    ...existing,
    source: Array.from(new Set([...existing.source, ...candidate.source])),
    addresses: Array.from(new Set([...candidateAddresses(existing), ...candidateAddresses(candidate)])),
  });
};

/**
 * The final result lists the C64s that were already on screen in the order they appeared, then any others by
 * rank. A row under the user's focus therefore never moves when the search ends.
 */
const keepShownOrder = (shown: DeviceDiscoveryCandidate[], final: DeviceDiscoveryCandidate[]) => {
  const position = new Map(shown.map((candidate, index) => [candidate.id, index]));
  return [...final].sort(
    (left, right) => (position.get(left.id) ?? shown.length) - (position.get(right.id) ?? shown.length),
  );
};

let scanSequence = 0;
const nextScanId = () => {
  scanSequence += 1;
  return `scan-${Date.now().toString(36)}-${scanSequence}`;
};

type DiscoveryScanOptions = {
  trigger: DeviceDiscoveryTrigger;
  /**
   * Scans that belong to one connection run share a sequence. A result the user dismissed is not offered again by a
   * later scan of the same sequence, such as the scan when the startup window ends, unless it holds a new C64.
   */
  sequence?: number;
  includeLanScan?: boolean;
  timeoutMs?: number;
};

type ScanReporting = {
  /** Called with every C64 found so far, in the order they answered, each time one more answers. */
  onCandidates: (candidates: DeviceDiscoveryCandidate[]) => void;
};

// Run the native scan and normalise/dedupe/rank its candidates WITHOUT touching the
// shared discovery store. Both the public (state-publishing) and silent code paths go
// through this so the two stay in lockstep.
const listenForFoundCandidates = async (
  scanId: string,
  onCandidates: (candidates: DeviceDiscoveryCandidate[]) => void,
) => {
  const found = new Map<string, DeviceDiscoveryCandidate>();
  try {
    return await DeviceDiscovery.addListener("candidateFound", (event) => {
      if (event.scanId !== scanId) return;
      const normalized = normalizeCandidate(event.candidate, new Date().toISOString());
      if (!normalized) return;
      addDiscoveredCandidate(found, normalized);
      onCandidates(Array.from(found.values()));
    });
  } catch (error) {
    addLog("warn", "Could not listen for devices found during the search; results arrive when it ends", {
      ...buildErrorLogDetails(error as Error),
    });
    return null;
  }
};

/** Not awaited by the search: a listener that cannot be removed must not hold the result back. */
const stopListening = async (listening: ReturnType<typeof listenForFoundCandidates>): Promise<void> => {
  try {
    await (await listening)?.remove();
  } catch (error) {
    addLog("warn", "Could not stop listening for devices found during the search", {
      ...buildErrorLogDetails(error as Error),
    });
  }
};

const scanAndResolveCandidates = async (
  options: DiscoveryScanOptions & ScanReporting,
): Promise<{ resolved: DeviceDiscoveryResult; lastSeenAt: string }> => {
  // Platform coverage for the native bridge:
  // - Android: real bounded LAN scan + known-host probing (DeviceDiscoveryPlugin.kt).
  // - iOS: native plugin resolves a graceful `unsupported` result (no LAN scan yet).
  // - Web: the registered web facade resolves `unsupported`.
  // So callers always get a well-formed result with `unsupported` set rather than a
  // rejected promise; no JS-side platform gate is needed here.
  assertDeviceTrafficAllowed("discovery", { trigger: options.trigger });
  const scanId = nextScanId();
  // Registered in the same turn as the scan starts, not before it: nothing answers within that turn, and the
  // native scan must not wait for the listener to be set up.
  const listening = listenForFoundCandidates(scanId, options.onCandidates);
  let result: Awaited<ReturnType<typeof DeviceDiscovery.discover>>;
  try {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    result = await boundedStep(
      "Searching the network",
      DeviceDiscovery.discover({
        knownHosts: buildKnownHosts(),
        includeLanScan: options.includeLanScan ?? true,
        timeoutMs,
        connectTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
        maxConcurrency: DEFAULT_MAX_CONCURRENCY,
        scanId,
      }),
      timeoutMs + NATIVE_SCAN_GRACE_MS,
    );
  } finally {
    void stopListening(listening);
  }
  const lastSeenAt = new Date().toISOString();
  const deduped = new Map<string, DeviceDiscoveryCandidate>();
  for (const nativeCandidate of result.candidates ?? []) {
    const normalized = normalizeCandidate(nativeCandidate, lastSeenAt);
    if (normalized) addDiscoveredCandidate(deduped, normalized);
  }
  const candidates = rankDiscoveredCandidates(Array.from(deduped.values()));
  return {
    lastSeenAt,
    resolved: {
      candidates,
      scannedHosts: result.scannedHosts ?? 0,
      elapsedMs: result.elapsedMs ?? 0,
      unsupported: Boolean(result.unsupported),
    },
  };
};

type ScanOutcome = Awaited<ReturnType<typeof scanAndResolveCandidates>>;

const startSilentScan = (options: DiscoveryScanOptions): Promise<ScanOutcome> => {
  silentScanFound = [];
  silentScanListener = null;
  const scan = scanAndResolveCandidates({
    ...options,
    onCandidates: (found) => {
      silentScanFound = found;
      silentScanListener?.(found);
    },
  });
  activeSilentScan = scan;
  const release = () => {
    if (activeSilentScan === scan) {
      activeSilentScan = null;
      silentScanListener = null;
    }
  };
  scan.then(release, release);
  return scan;
};

/** A visible search that takes over a silent scan shows what it has found so far and what it finds next. */
const followSilentScan = (
  scan: Promise<ScanOutcome>,
  onCandidates: (candidates: DeviceDiscoveryCandidate[]) => void,
): Promise<ScanOutcome> => {
  silentScanListener = onCandidates;
  if (silentScanFound.length > 0) onCandidates(silentScanFound);
  return scan;
};

const runSilentDiscovery = async (options: DiscoveryScanOptions): Promise<DeviceDiscoveryResult> => {
  try {
    const { resolved } = await (activeSilentScan ?? startSilentScan(options));
    addLog("info", "Silent device discovery completed", {
      trigger: options.trigger,
      candidates: resolved.candidates.length,
      scannedHosts: resolved.scannedHosts,
      unsupported: resolved.unsupported,
    });
    return resolved;
  } catch (error) {
    addLog(
      "warn",
      "Silent device discovery failed",
      buildErrorLogDetails(error as Error, { trigger: options.trigger }),
    );
    return { candidates: [], scannedHosts: 0, elapsedMs: 0, unsupported: false };
  }
};

export async function startDeviceDiscovery(
  options: DiscoveryScanOptions & {
    /**
     * Run the scan WITHOUT publishing to the shared discovery store or claiming the
     * single-flight slot. Used by the save-time IP-rescue scan so pressing Save can
     * never flip the Settings "Discover devices" UI into a scanning state the user
     * never initiated, nor adopt/derail a discovery the user actually started.
     */
    silent?: boolean;
  },
): Promise<DeviceDiscoveryResult> {
  if (options.silent) {
    // A silent search joins a scan already running, so the network is never scanned twice at once.
    return activeDiscovery ?? runSilentDiscovery(options);
  }

  if (activeDiscovery) return activeDiscovery;

  const startedAt = new Date().toISOString();
  const continuesDismissedSequence =
    state.acknowledged && options.sequence !== undefined && dismissal?.sequence === options.sequence;
  currentSequence = options.sequence ?? null;
  carriedDismissalIds = continuesDismissedSequence ? (dismissal?.candidateIds ?? null) : null;
  if (!continuesDismissedSequence) dismissal = null;
  setState({
    phase: "scanning",
    trigger: options.trigger,
    startedAt,
    completedAt: null,
    candidates: [],
    scannedHosts: 0,
    elapsedMs: null,
    error: null,
    unsupported: false,
    // A new scan supersedes any previously-dismissed result: re-arm the picker
    // gate so a genuinely new discovery is offered again (HARD19-028). A later scan of the same sequence keeps
    // the dismissal.
    acknowledged: continuesDismissedSequence,
  });

  const epoch = scanEpoch;
  const run: Promise<DeviceDiscoveryResult> = (async () => {
    try {
      // A visible search takes over a silent scan that is running instead of scanning the network again.
      const publishFound = (found: DeviceDiscoveryCandidate[]) => {
        if (epoch === scanEpoch && state.phase === "scanning") {
          setState({ candidates: found, acknowledged: stillDismissed(found) });
        }
      };
      const { resolved, lastSeenAt } = await (activeSilentScan
        ? followSilentScan(activeSilentScan, publishFound)
        : scanAndResolveCandidates({ ...options, onCandidates: publishFound }));
      if (epoch !== scanEpoch) {
        addLog("info", "Discarded a device discovery result that arrived after the scan was abandoned", {
          trigger: options.trigger,
        });
        return resolved;
      }
      setState({
        phase: "complete",
        completedAt: lastSeenAt,
        candidates: keepShownOrder(state.candidates, resolved.candidates),
        acknowledged: stillDismissed(resolved.candidates),
        scannedHosts: resolved.scannedHosts,
        elapsedMs: resolved.elapsedMs,
        unsupported: resolved.unsupported,
      });
      addLog("info", "Device discovery completed", {
        trigger: options.trigger,
        candidates: resolved.candidates.length,
        scannedHosts: resolved.scannedHosts,
        unsupported: resolved.unsupported,
      });
      return resolved;
    } catch (error) {
      if (epoch !== scanEpoch) return { candidates: [], scannedHosts: 0, elapsedMs: 0, unsupported: false };
      const message = (error as Error).message || "Device discovery failed";
      setState({
        phase: "error",
        completedAt: new Date().toISOString(),
        error: message,
      });
      addLog("warn", "Device discovery failed", buildErrorLogDetails(error as Error, { trigger: options.trigger }));
      return {
        candidates: [],
        scannedHosts: 0,
        elapsedMs: 0,
        unsupported: false,
      };
    } finally {
      if (epoch === scanEpoch) activeDiscovery = null;
    }
  })();
  activeDiscovery = run;

  return run;
}

const PASSWORD_IDENTITY_TIMEOUT_MS = 3000;

const readUniqueIdWithPassword = async (host: string, httpPort: number, password: string) => {
  const deviceHost = buildDeviceHostWithHttpPort(host, httpPort);
  try {
    const info = await new C64API(buildBaseUrlFromDeviceHost(deviceHost), password, deviceHost).getInfo({
      timeoutMs: PASSWORD_IDENTITY_TIMEOUT_MS,
    });
    return { info, uniqueId: info?.unique_id?.trim() || null };
  } catch (error) {
    addLog("warn", "Could not read the identity of a password-protected device", {
      deviceHost,
      error: error instanceof Error ? error.message : String(error),
    });
    return { info: null, uniqueId: null };
  }
};

/**
 * A password-protected Ultimate hides its unique id from discovery, so one device on Ethernet and
 * Wi-Fi is listed once per address. With the password in hand its identity is read before saving,
 * so it lands on the saved entry it already has instead of a second one; that entry's own address
 * is kept when it answers with the same id.
 */
export const resolveDiscoveredCandidateIdentity = async (
  candidate: DeviceDiscoveryCandidate,
  password?: string | null,
): Promise<DeviceDiscoveryCandidate> => {
  if (!candidate.requiresPassword || candidate.uniqueId || !password) return candidate;
  const { info, uniqueId } = await readUniqueIdWithPassword(candidate.address, candidate.httpPort, password);
  if (!info || !uniqueId) return candidate;
  const withIdentity = {
    ...candidate,
    uniqueId,
    hostname: info.hostname?.trim() || candidate.hostname,
    product: info.product?.trim() || candidate.product,
    firmwareVersion: info.firmware_version?.trim() || candidate.firmwareVersion,
  };
  const identified = { ...withIdentity, id: candidateKey(withIdentity) };
  const savedDeviceId = findSavedDeviceId(identified);
  const saved = getSavedDevicesSnapshot().devices.find((device) => device.id === savedDeviceId) ?? null;
  const savedHost = saved ? stripSavedDeviceHttpPort(saved.host) : null;
  const addresses = candidateAddresses(identified);
  if (saved && savedHost && !addresses.map(normalizeToken).includes(normalizeToken(savedHost))) {
    const savedAnswer = await readUniqueIdWithPassword(savedHost, saved.httpPort, password);
    if (isSameMachine(deviceInfoMachineIdentity(savedAnswer.info), identified)) addresses.push(savedHost);
  }
  return { ...identified, addresses, alreadySavedDeviceId: savedDeviceId };
};

/**
 * The candidate as the C64 that answered the follow-up check reports itself. A search result can be out of date: another
 * C64 may now hold the address, or the result may lack the identity a password-protected C64 hides. Where the answer
 * names a C64 other than the one found, the entry is saved and its password decided for the one that answered.
 */
export const candidateAsAnswered = (
  candidate: DeviceDiscoveryCandidate,
  info: DeviceInfo | null,
): DeviceDiscoveryCandidate => {
  const reported = deviceInfoMachineIdentity(info);
  if (!info || !machineIdentityKey(reported) || isSameMachine(reported, candidate)) return candidate;
  const identityWasHidden = !machineIdentityKey(candidate);
  const answered = {
    ...candidate,
    uniqueId: reported.uniqueId ?? null,
    hostname: reported.hostname ?? null,
    product: info.product?.trim() || candidate.product,
    firmwareVersion: info.firmware_version?.trim() || candidate.firmwareVersion,
    addresses: identityWasHidden ? candidate.addresses : [candidate.address],
  };
  return { ...answered, id: candidateKey(answered), alreadySavedDeviceId: findSavedDeviceId(answered) };
};

const isIpAddressLiteral = (host: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[");

const lastContactSucceeded = (summary: DeviceSwitchSummary | null) =>
  Boolean(summary?.lastProbeSucceededAt && summary.lastProbeSucceededAt >= (summary.lastProbeFailedAt ?? ""));

/**
 * An Ultimate on Ethernet and Wi-Fi answers on two addresses, and which one a scan reaches first
 * varies. The saved host is kept while it still reaches this device: an address while it answers, and
 * a name while the app's last contact through it succeeded (a never-reached placeholder is replaced).
 */
const choosePersistedHost = (
  device: SavedDevice,
  candidate: DeviceDiscoveryCandidate,
  summary: DeviceSwitchSummary | null,
) => {
  const savedHost = normalizeToken(stripSavedDeviceHttpPort(device.host));
  const answered = [candidate.host ?? "", ...candidateAddresses(candidate)].map(normalizeToken);
  if (answered.includes(savedHost)) return device.host;
  if (!isIpAddressLiteral(savedHost) && lastContactSucceeded(summary)) return device.host;
  return candidate.address;
};

export const persistDiscoveredDevice = (
  candidate: DeviceDiscoveryCandidate,
  options: { select?: boolean; passwordPresent?: boolean } = {},
): PersistedDiscoveredDevice => {
  const savedDevices = getSavedDevicesSnapshot();
  const product = resolveCanonicalProductFamilyCode(candidate.product);
  const matchesMachineIdentity = (device: SavedDevice) =>
    isSameMachine(savedEntryMachineIdentity(savedDevices, device.id), candidate);
  // HARD12-019: a known, different unique id rules a saved entry out, whatever its name, address or marker says.
  const candidateUid = normalizeToken(candidate.uniqueId);
  const hasOtherUniqueId = (device: SavedDevice) => {
    const savedUid = normalizeToken(savedEntryMachineIdentity(savedDevices, device.id).uniqueId);
    return Boolean(savedUid && candidateUid && savedUid !== candidateUid);
  };
  const eligible = savedDevices.devices.filter((device) => !hasOtherUniqueId(device));
  const hostnameOrHostMatch = (device: { lastKnownHostname?: string | null; host?: string }) =>
    normalizeToken(device.lastKnownHostname) === normalizeToken(candidate.hostname) ||
    normalizeToken(device.host) === normalizeToken(candidate.hostname);
  const existingId =
    eligible.find((device) => device.id === candidate.alreadySavedDeviceId)?.id ??
    (candidate.uniqueId ? (savedDevices.devices.find(matchesMachineIdentity)?.id ?? null) : null) ??
    (candidate.hostname ? (eligible.find(hostnameOrHostMatch)?.id ?? null) : null) ??
    (candidate.address
      ? (eligible.find((device) => normalizeToken(device.host) === normalizeToken(candidate.address))?.id ?? null)
      : null);
  const deviceId =
    existingId ??
    ((typeof crypto !== "undefined" && "randomUUID" in crypto && crypto.randomUUID()) ||
      `discovered-${Date.now().toString(36)}`);
  const existingDevice = existingId ? (savedDevices.devices.find((device) => device.id === existingId) ?? null) : null;
  const host = existingDevice
    ? choosePersistedHost(existingDevice, candidate, savedDevices.summaries[existingDevice.id] ?? null)
    : candidate.address;
  const httpPort =
    existingDevice && host === existingDevice.host ? existingDevice.httpPort : candidate.httpPort || DEFAULT_HTTP_PORT;

  // A password-protected C64 reports no unique id until the right password is used. A field the candidate lacks
  // keeps its stored value while the entry is known to be this machine: same address, or matched by id or identity.
  const identifiedEntry =
    existingDevice !== null &&
    (host === existingDevice.host ||
      existingDevice.id === candidate.alreadySavedDeviceId ||
      Boolean(candidate.uniqueId && matchesMachineIdentity(existingDevice)));
  const keepStored = <Value>(reported: Value | null, stored: Value | null | undefined) =>
    reported ?? (identifiedEntry ? (stored ?? null) : null);
  const identity = {
    lastKnownProduct: keepStored(product, existingDevice?.lastKnownProduct),
    lastKnownHostname: keepStored(candidate.hostname, existingDevice?.lastKnownHostname),
    lastKnownUniqueId: keepStored(candidate.uniqueId, existingDevice?.lastKnownUniqueId),
  };
  if (existingDevice) {
    updateSavedDevice(existingDevice.id, {
      host,
      httpPort,
      ...(options.passwordPresent ? { hasPassword: true } : {}),
    });
    // A new address clears the stored identity, so it is written after the address.
    updateSavedDevice(existingDevice.id, {
      ...identity,
      ...(existingDevice.typeSource === "USER" || !identity.lastKnownProduct
        ? {}
        : { type: identity.lastKnownProduct }),
    });
  } else {
    addSavedDevice({
      id: deviceId,
      name: "",
      host,
      type: product ?? "",
      typeSource: "INFERRED",
      httpPort,
      ftpPort: DEFAULT_FTP_PORT,
      telnetPort: DEFAULT_TELNET_PORT,
      ...identity,
      hasPassword: Boolean(options.passwordPresent),
    });
  }

  if (options.select) {
    selectSavedDevice(deviceId);
  }

  return {
    deviceId,
    created: existingDevice === null,
    host,
    httpPort,
    deviceHost: buildDeviceHostWithHttpPort(host, httpPort),
  };
};
