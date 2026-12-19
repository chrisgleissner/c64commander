/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { DeviceDiscovery } from "@/lib/native/deviceDiscovery";
import { getPlatform } from "@/lib/native/platform";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { C64API } from "@/lib/c64api";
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
  addDiscoveredCandidate,
  candidateAddresses,
  conflictingIdentity,
  candidateKey,
  findSavedDeviceId,
  keepPinnedCards,
  keepShownOrder,
  normalizeCandidate,
  normalizeToken,
  rankDiscoveredCandidates,
  unionOfCandidates,
} from "@/lib/deviceDiscovery/candidates";
import { pinnedCandidateIds } from "@/lib/deviceDiscovery/candidateInteraction";
import {
  type DeviceDiscoveryCandidate,
  type DeviceDiscoveryResult,
  type DeviceDiscoveryState,
  type DeviceDiscoveryTrigger,
  type PersistedDiscoveredDevice,
  isAutomaticDiscoveryTrigger,
} from "@/lib/deviceDiscovery/types";

export { rankDiscoveredCandidates };

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_CONNECT_TIMEOUT_MS = 650;
const DEFAULT_MAX_CONCURRENCY = 8;
const SWEEP_TIMEOUT_MS = 10_000;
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
  incomplete: false,
  acknowledged: false,
});
/** A search that asks only the saved addresses, the usual names and the ident broadcast is light; one that also asks every address is a sweep. */
type ScanScope = "light" | "sweep";

/**
 * What one visible search owns: its scope and the sweep that a request added to it. Only the search that holds the
 * record reads or clears it, so a search that was abandoned cannot take a request that belongs to a later one.
 */
type VisibleRun = {
  scope: ScanScope;
  sweepTimeoutMs: number | null;
  trigger: DeviceDiscoveryTrigger;
  startedByUser: boolean;
  /** A person asked for the sweep of a run that the app had started by itself. */
  sweepAddedByUser: boolean;
  sweepStarted: boolean;
};

let activeDiscovery: Promise<DeviceDiscoveryResult> | null = null;
let activeRun: VisibleRun | null = null;
let silentScan: OwnedScan | null = null;
let scanEpoch = 0;
let visibleScanId: string | null = null;
let currentSequence: number | null = null;
let dismissal: { sequence: number; candidateIds: ReadonlySet<string> } | null = null;
let carriedDismissalIds: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((listener) => listener());

const setState = (patch: Partial<DeviceDiscoveryState>) => {
  state = Object.freeze({ ...state, ...patch });
  emit();
};

export const subscribeDeviceDiscovery = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const getDeviceDiscoveryState = () => state;

const cancelNativeScan = (scanId: string | null) => {
  if (scanId === null || getPlatform() !== "android") return;
  DeviceDiscovery.cancelDiscovery({ scanId }).catch((error: unknown) => {
    addLog("warn", "Could not cancel a discarded device search", {
      scanId,
      ...buildErrorLogDetails(error as Error),
    });
  });
};

/**
 * Forget the scan in flight and any result it left: a scan that started before the person chose SID Player
 * may still be running natively, and its late result must not come back as a question about a machine.
 */
export const discardDeviceDiscovery = (): void => discardScans({ includeSilentScan: true });

const discardScans = ({ includeSilentScan }: { includeSilentScan: boolean }): void => {
  scanEpoch += 1;
  activeDiscovery = null;
  activeRun = null;
  cancelNativeScan(visibleScanId);
  visibleScanId = null;
  if (silentScan) silentScan.listener = null;
  if (includeSilentScan && silentScan) {
    silentScan.discarded = true;
    cancelNativeScan(silentScan.scanId);
    silentScan = null;
  }
  currentSequence = null;
  dismissal = null;
  carriedDismissalIds = null;
  setState({
    phase: "idle",
    scope: undefined,
    trigger: null,
    startedAt: null,
    completedAt: null,
    candidates: [],
    scannedHosts: 0,
    elapsedMs: null,
    error: null,
    unsupported: false,
    incomplete: false,
    acknowledged: false,
  });
};

/** Drops the sweep that a person added to a search the app started, and lets that search end as it was. */
const endSweepAddedByUser = (run: VisibleRun) => {
  if (!run.sweepAddedByUser) return;
  run.sweepAddedByUser = false;
  run.sweepTimeoutMs = null;
  run.scope = "light";
  if (run.sweepStarted) cancelNativeScan(visibleScanId);
  setState({ scope: "light", trigger: run.trigger });
};

/**
 * Ends a search the user started, such as one from the connection wizard. A search the app started by itself keeps
 * running, because its startup or resume result may hold a choice nobody has made yet; only the sweep that a
 * person added to it ends.
 */
export const discardUserStartedDeviceDiscovery = (): void => {
  if (activeRun) {
    if (activeRun.startedByUser) discardScans({ includeSilentScan: false });
    else endSweepAddedByUser(activeRun);
    return;
  }
  if (isAutomaticDiscoveryTrigger(state.trigger)) return;
  discardScans({ includeSilentScan: false });
};

export const resetDeviceDiscoveryStateForTests = () => {
  activeDiscovery = null;
  activeRun = null;
  currentSequence = null;
  dismissal = null;
  carriedDismissalIds = null;
  silentScan = null;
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
    incomplete: false,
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
  if (state.phase !== "complete" && state.phase !== "scanning") return;
  if (state.acknowledged) return;
  if (currentSequence !== null) {
    dismissal = { sequence: currentSequence, candidateIds: new Set(state.candidates.map((candidate) => candidate.id)) };
  }
  carriedDismissalIds = null;
  setState({ acknowledged: true });
};

/** A dismissal holds while later scans of the same sequence show nothing the user has not already dismissed. */
const stillDismissed = (candidates: DeviceDiscoveryCandidate[]) =>
  state.acknowledged &&
  (carriedDismissalIds === null || candidates.every((candidate) => carriedDismissalIds?.has(candidate.id)));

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
  return Array.from(hosts);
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
  /** Asks every address of the phone's own network. Only a search the user asked for sets this. */
  includeLanScan?: boolean;
  timeoutMs?: number;
};

type ScanReporting = {
  scanId: string;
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
  const { scanId } = options;
  // Registered in the same turn as the scan starts, not before it: nothing answers within that turn, and the
  // native scan must not wait for the listener to be set up.
  const listening = listenForFoundCandidates(scanId, options.onCandidates);
  let result: Awaited<ReturnType<typeof DeviceDiscovery.discover>>;
  try {
    result = await DeviceDiscovery.discover({
      knownHosts: buildKnownHosts(),
      builtInHosts: PRODUCT_HOST_CANDIDATES,
      includeLanScan: options.includeLanScan ?? false,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      connectTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
      maxConcurrency: DEFAULT_MAX_CONCURRENCY,
      scanId,
    });
  } finally {
    await (await listening)?.remove().catch((error: unknown) => {
      addLog("warn", "Could not stop listening for devices found during the search", {
        ...buildErrorLogDetails(error as Error),
      });
    });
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
      incomplete: Boolean(result.incomplete),
    },
  };
};

type ScanOutcome = Awaited<ReturnType<typeof scanAndResolveCandidates>>;

/**
 * A scan that no caller started on screen. Its results are kept with it, so a scan that was discarded can neither
 * publish a candidate into a later scan nor hand its result to a caller that still waits for it.
 */
type OwnedScan = {
  scanId: string;
  scope: ScanScope;
  found: DeviceDiscoveryCandidate[];
  listener: ((candidates: DeviceDiscoveryCandidate[]) => void) | null;
  discarded: boolean;
  outcome: Promise<ScanOutcome>;
};

const scopeOf = (options: { includeLanScan?: boolean }): ScanScope => (options.includeLanScan ? "sweep" : "light");

const discardedOutcome = (): ScanOutcome => ({
  lastSeenAt: new Date().toISOString(),
  resolved: { candidates: [], scannedHosts: 0, elapsedMs: 0, unsupported: false },
});

const startSilentScan = (options: DiscoveryScanOptions): OwnedScan => {
  const scan: OwnedScan = {
    scanId: nextScanId(),
    scope: scopeOf(options),
    found: [],
    listener: null,
    discarded: false,
    outcome: Promise.resolve(discardedOutcome()),
  };
  scan.outcome = scanAndResolveCandidates({
    ...options,
    scanId: scan.scanId,
    onCandidates: (found) => {
      if (scan.discarded) return;
      scan.found = found;
      scan.listener?.(found);
    },
  }).then((outcome) => (scan.discarded ? discardedOutcome() : outcome));
  silentScan = scan;
  const release = () => {
    if (silentScan === scan) silentScan = null;
  };
  scan.outcome.then(release, release);
  return scan;
};

/** A visible search that takes over a silent scan shows what it has found so far and what it finds next. */
const followSilentScan = (
  scan: OwnedScan,
  onCandidates: (candidates: DeviceDiscoveryCandidate[]) => void,
): Promise<ScanOutcome> => {
  scan.listener = onCandidates;
  if (scan.found.length > 0) onCandidates(scan.found);
  return scan.outcome;
};

const runSilentDiscovery = async (options: DiscoveryScanOptions): Promise<DeviceDiscoveryResult> => {
  try {
    const running = silentScan !== null && (scopeOf(options) === "light" || silentScan.scope === "sweep");
    const { resolved } = await (running && silentScan ? silentScan.outcome : startSilentScan(options).outcome);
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

/**
 * A caller that arrives while a search is running shares its result, and the result is shown for that caller's
 * purpose: a connection run's automatic search that joins a search the user started in Settings must still be
 * offered as a choice, and its dismissal belongs to the connection run.
 */
const joinRunningDiscovery = (options: DiscoveryScanOptions) => {
  if (options.sequence !== undefined && currentSequence === null) currentSequence = options.sequence;
  if (isAutomaticDiscoveryTrigger(options.trigger) && !isAutomaticDiscoveryTrigger(state.trigger)) {
    setState({ trigger: options.trigger });
  }
};

/**
 * A light search that is running cannot answer a request for a sweep, so the sweep follows it inside the same run:
 * one request asks every address once, and the caller's result holds both. A sweep that is running, or already
 * asked for, answers any request.
 */
const askForSweepAfterRunningLightSearch = (run: VisibleRun, options: DiscoveryScanOptions) => {
  run.scope = "sweep";
  run.sweepTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!run.startedByUser && !isAutomaticDiscoveryTrigger(options.trigger)) run.sweepAddedByUser = true;
  setState({ scope: "sweep" });
  cancelNativeScan(visibleScanId);
  if (isAutomaticDiscoveryTrigger(state.trigger) && !isAutomaticDiscoveryTrigger(options.trigger)) {
    setState({ trigger: options.trigger });
  }
};

const mergeOutcomes = (first: ScanOutcome, second: ScanOutcome): ScanOutcome => ({
  lastSeenAt: second.lastSeenAt,
  resolved: {
    ...second.resolved,
    candidates: rankDiscoveredCandidates(unionOfCandidates(first.resolved.candidates, second.resolved.candidates)),
    unsupported: first.resolved.unsupported || second.resolved.unsupported,
  },
});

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
    return activeDiscovery && (scopeOf(options) === "light" || activeRun?.scope === "sweep")
      ? activeDiscovery
      : runSilentDiscovery(options);
  }

  if (activeDiscovery) {
    if (scopeOf(options) === "sweep" && activeRun?.scope === "light")
      askForSweepAfterRunningLightSearch(activeRun, options);
    else joinRunningDiscovery(options);
    return activeDiscovery;
  }

  const startedAt = new Date().toISOString();
  const continuesDismissedSequence =
    state.acknowledged && options.sequence !== undefined && dismissal?.sequence === options.sequence;
  currentSequence = options.sequence ?? null;
  carriedDismissalIds = continuesDismissedSequence ? (dismissal?.candidateIds ?? null) : null;
  if (!continuesDismissedSequence) dismissal = null;
  setState({
    phase: "scanning",
    scope: scopeOf(options),
    trigger: options.trigger,
    startedAt,
    completedAt: null,
    candidates: state.candidates.filter((candidate) => pinnedCandidateIds().has(candidate.id)),
    scannedHosts: 0,
    elapsedMs: null,
    error: null,
    unsupported: false,
    incomplete: false,
    // A new scan supersedes any previously-dismissed result: re-arm the picker
    // gate so a genuinely new discovery is offered again (HARD19-028). A later scan of the same sequence keeps
    // the dismissal.
    acknowledged: continuesDismissedSequence,
  });

  const epoch = scanEpoch;
  const record: VisibleRun = {
    scope: scopeOf(options),
    sweepTimeoutMs: null,
    trigger: options.trigger,
    startedByUser: !isAutomaticDiscoveryTrigger(options.trigger),
    sweepAddedByUser: false,
    sweepStarted: false,
  };
  activeRun = record;
  const run: Promise<DeviceDiscoveryResult> = (async () => {
    try {
      const publishFound = (found: DeviceDiscoveryCandidate[]) => {
        if (epoch === scanEpoch && state.phase === "scanning") {
          const shown = keepPinnedCards(state.candidates, found, pinnedCandidateIds());
          setState({ candidates: shown, acknowledged: stillDismissed(shown) });
        }
      };
      // A visible search takes over a silent scan that is running instead of scanning the network again. A light
      // silent scan cannot answer a request for a sweep, so the sweep follows it.
      const taken = silentScan;
      const sweepOwed = taken !== null && scopeOf(options) === "sweep" && taken.scope === "light";
      let first: ScanOutcome;
      try {
        first = await (taken !== null
          ? followSilentScan(taken, publishFound)
          : scanAndResolveCandidates({
              ...options,
              scanId: (visibleScanId = nextScanId()),
              onCandidates: publishFound,
            }));
      } catch (error) {
        if (epoch !== scanEpoch || (record.sweepTimeoutMs === null && !sweepOwed)) throw error;
        addLog("warn", "The light search failed; the search of the network that was asked for goes on", {
          trigger: options.trigger,
          ...buildErrorLogDetails(error as Error),
        });
        first = discardedOutcome();
      }
      const sweepTimeoutMs = record.sweepTimeoutMs ?? (sweepOwed ? (options.timeoutMs ?? DEFAULT_TIMEOUT_MS) : null);
      const askEveryAddress = (timeoutMs: number) => {
        record.sweepStarted = true;
        return scanAndResolveCandidates({
          ...options,
          includeLanScan: true,
          timeoutMs,
          scanId: (visibleScanId = nextScanId()),
          onCandidates: (found) => publishFound(unionOfCandidates(first.resolved.candidates, found)),
        });
      };
      const { resolved, lastSeenAt } =
        sweepTimeoutMs === null || epoch !== scanEpoch
          ? first
          : mergeOutcomes(first, await askEveryAddress(sweepTimeoutMs));
      if (epoch !== scanEpoch) {
        addLog("info", "Discarded a device discovery result that arrived after the scan was abandoned", {
          trigger: options.trigger,
        });
        return discardedOutcome().resolved;
      }
      setState({
        phase: "complete",
        scope: undefined,
        completedAt: lastSeenAt,
        candidates: keepShownOrder(state.candidates, resolved.candidates, pinnedCandidateIds()),
        acknowledged: stillDismissed(resolved.candidates),
        scannedHosts: resolved.scannedHosts,
        elapsedMs: resolved.elapsedMs,
        unsupported: resolved.unsupported,
        incomplete: Boolean(resolved.incomplete),
      });
      addLog("info", "Device discovery completed", {
        trigger: options.trigger,
        candidates: resolved.candidates.length,
        scannedHosts: resolved.scannedHosts,
        unsupported: resolved.unsupported,
        incomplete: Boolean(resolved.incomplete),
      });
      return resolved;
    } catch (error) {
      if (epoch !== scanEpoch) return { candidates: [], scannedHosts: 0, elapsedMs: 0, unsupported: false };
      const message = (error as Error).message || "Device discovery failed";
      setState({
        phase: "error",
        scope: undefined,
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
      if (activeRun === record) activeRun = null;
      if (epoch === scanEpoch) {
        activeDiscovery = null;
        visibleScanId = null;
      }
    }
  })();
  activeDiscovery = run;

  return run;
}

/**
 * The search the user asks for with "Search this network", in Settings or in the connection steps: every address of
 * the phone's own network is asked once. No automatic search does this.
 */
export const searchNetworkAddresses = (trigger: DeviceDiscoveryTrigger): Promise<DeviceDiscoveryResult> =>
  startDeviceDiscovery({ trigger, includeLanScan: true, timeoutMs: SWEEP_TIMEOUT_MS });

/** Only the Android app can ask the network's addresses; iOS and the browser have no native search. */
export const networkSearchAvailable = () => getPlatform() === "android";

const PASSWORD_IDENTITY_TIMEOUT_MS = 3000;

const readUniqueIdWithPassword = async (host: string, httpPort: number, password: string) => {
  const deviceHost = buildDeviceHostWithHttpPort(host, httpPort);
  try {
    const info = await new C64API(buildBaseUrlFromDeviceHost(deviceHost), password, deviceHost).getInfo({
      timeoutMs: PASSWORD_IDENTITY_TIMEOUT_MS,
    });
    return { info, uniqueId: info?.unique_id?.trim() || null };
  } catch (error) {
    addLog("warn", "Could not read the identity of a device", {
      deviceHost,
      error: error instanceof Error ? error.message : String(error),
    });
    return { info: null, uniqueId: null };
  }
};

const identifyWithPassword = async (
  candidate: DeviceDiscoveryCandidate,
  password?: string | null,
): Promise<DeviceDiscoveryCandidate | null> => {
  if (!candidate.requiresPassword || candidate.uniqueId || !password) return null;
  const { info, uniqueId } = await readUniqueIdWithPassword(candidate.address, candidate.httpPort, password);
  if (!info || !uniqueId) return null;
  const withIdentity = {
    ...candidate,
    uniqueId,
    hostname: info.hostname?.trim() || candidate.hostname,
    product: info.product?.trim() || candidate.product,
    firmwareVersion: info.firmware_version?.trim() || candidate.firmwareVersion,
  };
  const identified = { ...withIdentity, id: candidateKey(withIdentity) };
  return { ...identified, alreadySavedDeviceId: findSavedDeviceId(identified) };
};

/** The address the saved entry of this machine holds is added to the candidate when that address answers. */
const withSavedAddressThatAnswers = async (
  candidate: DeviceDiscoveryCandidate,
  password?: string | null,
): Promise<DeviceDiscoveryCandidate> => {
  const saved =
    getSavedDevicesSnapshot().devices.find((device) => device.id === candidate.alreadySavedDeviceId) ?? null;
  const savedHost = saved ? stripSavedDeviceHttpPort(saved.host) : null;
  const addresses = candidateAddresses(candidate);
  if (!saved || !savedHost || addresses.map(normalizeToken).includes(normalizeToken(savedHost))) return candidate;
  const savedAnswer = await readUniqueIdWithPassword(savedHost, saved.httpPort, password ?? "");
  if (!isSameMachine(deviceInfoMachineIdentity(savedAnswer.info), candidate)) return candidate;
  return { ...candidate, addresses: [...addresses, savedHost] };
};

/**
 * A password-protected Ultimate hides its unique id from discovery, so one device on Ethernet and
 * Wi-Fi is listed once per address. With the password in hand its identity is read before saving,
 * so it lands on the saved entry it already has instead of a second one.
 *
 * That entry's own address is kept when it answers with the same id. While the search is still running the
 * address set is incomplete, so a saved address that has not answered yet is asked before it can be replaced.
 */
export const resolveDiscoveredCandidateIdentity = async (
  candidate: DeviceDiscoveryCandidate,
  password?: string | null,
): Promise<DeviceDiscoveryCandidate> => {
  const searchIncompleteWhenChosen = state.phase === "scanning" || state.phase === "error" || state.incomplete;
  const identified = await identifyWithPassword(candidate, password);
  const current = withAddressesOfFinishedSearch(identified ?? candidate);
  if (identified === null && !searchIncompleteWhenChosen) return current;
  return withSavedAddressThatAnswers(current, password);
};

/** The search may have finished while the candidate was being identified, and its result knows more addresses. */
const withAddressesOfFinishedSearch = (candidate: DeviceDiscoveryCandidate): DeviceDiscoveryCandidate => {
  if (state.phase !== "complete") return candidate;
  const own = new Set(candidateAddresses(candidate).map(normalizeToken));
  const finished = state.candidates.find(
    (other) =>
      other.id === candidate.id ||
      (!conflictingIdentity(other, candidate) &&
        candidateAddresses(other).some((address) => own.has(normalizeToken(address)))),
  );
  return finished
    ? {
        ...candidate,
        addresses: candidateAddresses({
          address: candidate.address,
          addresses: [...candidateAddresses(candidate), ...candidateAddresses(finished)],
        }),
      }
    : candidate;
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
    host,
    httpPort,
    deviceHost: buildDeviceHostWithHttpPort(host, httpPort),
  };
};
