/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { C64API, getC64API, getC64APIConfigSnapshot } from "@/lib/c64api";
import {
  appendHealthCheckTransition,
  getHealthCheckStateSnapshot,
  resetHealthCheckProbeStates,
  setHealthCheckStateSnapshot,
  type HealthCheckProbeExecutionState,
  type HealthCheckProbeLifecycle,
  type HealthCheckRunLifecycle,
} from "@/lib/diagnostics/healthCheckState";
import { pingFtp } from "@/lib/ftp/ftpClient";
import { getStoredFtpPort } from "@/lib/ftp/ftpConfig";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { decideConfigPulseRevert, watchForReturnedPulseValue } from "@/lib/diagnostics/configPulseRevert";
import { createTelnetClient } from "@/lib/telnet/telnetClient";
import { buildBaseUrlFromDeviceHost, stripPortFromDeviceHost } from "@/lib/c64api/hostConfig";
import { rollUpHealth, deriveConnectivityState } from "@/lib/diagnostics/healthModel";
import { withTelnetInteraction } from "@/lib/deviceInteraction/deviceInteractionManager";
import { areBackgroundReadsSuspended } from "@/lib/deviceInteraction/deviceActivityGate";
import type { ConnectivityState, HealthState } from "@/lib/diagnostics/healthModel";
import {
  pushHealthHistoryEntry,
  type HealthCheckProbeOutcome,
  type HealthCheckProbeResult,
} from "@/lib/diagnostics/healthHistory";
import { computeLatencyPercentiles } from "@/lib/diagnostics/latencyTracker";
import { getConnectionSnapshot } from "@/lib/connection/connectionManager";
import { getConnectedDeviceIdentity } from "@/lib/connection/connectedDeviceIdentity";
import { getDeclinedServices } from "@/lib/connection/repairConsent";
import { getStoredTelnetPort } from "@/lib/telnet/telnetConfig";
import type { TelnetTransport } from "@/lib/telnet/telnetTypes";
import { recordTelnetOperation } from "@/lib/tracing/traceSession";
import { isTransientConnectivityFailure } from "@/lib/uiErrors";
import type { InteractionIntent } from "@/lib/deviceInteraction/deviceInteractionManager";
import { withProbeTimeout } from "@/lib/diagnostics/probeTimeout";

const CONFIG_ROUNDTRIP_TARGETS = [
  { category: "LED Strip Settings", item: "Strip Intensity", delta: 16, min: 0, max: 31 },
  { category: "Keyboard Lighting", item: "Strip Intensity", delta: 16, min: 0, max: 31 },
  { category: "Audio Mixer", item: "Vol UltiSid 1", delta: 16, min: -64, max: 0 },
  { category: "Audio Mixer", item: "Vol Drive 1", delta: 16, min: -64, max: 0 },
] as const;

const PROBE_TIMEOUT_MS: Record<HealthCheckProbeType, number> = {
  REST: 3000,
  FTP: 3000,
  TELNET: 3000,
  CONFIG: 4000,
  RASTER: 1500,
  JIFFY: 1500,
};
const GLOBAL_RUN_TIMEOUT_MS = 12_000;
const DISPATCH_TIMED_PROBES: ReadonlySet<HealthCheckProbeType> = new Set(["REST", "RASTER", "JIFFY"]);
const STALE_RUN_GRACE_MS = 1500;
const PRESENTATION_ORDER: ReadonlyArray<HealthCheckProbeType> = ["REST", "FTP", "TELNET", "CONFIG", "RASTER", "JIFFY"];
const CONFIG_PULSE_DELAY_MS = 80;
// The Telnet probe (connect + login handshake + banner read) against a device
// that REQUIRES auth takes ~2.3s even on a freshly started app, and once the app
// has been used a while it can exceed the base 3s ceiling and spuriously time
// out (which then feeds the health/circuit escalation). Give the auth path
// generous headroom; a device known to have no auth keeps the tighter base timeout.
const TELNET_AUTH_PROBE_TIMEOUT_MS = 5000;
const resolveTelnetProbeTimeoutMs = (hasAuth: boolean): number =>
  hasAuth ? TELNET_AUTH_PROBE_TIMEOUT_MS : PROBE_TIMEOUT_MS.TELNET;
const TELNET_IDLE_TIMEOUT_MS = 120;
const TELNET_POST_DATA_IDLE_TIMEOUT_MS = 100;
const TELNET_LOGIN_INITIAL_TIMEOUT_MS = 1_000;
const TELNET_LOGIN_QUIET_TIMEOUT_MS = 200;
const TELNET_MAX_EMPTY_READS = 2;
const TELNET_LOGIN_MAX_EMPTY_READS = 4;

export type HealthCheckProbeType = "REST" | "JIFFY" | "RASTER" | "CONFIG" | "FTP" | "TELNET";

export type HealthCheckProbeRecord = HealthCheckProbeResult & {
  probe: HealthCheckProbeType;
  startMs: number;
};

export type HealthCheckRunResult = {
  runId: string;
  startTimestamp: string;
  endTimestamp: string;
  totalDurationMs: number;
  overallHealth: HealthState;
  connectivity: ConnectivityState;
  probes: Record<HealthCheckProbeType, HealthCheckProbeRecord>;
  latency: { p50: number; p90: number; p99: number };
  deviceInfo?: {
    firmware: string | null;
    fpga: string | null;
    core: string | null;
    uptimeSeconds: number | null;
    product: string | null;
  };
};

export type HealthCheckTarget = {
  deviceHost: string;
  ftpPort: number;
  telnetPort: number;
  password?: string | null;
};

export type HealthCheckTargetRunMode = "full" | "passive";
export type HealthCheckContext = "manual-diagnostics" | "switch-device-dialog" | "background-maintenance";
export type HealthCheckConfigPulsePolicy = "visible-config-pulse-allowed" | "read-only";
export type HealthCheckTelnetProbePolicy = "probe" | "skip";

export type HealthCheckRunContext = {
  context: HealthCheckContext;
  configPulsePolicy: HealthCheckConfigPulsePolicy;
  telnetProbePolicy: HealthCheckTelnetProbePolicy;
};

export type HealthCheckProgressSnapshot = {
  liveProbes: Partial<Record<HealthCheckProbeType, HealthCheckProbeRecord>>;
  probeStates: Record<HealthCheckProbeType, HealthCheckProbeExecutionState>;
};

type ActiveRun = {
  token: symbol;
  runId: string;
  controller: AbortController;
  startedAtMs: number;
  deadlineMs: number;
};

type ProbeExecution = {
  record: HealthCheckProbeRecord;
  lifecycle: Extract<HealthCheckProbeLifecycle, "SUCCESS" | "FAILED" | "TIMEOUT" | "CANCELLED">;
  uptimeSeconds?: number | null;
  deviceInfo?: HealthCheckRunResult["deviceInfo"];
};

type ProbeRuntime = {
  api: Pick<C64API, "getInfo" | "readMemory" | "getConfigItem" | "setConfigValue"> &
    Partial<Pick<C64API, "listsCategory">>;
  host: string;
  ftpPort: number;
  telnetPort: number;
  password?: string;
  intent: InteractionIntent;
  /**
   * True only for an explicit user-initiated ("Run health check") run: its REST
   * probes force past the circuit/backoff/cooldown/state governors so the check
   * always reflects the device's real current state, never a stale wedge.
   */
  forceProbe: boolean;
};

type TelnetAuthenticationResult = {
  visibleText: string;
  passwordPromptSeen: boolean;
  passwordSent: boolean;
};

let activeRun: ActiveRun | null = null;
let runSequence = 0;

export const HEALTH_CHECK_CONTEXTS = {
  manualDiagnostics: {
    context: "manual-diagnostics",
    configPulsePolicy: "visible-config-pulse-allowed",
    telnetProbePolicy: "probe",
  },
  // HARD18-008: the switcher needs reachability/latency for its per-device
  // rows, not a config write round-trip. The picker previously ran the
  // visible CONFIG pulse (LED/volume ±16) against EVERY saved device every
  // 10s while open, and closing it mid-cycle aborted the pulse - hitting the
  // HARD18-003 revert-on-a-live-signal gap across potentially several
  // devices the user never touched.
  //
  // telnetProbePolicy "skip": every telnet connect spins up a full firmware UI
  // session on the device, and the c64u/u64 telnet listener caps concurrent
  // sessions at 4 with no idle timeout to reap a client that drops off the
  // network (see telnet-too-many-connections firmware wedge). Probing telnet
  // per-device every ~10s while the picker is open is the app's largest source
  // of automatic telnet-session churn and half-open-leak exposure for marginal
  // signal (REST already proves reachability). Reserve the telnet probe for an
  // explicit manual diagnostics run; the switcher shows REST/FTP reachability.
  switchDeviceDialog: {
    context: "switch-device-dialog",
    configPulsePolicy: "read-only",
    telnetProbePolicy: "skip",
  },
  backgroundMaintenance: {
    context: "background-maintenance",
    configPulsePolicy: "read-only",
    telnetProbePolicy: "skip",
  },
} as const satisfies Record<string, HealthCheckRunContext>;

const normalizeHealthCheckRunContext = (options: {
  context?: HealthCheckRunContext;
  mode?: HealthCheckTargetRunMode;
}): HealthCheckRunContext => {
  if (options.context) return options.context;
  if (options.mode === "passive") return HEALTH_CHECK_CONTEXTS.backgroundMaintenance;
  return HEALTH_CHECK_CONTEXTS.manualDiagnostics;
};

const timedProbe = async <T>(fn: () => Promise<T>): Promise<{ result: T; durationMs: number }> => {
  const start = Date.now();
  const result = await fn();
  return { result, durationMs: Date.now() - start };
};

const makeRecord = (
  probe: HealthCheckProbeType,
  outcome: HealthCheckProbeOutcome,
  durationMs: number | null,
  reason: string | null,
  startMs: number,
): HealthCheckProbeRecord => ({ probe, outcome, durationMs, reason, startMs });

const generateRunId = (): string => {
  runSequence += 1;
  return `hcr-${runSequence.toString().padStart(4, "0")}`;
};

const resolveProbeIntent = (runContext: HealthCheckRunContext): InteractionIntent => {
  if (runContext.context === "background-maintenance") return "background";
  if (runContext.context === "manual-diagnostics") return "user";
  return "system";
};

const buildProbeRuntime = (runContext: HealthCheckRunContext, target?: HealthCheckTarget): ProbeRuntime => {
  const intent = resolveProbeIntent(runContext);
  // Only an explicit, user-initiated health check forces past the governors.
  // Background maintenance and switch-device probing stay polite.
  const forceProbe = runContext.context === "manual-diagnostics";
  if (target) {
    const deviceHost = target.deviceHost;
    return {
      api: new C64API(buildBaseUrlFromDeviceHost(deviceHost), target.password ?? undefined, deviceHost),
      host: stripPortFromDeviceHost(deviceHost),
      ftpPort: target.ftpPort,
      telnetPort: target.telnetPort,
      password: target.password ?? undefined,
      intent,
      forceProbe,
    };
  }

  const api = getC64API();
  const snap = getC64APIConfigSnapshot();
  return {
    api,
    host: stripPortFromDeviceHost(snap.deviceHost),
    ftpPort: getStoredFtpPort(),
    telnetPort: getStoredTelnetPort(),
    password: snap.password,
    intent,
    forceProbe,
  };
};

const parseTimestampMs = (value: string | null) => {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
};

const isAbortLike = (error: unknown) => {
  const { name, isCancellation } = (error ?? {}) as { name?: string; isCancellation?: boolean };
  const message = error instanceof Error ? error.message : String(error ?? "");
  // A queued request dropped on purpose, as a device switch does, is cancelled rather than failed.
  return name === "AbortError" || isCancellation === true || /aborted/i.test(message);
};

// Before the app has connected, requests are held back on purpose; that is not the device failing. Past REST, a
// held-back probe never reached the device, so it is skipped: counted as failed, the switcher showed a problem.
const heldBackByApp = (message: string) => /device not ready for (requests|ftp|telnet)/i.test(message);
const probeFailureLevel = (message: string) => (heldBackByApp(message) ? "info" : "warn");
const probeFailureOutcome = (message: string) => (heldBackByApp(message) ? "Skipped" : "Fail");

const isTimeoutLike = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /timed out/i.test(message);
};

const isTransientReadMemoryFailure = (error: unknown) => {
  if (isAbortLike(error)) {
    return false;
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  return (
    isTimeoutLike(error) || isTransientConnectivityFailure(message) || /host unreachable|failed to fetch/i.test(message)
  );
};

const readMemoryProbeWithTransientRetry = async (
  runtime: ProbeRuntime,
  address: string,
  length: number,
  options: { signal: AbortSignal; timeoutMs: number; probe: HealthCheckProbeType; onDispatch: () => void },
) => {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      return await runtime.api.readMemory(address, length, {
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        __c64uIntent: runtime.intent,
        __c64uForceProbe: runtime.forceProbe,
        __c64uRecoveryProbe: true,
        __c64uSuppressCircuitContribution: true,
        __c64uOnDispatch: options.onDispatch,
      });
    } catch (error) {
      lastError = error;
      if (!isTransientReadMemoryFailure(error) || attempt >= 2 || options.signal.aborted) {
        throw error;
      }
      addLog("warn", "Retrying transient health check readMemory failure", {
        probe: options.probe,
        host: runtime.host,
        address,
        length,
        attempt,
        maxAttempts: 2,
        error: error instanceof Error ? error.message : String(error ?? "readMemory failed"),
      });
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "readMemory failed"));
};

const buildProbeStates = () => resetHealthCheckProbeStates();

const setRunLifecycle = (
  nextState: HealthCheckRunLifecycle,
  reason: string | null,
  extra: Record<string, unknown> = {},
) => {
  const snapshot = getHealthCheckStateSnapshot();
  if (snapshot.runState !== nextState) {
    appendHealthCheckTransition({
      timestamp: new Date().toISOString(),
      scope: "run",
      target: snapshot.currentRunId ?? "health-check",
      from: snapshot.runState,
      to: nextState,
      reason,
    });
  }
  setHealthCheckStateSnapshot({
    runState: nextState,
    running: nextState === "RUNNING",
    lastTransitionReason: reason,
    ...(extra as Partial<typeof snapshot>),
  });
};

const setProbeLifecycle = (
  probe: HealthCheckProbeType,
  nextState: HealthCheckProbeLifecycle,
  updates: Partial<HealthCheckProbeExecutionState>,
  reason: string | null,
) => {
  const snapshot = getHealthCheckStateSnapshot();
  const current = snapshot.probeStates[probe];
  if (current.state !== nextState) {
    appendHealthCheckTransition({
      timestamp: new Date().toISOString(),
      scope: "probe",
      target: probe,
      from: current.state,
      to: nextState,
      reason,
    });
  }
  setHealthCheckStateSnapshot({
    probeStates: {
      ...snapshot.probeStates,
      [probe]: {
        ...current,
        ...updates,
        state: nextState,
        reason,
      },
    },
  });
};

const updateLiveProbes = (next: Partial<Record<HealthCheckProbeType, HealthCheckProbeRecord>> | null) => {
  setHealthCheckStateSnapshot({ liveProbes: next });
};

const isCurrentRun = (token: symbol) => activeRun?.token === token;

const markTerminalProbeStates = (
  terminalState: Extract<HealthCheckProbeLifecycle, "TIMEOUT" | "CANCELLED">,
  reason: string,
) => {
  const snapshot = getHealthCheckStateSnapshot();
  const endedAt = new Date().toISOString();
  const liveProbes = { ...(snapshot.liveProbes ?? {}) };

  PRESENTATION_ORDER.forEach((probe) => {
    const current = snapshot.probeStates[probe];
    if (current.state === "RUNNING" || current.state === "PENDING") {
      const startedAtMs = parseTimestampMs(current.startedAt) ?? Date.now();
      const durationMs = terminalState === "TIMEOUT" ? Math.max(0, Date.now() - startedAtMs) : null;
      const record =
        liveProbes[probe] ??
        makeRecord(probe, terminalState === "TIMEOUT" ? "Fail" : "Skipped", durationMs, reason, startedAtMs);
      liveProbes[probe] = record;
      setProbeLifecycle(
        probe,
        terminalState,
        {
          outcome: record.outcome,
          endedAt,
          durationMs: record.durationMs,
        },
        reason,
      );
    }
  });

  updateLiveProbes(liveProbes);
};

const cancelActiveRun = (
  terminalState: Extract<HealthCheckRunLifecycle, "CANCELLED" | "TIMEOUT">,
  reason: string,
): boolean => {
  const current = activeRun;
  if (!current) return false;
  current.controller.abort(reason);
  activeRun = null;
  markTerminalProbeStates(terminalState === "TIMEOUT" ? "TIMEOUT" : "CANCELLED", reason);
  setRunLifecycle(terminalState, reason, {
    endedAt: new Date().toISOString(),
    staleAfterMs: null,
  });
  return true;
};

const waitMs = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      timer = null;
      signal?.removeEventListener("abort", handleAbort);
      resolve();
    }, ms);
    const handleAbort = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener("abort", handleAbort);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", handleAbort, { once: true });
  });

const extractConfigItemData = (resp: Record<string, unknown>, category: string, item: string): unknown | null => {
  const categoryData = resp[category];
  if (!categoryData || typeof categoryData !== "object") return null;
  const catRecord = categoryData as Record<string, unknown>;
  const itemsBlock = catRecord.items;
  if (itemsBlock && typeof itemsBlock === "object") {
    return (itemsBlock as Record<string, unknown>)[item] ?? null;
  }
  return catRecord[item] ?? null;
};

const parseConfigNumericValue = (itemData: unknown): number | null => {
  if (typeof itemData === "number") return Number.isFinite(itemData) ? itemData : null;
  if (!itemData || typeof itemData !== "object") return null;

  const obj = itemData as Record<string, unknown>;
  const selected = obj.selected;
  const current = obj.current;

  if (typeof selected === "string") {
    const options = Array.isArray(obj.options) ? obj.options : null;
    if (options) {
      const idx = options.indexOf(selected);
      if (idx >= 0) return idx;
    }
  }

  if (typeof selected === "number") return Number.isFinite(selected) ? selected : null;

  if (typeof selected === "string") {
    const parsed = parseFloat(selected);
    if (Number.isFinite(parsed)) return parsed;
  }

  if (typeof current === "string") {
    const values = Array.isArray(obj.values) ? obj.values : null;
    if (values) {
      const idx = values.indexOf(current);
      if (idx >= 0) return idx;
    }
    const parsed = parseFloat(current);
    if (Number.isFinite(parsed)) return parsed;
  }

  if (typeof current === "number") return Number.isFinite(current) ? current : null;

  return null;
};

const getConfigRoundtripBounds = (
  itemData: unknown,
  fallback: Pick<(typeof CONFIG_ROUNDTRIP_TARGETS)[number], "min" | "max">,
): { min: number; max: number } => {
  if (!itemData || typeof itemData !== "object") {
    return fallback;
  }

  const obj = itemData as Record<string, unknown>;
  const selected = obj.selected;
  const current = obj.current;
  const options = Array.isArray(obj.options) ? obj.options : null;
  const values = Array.isArray(obj.values) ? obj.values : null;
  const min = typeof obj.min === "number" && Number.isFinite(obj.min) ? obj.min : null;
  const max = typeof obj.max === "number" && Number.isFinite(obj.max) ? obj.max : null;

  if (typeof selected === "string" && options) {
    const idx = options.indexOf(selected);
    if (idx >= 0) {
      return { min: 0, max: options.length - 1 };
    }
  }

  if (typeof current === "string" && values) {
    const idx = values.indexOf(current);
    if (idx >= 0) {
      return { min: 0, max: values.length - 1 };
    }
  }

  if (min !== null && max !== null && min <= max) {
    return { min, max };
  }

  return fallback;
};

const selectConfigPulseValue = (currentValue: number, delta: number, bounds: { min: number; max: number }) => {
  if (currentValue + delta <= bounds.max) return currentValue + delta;
  if (currentValue - delta >= bounds.min) return currentValue - delta;

  const upwardRoom = bounds.max - currentValue;
  const downwardRoom = currentValue - bounds.min;
  if (upwardRoom >= downwardRoom) return bounds.max;
  return bounds.min;
};

const probeRest = async (
  signal: AbortSignal,
  runtime: ProbeRuntime,
  onDispatch: () => void,
): Promise<{
  record: HealthCheckProbeRecord;
  deviceInfo: HealthCheckRunResult["deviceInfo"];
}> => {
  const startMs = Date.now();
  try {
    const { result: info, durationMs } = await timedProbe(() =>
      runtime.api.getInfo({
        signal,
        timeoutMs: PROBE_TIMEOUT_MS.REST,
        __c64uIntent: runtime.intent,
        __c64uAllowDuringError: true,
        __c64uBypassCache: true,
        __c64uForceProbe: runtime.forceProbe,
        // A reachability probe must hit the wire and bypass the circuit so a
        // fresh success can close a stale failure state.
        __c64uRecoveryProbe: true,
        __c64uSuppressCircuitContribution: true,
        __c64uOnDispatch: onDispatch,
      }),
    );
    const hasErrors = Array.isArray(info.errors) && info.errors.length > 0;
    const hasProduct = typeof info.product === "string" && info.product.trim().length > 0;
    const outcome: HealthCheckProbeOutcome = hasErrors || !hasProduct ? "Fail" : "Success";
    const reason = hasErrors
      ? `Device errors: ${info.errors.slice(0, 2).join(", ")}`
      : !hasProduct
        ? "No product info in response"
        : null;
    return {
      record: makeRecord("REST", outcome, durationMs, reason, startMs),
      deviceInfo: {
        firmware: info.firmware_version ?? null,
        fpga: info.fpga_version ?? null,
        core: info.core_version ?? null,
        uptimeSeconds: null,
        product: info.product ?? null,
      },
    };
  } catch (error) {
    if (isAbortLike(error) || isTimeoutLike(error)) {
      throw error;
    }
    const msg = (error as Error).message;
    addLog(probeFailureLevel(msg), "Health check REST probe failed", { error: msg });
    return {
      record: makeRecord("REST", "Fail", Date.now() - startMs, msg.slice(0, 80), startMs),
      deviceInfo: undefined,
    };
  }
};

const probeJiffy = async (
  signal: AbortSignal,
  runtime: ProbeRuntime,
  onDispatch: () => void,
): Promise<{
  record: HealthCheckProbeRecord;
  uptimeSeconds: number | null;
}> => {
  const startMs = Date.now();
  try {
    const { result: bytes } = await timedProbe(() =>
      readMemoryProbeWithTransientRetry(runtime, "00A2", 3, {
        signal,
        timeoutMs: PROBE_TIMEOUT_MS.JIFFY,
        probe: "JIFFY",
        onDispatch,
      }),
    );
    if (!bytes || bytes.length !== 3) {
      return {
        record: makeRecord(
          "JIFFY",
          "Fail",
          Date.now() - startMs,
          `Expected 3 bytes, got ${bytes?.length ?? 0}`,
          startMs,
        ),
        uptimeSeconds: null,
      };
    }
    const jiffy = bytes[0] | (bytes[1] << 8) | (bytes[2] << 16);
    return {
      record: makeRecord("JIFFY", "Success", Date.now() - startMs, null, startMs),
      uptimeSeconds: Math.floor(jiffy / 60),
    };
  } catch (error) {
    if (isAbortLike(error) || isTimeoutLike(error)) {
      throw error;
    }
    const msg = (error as Error).message;
    addLog(probeFailureLevel(msg), "Health check JIFFY probe failed", { error: msg });
    return {
      record: makeRecord("JIFFY", probeFailureOutcome(msg), Date.now() - startMs, msg.slice(0, 80), startMs),
      uptimeSeconds: null,
    };
  }
};

const probeRaster = async (
  signal: AbortSignal,
  runtime: ProbeRuntime,
  onDispatch: () => void,
): Promise<HealthCheckProbeRecord> => {
  const startMs = Date.now();
  try {
    const { result: bytes } = await timedProbe(() =>
      readMemoryProbeWithTransientRetry(runtime, "D012", 1, {
        signal,
        timeoutMs: PROBE_TIMEOUT_MS.RASTER,
        probe: "RASTER",
        onDispatch,
      }),
    );
    if (!bytes || bytes.length < 1) {
      return makeRecord("RASTER", "Skipped", null, "Raster register unavailable", startMs);
    }
    return makeRecord("RASTER", "Success", Date.now() - startMs, null, startMs);
  } catch (error) {
    if (isAbortLike(error) || isTimeoutLike(error)) {
      throw error;
    }
    const msg = (error as Error).message;
    addLog("debug", "Health check RASTER probe skipped", { error: msg });
    return makeRecord("RASTER", "Skipped", null, `Unsupported: ${msg.slice(0, 60)}`, startMs);
  }
};

const probeConfig = async (signal: AbortSignal, runtime: ProbeRuntime): Promise<HealthCheckProbeRecord> => {
  const startMs = Date.now();

  for (const target of CONFIG_ROUNDTRIP_TARGETS) {
    // HARD18-021: an Audio Mixer pulse races pause-mute/resume-unmute/volume
    // commits that land inside its read-write-delay-revert window - skip it
    // entirely while playback write activity is in flight rather than risk
    // clobbering a concurrent user write. LED/lighting targets are unaffected
    // and still tried first regardless.
    if (target.category === "Audio Mixer" && areBackgroundReadsSuspended()) {
      addLog(
        "debug",
        "Health check CONFIG probe: skipping Audio Mixer target while playback write activity is active",
        {
          category: target.category,
          item: target.item,
        },
      );
      continue;
    }
    try {
      const readResp = await runtime.api.getConfigItem(target.category, target.item, {
        signal,
        timeoutMs: PROBE_TIMEOUT_MS.CONFIG,
        __c64uIntent: runtime.intent,
        __c64uBypassCache: true,
        __c64uForceProbe: runtime.forceProbe,
        __c64uSuppressCircuitContribution: true,
        __c64uExpectedMissing: true,
      });
      const itemData = extractConfigItemData(readResp, target.category, target.item);
      if (itemData === null) {
        addLog("debug", "Health check CONFIG probe: item not found in response", {
          category: target.category,
          item: target.item,
          responseKeys: Object.keys(readResp),
        });
        continue;
      }

      const currentValue = parseConfigNumericValue(itemData);
      if (currentValue === null || !Number.isFinite(currentValue)) {
        addLog("debug", "Health check CONFIG probe: non-numeric value", {
          category: target.category,
          item: target.item,
          itemData: JSON.stringify(itemData).slice(0, 120),
        });
        continue;
      }

      const bounds = getConfigRoundtripBounds(itemData, target);
      const tempValue = selectConfigPulseValue(currentValue, target.delta, bounds);
      if (tempValue === currentValue) {
        addLog("debug", "Health check CONFIG probe: no pulse headroom for target", {
          category: target.category,
          item: target.item,
          currentValue,
          bounds,
        });
        continue;
      }

      addLog("debug", "Health check CONFIG probe: selected roundtrip target", {
        category: target.category,
        item: target.item,
        currentValue,
        tempValue,
        bounds,
      });

      let readBackValue: number | null = null;
      let revertErrorMessage: string | null = null;
      let tempValueApplied = false;
      let revertSkippedForExternalWrite = false;
      let pulseOverlapRestored = false;
      try {
        await runtime.api.setConfigValue(target.category, target.item, tempValue, {
          signal,
          timeoutMs: PROBE_TIMEOUT_MS.CONFIG,
          __c64uIntent: runtime.intent,
          __c64uForceProbe: runtime.forceProbe,
          __c64uSuppressCircuitContribution: true,
          __c64uTransientConfigWrite: true,
        });
        tempValueApplied = true;
        await waitMs(CONFIG_PULSE_DELAY_MS, signal);

        const readBackResp = await runtime.api.getConfigItem(target.category, target.item, {
          signal,
          timeoutMs: PROBE_TIMEOUT_MS.CONFIG,
          __c64uIntent: runtime.intent,
          __c64uBypassCache: true,
          __c64uForceProbe: runtime.forceProbe,
          __c64uSuppressCircuitContribution: true,
        });
        readBackValue = parseConfigNumericValue(extractConfigItemData(readBackResp, target.category, target.item));
      } finally {
        if (tempValueApplied) {
          const readPulseItem = async (failureMessage: string) => {
            try {
              const resp = await runtime.api.getConfigItem(target.category, target.item, {
                timeoutMs: PROBE_TIMEOUT_MS.CONFIG,
                __c64uIntent: runtime.intent,
                __c64uBypassCache: true,
                __c64uForceProbe: runtime.forceProbe,
                __c64uSuppressCircuitContribution: true,
                __c64uTransientConfigWrite: true,
              });
              return parseConfigNumericValue(extractConfigItemData(resp, target.category, target.item));
            } catch (error) {
              const err = error instanceof Error ? error : new Error(String(error));
              addLog(
                "warn",
                `Health check CONFIG probe: ${failureMessage}`,
                buildErrorLogDetails(err, { category: target.category, item: target.item, tempValue }),
              );
              return null;
            }
          };
          const preRevertValue = await readPulseItem(
            "pre-revert re-read failed, reverting to the original value anyway",
          );
          let decision = decideConfigPulseRevert({
            originalValue: currentValue,
            tempValue,
            readBackValue,
            preRevertValue,
          });
          if (
            (decision === "external-write" || decision === "not-applied") &&
            (await watchForReturnedPulseValue(tempValue, () => readPulseItem("overlap watch read failed"), waitMs))
          ) {
            pulseOverlapRestored = true;
            decision = "revert";
          }
          if (decision === "external-write") {
            revertSkippedForExternalWrite = true;
            addLog("info", "Health check CONFIG probe: external write detected inside pulse window, skipping revert", {
              category: target.category,
              item: target.item,
              tempValue,
              readBackValue,
              preRevertValue,
            });
          } else if (decision === "revert" || decision === "unknown") {
            try {
              // HARD18-003: the revert uses its own signal-less request, because the run's signal may already be
              // aborted and an aborted signal would cancel the revert before it reaches the device.
              await runtime.api.setConfigValue(target.category, target.item, currentValue, {
                timeoutMs: PROBE_TIMEOUT_MS.CONFIG,
                __c64uIntent: runtime.intent,
                __c64uForceProbe: runtime.forceProbe,
                __c64uSuppressCircuitContribution: true,
                __c64uTransientConfigWrite: true,
                __c64uTransientConfigRestore: true,
              });
            } catch (error) {
              revertErrorMessage = error instanceof Error ? error.message : String(error ?? "Unknown revert failure");
              addLog("warn", "Health check CONFIG probe revert failed", {
                category: target.category,
                item: target.item,
                currentValue,
                error: revertErrorMessage,
              });
            }
          }
        }
      }

      if (revertSkippedForExternalWrite || (pulseOverlapRestored && !revertErrorMessage)) {
        const reason = pulseOverlapRestored
          ? "Another app's probe overlapped this one; the original value was restored"
          : "Pulse revert skipped: a concurrent write changed the value during the probe window";
        return makeRecord("CONFIG", "Skipped", Date.now() - startMs, reason, startMs);
      }

      const verifyResp = await runtime.api.getConfigItem(target.category, target.item, {
        signal,
        timeoutMs: PROBE_TIMEOUT_MS.CONFIG,
        __c64uIntent: runtime.intent,
        __c64uBypassCache: true,
        __c64uForceProbe: runtime.forceProbe,
        __c64uSuppressCircuitContribution: true,
      });
      const verifyValue = parseConfigNumericValue(extractConfigItemData(verifyResp, target.category, target.item));

      addLog("debug", "Health check CONFIG probe: completed roundtrip", {
        category: target.category,
        item: target.item,
        currentValue,
        tempValue,
        readBackValue,
        verifyValue,
      });

      if (revertErrorMessage) {
        return makeRecord(
          "CONFIG",
          "Fail",
          Date.now() - startMs,
          `Failed to restore original value: ${revertErrorMessage}`.slice(0, 80),
          startMs,
        );
      }
      if (readBackValue !== tempValue) {
        return makeRecord(
          "CONFIG",
          "Fail",
          Date.now() - startMs,
          `Readback mismatch: expected ${tempValue}, got ${readBackValue}`,
          startMs,
        );
      }
      if (verifyValue !== currentValue) {
        return makeRecord(
          "CONFIG",
          "Fail",
          Date.now() - startMs,
          `Post-revert mismatch: expected ${currentValue}, got ${verifyValue}`,
          startMs,
        );
      }

      return makeRecord("CONFIG", "Success", Date.now() - startMs, null, startMs);
    } catch (error) {
      if (isAbortLike(error) || isTimeoutLike(error)) {
        throw error;
      }
      const msg = (error as Error).message;
      // An Ultimate-II+ cartridge has no lighting or mixer categories: a 404 is a target this device
      // lacks, not a device fault, and counted as one it showed a healthy cartridge as degraded.
      // Only a category the device does not list is missing; a listed one answering 404 is a fault.
      if (/\bHTTP 404\b/.test(msg) && runtime.api.listsCategory?.(target.category) !== true) {
        addLog("info", "Health check CONFIG probe: category not present on this device", {
          category: target.category,
          item: target.item,
        });
        continue;
      }
      addLog(probeFailureLevel(msg), "Health check CONFIG probe failed", {
        category: target.category,
        item: target.item,
        error: msg,
      });
      return makeRecord("CONFIG", probeFailureOutcome(msg), Date.now() - startMs, msg.slice(0, 80), startMs);
    }
  }

  return makeRecord("CONFIG", "Skipped", null, "No suitable config roundtrip target available", startMs);
};

const probeFtp = async (runtime: ProbeRuntime): Promise<HealthCheckProbeRecord> => {
  const startMs = Date.now();
  try {
    const { durationMs } = await timedProbe(() =>
      pingFtp({
        host: runtime.host,
        port: runtime.ftpPort,
        password: runtime.password,
        connectTimeoutMs: PROBE_TIMEOUT_MS.FTP,
        __c64uIntent: runtime.intent,
      }),
    );
    return makeRecord("FTP", "Success", durationMs, null, startMs);
  } catch (error) {
    if (isAbortLike(error) || isTimeoutLike(error)) {
      throw error;
    }
    const msg = (error as Error).message;
    addLog(probeFailureLevel(msg), "Health check FTP probe failed", { error: msg });
    return makeRecord("FTP", probeFailureOutcome(msg), Date.now() - startMs, msg.slice(0, 80), startMs);
  }
};

const TELNET_FAILURE_MARKERS = ["incorrect", "failed", "denied", "invalid"] as const;
// The c64u/u64 telnet listener (firmware socket_gui.cc) caps concurrent sessions
// at TELNET_MAX_SESSIONS (4) and, once full, answers every new connection with
// "Too many connections, try again later." then closes. That is a device-BUSY
// signal, not a health failure: the telnet server is demonstrably alive and
// reachable, it just has no free session slot (typically because earlier sessions
// were orphaned by a half-open network drop and the firmware has no per-session
// idle timeout to reap them). Treating it as a hard probe failure spuriously
// flips the badge to Degraded and logs a "Telnet request failed" problem against
// a device REST/FTP prove is healthy. Detect it and record a benign Skip instead.
const TELNET_BUSY_MARKERS = ["too many connections", "try again later"] as const;
const TELNET_PASSWORD_PROMPT = "password:";
const TELNET_AUTH_ENTER = "\r\n";
const TELNET_IAC = 255;
const TELNET_DONT = 254;
const TELNET_DO = 253;
const TELNET_WONT = 252;
const TELNET_WILL = 251;
const TELNET_SB = 250;
const TELNET_SE = 240;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const hasMeaningfulTelnetOutput = (value: string): boolean => /[a-z0-9]/i.test(value) || /[>#%$]$/.test(value.trim());

const hasTelnetFailureMarker = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  return TELNET_FAILURE_MARKERS.some((marker) => normalized.includes(marker));
};

const hasTelnetBusyMarker = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  return TELNET_BUSY_MARKERS.some((marker) => normalized.includes(marker));
};

// A peer-initiated close (FIN/RST) is a normal end-of-stream for our read loop,
// not an error: the c64u telnet server routinely sends its banner (or the
// "Too many connections" notice) and immediately closes the socket. Once the
// native transport has seen the close it also rejects the NEXT read with a
// "Not connected" (DISCONNECTED) error. Both must be treated as end-of-stream so
// the text we already collected is classified normally, instead of the close
// propagating out of the probe as a hard failure (Degraded badge + spurious
// "Telnet request failed" problem for a device that answered us).
const isBenignTelnetClose = (error: unknown): boolean => {
  const code = (error as { code?: string } | undefined)?.code;
  if (code === "CONNECTION_CLOSED" || code === "DISCONNECTED") return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /connection closed|not connected|disconnected|socket got closed|connection reset|econnreset/i.test(message);
};

const createAbortError = () => new DOMException("Aborted", "AbortError");

const looksLikePasswordEcho = (value: string): boolean => {
  const stripped = value.trim();
  return Boolean(stripped) && /^[*]+$/.test(stripped);
};

const mergeVisibleTelnetText = (existing: string, chunk: string): string => {
  const normalizedChunk = chunk.replace(/\s+/g, " ").trim();
  if (!normalizedChunk || looksLikePasswordEcho(normalizedChunk)) {
    return existing;
  }
  if (!existing || looksLikePasswordEcho(existing)) {
    return normalizedChunk;
  }
  return `${existing} ${normalizedChunk}`.trim();
};

const collectTelnetVisibleBytes = async (transport: TelnetTransport, chunk: Uint8Array): Promise<Uint8Array> => {
  const visible: number[] = [];

  for (let index = 0; index < chunk.length; index += 1) {
    const byte = chunk[index];
    if (byte !== TELNET_IAC) {
      visible.push(byte);
      continue;
    }

    const command = chunk[index + 1];
    if (command == null) {
      break;
    }

    if (command === TELNET_IAC) {
      visible.push(TELNET_IAC);
      index += 1;
      continue;
    }

    if (command === TELNET_DO || command === TELNET_DONT || command === TELNET_WILL || command === TELNET_WONT) {
      const option = chunk[index + 2];
      if (option == null) {
        break;
      }
      await transport.send(
        Uint8Array.from([
          TELNET_IAC,
          command === TELNET_DO || command === TELNET_DONT ? TELNET_WONT : TELNET_DONT,
          option,
        ]),
      );
      index += 2;
      continue;
    }

    if (command === TELNET_SB) {
      index += 2;
      while (index + 1 < chunk.length) {
        if (chunk[index] === TELNET_IAC && chunk[index + 1] === TELNET_SE) {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }

    index += 1;
  }

  return Uint8Array.from(visible);
};

const readTelnetVisibleText = async (
  transport: TelnetTransport,
  signal: AbortSignal,
  options: {
    maxEmptyReads?: number;
    initialTimeoutMs?: number;
    quietTimeoutMs?: number;
  } = {},
): Promise<string> => {
  const maxEmptyReads = options.maxEmptyReads ?? TELNET_MAX_EMPTY_READS;
  const initialTimeoutMs = options.initialTimeoutMs ?? TELNET_IDLE_TIMEOUT_MS;
  const quietTimeoutMs = options.quietTimeoutMs ?? TELNET_POST_DATA_IDLE_TIMEOUT_MS;
  let emptyReads = 0;
  let sawData = false;
  let visibleText = "";

  while (emptyReads < maxEmptyReads) {
    if (signal.aborted) {
      throw createAbortError();
    }

    let payload: Uint8Array;
    try {
      payload = await transport.read(sawData ? quietTimeoutMs : initialTimeoutMs);
    } catch (error) {
      // Peer closed the socket (FIN/RST) — normal end-of-stream. Stop reading and
      // hand back whatever visible text we already collected so the caller can
      // classify it, rather than turning a graceful device close into a probe
      // failure. A genuine transport fault (timeout is already swallowed to an
      // empty read inside the transport) still propagates.
      if (isBenignTelnetClose(error)) {
        break;
      }
      throw error;
    }
    if (payload.length === 0) {
      emptyReads += 1;
      continue;
    }

    sawData = true;
    emptyReads = 0;
    const visibleBytes = await collectTelnetVisibleBytes(transport, payload);
    if (visibleBytes.length > 0) {
      visibleText = mergeVisibleTelnetText(visibleText, textDecoder.decode(visibleBytes));
    }
  }

  return visibleText;
};

const authenticateTelnetIfNeeded = async (
  transport: TelnetTransport,
  signal: AbortSignal,
  password?: string,
): Promise<TelnetAuthenticationResult> => {
  if (!password) {
    return {
      visibleText: "",
      passwordPromptSeen: false,
      passwordSent: false,
    };
  }

  const prompt = await readTelnetVisibleText(transport, signal, { maxEmptyReads: 2 });
  if (!prompt.toLowerCase().includes(TELNET_PASSWORD_PROMPT)) {
    return {
      visibleText: prompt,
      passwordPromptSeen: false,
      passwordSent: false,
    };
  }

  await transport.send(textEncoder.encode(`${password}${TELNET_AUTH_ENTER}`));

  let response = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const chunk = await readTelnetVisibleText(transport, signal, {
      maxEmptyReads: TELNET_LOGIN_MAX_EMPTY_READS,
      initialTimeoutMs: TELNET_LOGIN_INITIAL_TIMEOUT_MS,
      quietTimeoutMs: TELNET_LOGIN_QUIET_TIMEOUT_MS,
    });
    response = mergeVisibleTelnetText(response, chunk);
    const normalized = response.toLowerCase();
    if (hasTelnetFailureMarker(normalized) || normalized.includes(TELNET_PASSWORD_PROMPT)) {
      throw new Error(`Authentication failed for ${response.slice(0, 120) || "telnet login"}`);
    }
    if (response && !looksLikePasswordEcho(response)) {
      return {
        visibleText: response,
        passwordPromptSeen: true,
        passwordSent: true,
      };
    }
  }

  return {
    visibleText: response,
    passwordPromptSeen: true,
    passwordSent: true,
  };
};

const probeTelnet = async (signal: AbortSignal, runtime: ProbeRuntime): Promise<HealthCheckProbeRecord> => {
  const startMs = Date.now();
  const connectTimeoutMs = resolveTelnetProbeTimeoutMs(Boolean(runtime.password));
  const transport = createTelnetClient({ connectTimeoutMs });
  const traceAction = {
    correlationId: `health-check-telnet-${startMs}`,
    origin: "system" as const,
    name: "health-check.telnet",
    componentName: "HealthCheckEngine",
  };
  let authResult: TelnetAuthenticationResult = {
    visibleText: "",
    passwordPromptSeen: false,
    passwordSent: false,
  };
  let finalVisibleText = "";

  try {
    return await withTelnetInteraction(
      {
        actionId: "health-check",
        intent: runtime.intent,
        action: traceAction,
        host: runtime.host,
        port: runtime.telnetPort,
      },
      async () => {
        try {
          await transport.connect(runtime.host, runtime.telnetPort);
          authResult = await authenticateTelnetIfNeeded(transport, signal, runtime.password);
          if (signal.aborted) {
            throw createAbortError();
          }

          if (authResult.passwordSent) {
            await transport.send(textEncoder.encode(TELNET_AUTH_ENTER));
          }
          finalVisibleText = mergeVisibleTelnetText(
            authResult.visibleText,
            await readTelnetVisibleText(transport, signal, {
              maxEmptyReads: TELNET_MAX_EMPTY_READS,
              initialTimeoutMs: TELNET_IDLE_TIMEOUT_MS,
              quietTimeoutMs: TELNET_POST_DATA_IDLE_TIMEOUT_MS,
            }),
          );
          const elapsedMs = Date.now() - startMs;
          addLog("debug", "Health check TELNET probe banner", {
            host: runtime.host,
            port: runtime.telnetPort,
            elapsedMs,
            visibleText: finalVisibleText.slice(0, 120),
            connectTimeoutMs,
          });

          const result = hasTelnetBusyMarker(finalVisibleText)
            ? makeRecord(
                "TELNET",
                "Skipped",
                elapsedMs,
                "Telnet server busy (too many connections) — device reachable, no free session slot",
                startMs,
              )
            : hasTelnetFailureMarker(finalVisibleText)
              ? makeRecord("TELNET", "Fail", elapsedMs, "telnet failure marker present", startMs)
              : hasMeaningfulTelnetOutput(finalVisibleText)
                ? makeRecord("TELNET", "Success", elapsedMs, null, startMs)
                : makeRecord("TELNET", "Fail", elapsedMs, "No telnet response", startMs);

          recordTelnetOperation(traceAction, {
            actionId: "health-check",
            actionLabel: "Health check TELNET probe",
            menuPath: ["Diagnostics", "Health check"],
            hostname: runtime.host,
            port: runtime.telnetPort,
            durationMs: elapsedMs,
            // Only a genuine Fail counts against the TELNET contributor; a benign
            // "device busy" Skip is recorded as a reachable success so it never
            // degrades the badge or surfaces as a diagnostics problem.
            result: result.outcome === "Fail" ? "failure" : "success",
            error: result.outcome === "Fail" && result.reason ? new Error(result.reason) : null,
            requestPayload: {
              steps: [
                { type: "connect", host: runtime.host, port: runtime.telnetPort },
                ...(authResult.passwordSent ? [{ type: "authenticate", passwordSent: true } as const] : []),
                ...(authResult.passwordSent ? [{ type: "send-raw", data: TELNET_AUTH_ENTER } as const] : []),
              ],
            },
            responsePayload: {
              steps: [
                ...(authResult.visibleText ? [{ type: "visible-text", text: authResult.visibleText } as const] : []),
                ...(finalVisibleText && finalVisibleText !== authResult.visibleText
                  ? [{ type: "visible-text", text: finalVisibleText } as const]
                  : []),
              ],
            },
          });

          return result;
        } catch (error) {
          recordTelnetOperation(traceAction, {
            actionId: "health-check",
            actionLabel: "Health check TELNET probe",
            menuPath: ["Diagnostics", "Health check"],
            hostname: runtime.host,
            port: runtime.telnetPort,
            durationMs: Date.now() - startMs,
            result: "failure",
            error: error as Error,
            requestPayload: {
              steps: [
                { type: "connect", host: runtime.host, port: runtime.telnetPort },
                ...(authResult.passwordSent ? [{ type: "authenticate", passwordSent: true } as const] : []),
                ...(authResult.passwordSent ? [{ type: "send-raw", data: TELNET_AUTH_ENTER } as const] : []),
              ],
            },
            responsePayload: {
              steps: [
                ...(authResult.visibleText ? [{ type: "visible-text", text: authResult.visibleText } as const] : []),
                ...(finalVisibleText && finalVisibleText !== authResult.visibleText
                  ? [{ type: "visible-text", text: finalVisibleText } as const]
                  : []),
              ],
            },
          });
          throw error;
        }
      },
    );
  } catch (error) {
    if (isAbortLike(error) || isTimeoutLike(error)) {
      throw error;
    }
    const msg = (error as Error).message;
    addLog(probeFailureLevel(msg), "Health check TELNET probe failed", { error: msg });
    return makeRecord("TELNET", probeFailureOutcome(msg), Date.now() - startMs, msg.slice(0, 80), startMs);
  } finally {
    try {
      await transport.disconnect();
    } catch (error) {
      addLog("warn", "Health check TELNET disconnect failed", {
        error: error instanceof Error ? error.message : String(error ?? "Unknown Telnet disconnect failure"),
      });
    }
  }
};

const lifecycleFromRecord = (
  outcome: HealthCheckProbeOutcome,
): Extract<HealthCheckProbeLifecycle, "SUCCESS" | "FAILED" | "CANCELLED"> => {
  if (outcome === "Success") return "SUCCESS";
  if (outcome === "Fail") return "FAILED";
  return "CANCELLED";
};

const runProbe = async <T>(
  run: ActiveRun,
  probe: HealthCheckProbeType,
  execute: (signal: AbortSignal, onDispatch: () => void) => Promise<T>,
  normalize: (value: T) => ProbeExecution,
  timeoutCeilingMs: number = PROBE_TIMEOUT_MS[probe],
): Promise<ProbeExecution> => {
  const startedAt = new Date().toISOString();
  setProbeLifecycle(
    probe,
    "RUNNING",
    {
      startedAt,
      endedAt: null,
      durationMs: null,
      outcome: null,
    },
    null,
  );

  const remainingBudgetMs = Math.max(1, run.deadlineMs - Date.now());
  const timeoutMs = Math.min(timeoutCeilingMs, remainingBudgetMs);

  try {
    const value = await withProbeTimeout((onDispatch) => execute(run.controller.signal, onDispatch), {
      timeoutMs,
      timeoutMessage: (ms) => `${probe} timed out after ${ms}ms`,
      queueBudgetMs: DISPATCH_TIMED_PROBES.has(probe) ? remainingBudgetMs : undefined,
    });
    if (!isCurrentRun(run.token)) {
      return {
        record: makeRecord(probe, "Skipped", null, "Superseded by a newer health check run", Date.now()),
        lifecycle: "CANCELLED",
      };
    }
    const normalized = normalize(value);
    const endedAt = new Date().toISOString();
    setProbeLifecycle(
      probe,
      normalized.lifecycle,
      {
        outcome: normalized.record.outcome,
        endedAt,
        durationMs: normalized.record.durationMs,
      },
      normalized.record.reason,
    );
    updateLiveProbes({
      ...(getHealthCheckStateSnapshot().liveProbes ?? {}),
      [probe]: normalized.record,
    });
    return normalized;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error ?? `${probe} failed`);
    const timeout = isTimeoutLike(error);
    const cancelled = isAbortLike(error) || !isCurrentRun(run.token);
    const record = makeRecord(probe, timeout ? "Fail" : "Skipped", timeout ? timeoutMs : null, reason, Date.now());
    const lifecycle: ProbeExecution["lifecycle"] = timeout ? "TIMEOUT" : cancelled ? "CANCELLED" : "FAILED";
    const endedAt = new Date().toISOString();
    setProbeLifecycle(
      probe,
      lifecycle,
      {
        outcome: record.outcome,
        endedAt,
        durationMs: record.durationMs,
      },
      reason,
    );
    updateLiveProbes({
      ...(getHealthCheckStateSnapshot().liveProbes ?? {}),
      [probe]: record,
    });
    return { record, lifecycle };
  }
};

const setSkippedProbe = (probe: HealthCheckProbeType, reason: string): ProbeExecution => {
  const record = makeRecord(probe, "Skipped", null, reason, Date.now());
  const endedAt = new Date().toISOString();
  setProbeLifecycle(
    probe,
    "CANCELLED",
    {
      startedAt: getHealthCheckStateSnapshot().probeStates[probe].startedAt ?? endedAt,
      endedAt,
      durationMs: null,
      outcome: record.outcome,
    },
    reason,
  );
  updateLiveProbes({
    ...(getHealthCheckStateSnapshot().liveProbes ?? {}),
    [probe]: record,
  });
  return { record, lifecycle: "CANCELLED" };
};

const buildLocalProbeStates = () => resetHealthCheckProbeStates();

const cloneProbeStates = (probeStates: Record<HealthCheckProbeType, HealthCheckProbeExecutionState>) => ({
  REST: { ...probeStates.REST },
  FTP: { ...probeStates.FTP },
  TELNET: { ...probeStates.TELNET },
  CONFIG: { ...probeStates.CONFIG },
  RASTER: { ...probeStates.RASTER },
  JIFFY: { ...probeStates.JIFFY },
});

const computeProbeLatencyPercentiles = (
  records: Record<HealthCheckProbeType, HealthCheckProbeRecord>,
): { p50: number; p90: number; p99: number } => {
  const durations = Object.values(records)
    .map((record) => record.durationMs)
    .filter((value): value is number => value !== null && Number.isFinite(value))
    .sort((left, right) => left - right);

  if (durations.length === 0) {
    return { p50: 0, p90: 0, p99: 0 };
  }

  const percentile = (ratio: number) =>
    durations[Math.min(durations.length - 1, Math.floor((durations.length - 1) * ratio))];

  return {
    p50: percentile(0.5),
    p90: percentile(0.9),
    p99: percentile(0.99),
  };
};

const buildRunResult = (args: {
  runId: string;
  startTimestamp: string;
  endTimestamp: string;
  totalDurationMs: number;
  rest: ProbeExecution;
  ftp: ProbeExecution;
  telnet: ProbeExecution;
  config: ProbeExecution;
  raster: ProbeExecution;
  jiffy: ProbeExecution;
  deviceInfo?: HealthCheckRunResult["deviceInfo"];
  uptimeSeconds?: number | null;
  connectivity?: ConnectivityState;
  latency?: { p50: number; p90: number; p99: number };
}): HealthCheckRunResult => {
  const contributors = {
    App: {
      state:
        args.jiffy.lifecycle === "FAILED" ||
        args.config.lifecycle === "FAILED" ||
        args.telnet.lifecycle === "FAILED" ||
        args.jiffy.lifecycle === "TIMEOUT" ||
        args.config.lifecycle === "TIMEOUT" ||
        args.telnet.lifecycle === "TIMEOUT"
          ? ("Degraded" as const)
          : args.jiffy.lifecycle === "CANCELLED" &&
              args.config.lifecycle === "CANCELLED" &&
              args.telnet.lifecycle === "CANCELLED"
            ? ("Idle" as const)
            : ("Healthy" as const),
      problemCount: 0,
      totalOperations: 0,
      failedOperations: 0,
    },
    REST: {
      state:
        args.rest.lifecycle === "FAILED" || args.rest.lifecycle === "TIMEOUT"
          ? ("Unhealthy" as const)
          : args.rest.lifecycle === "SUCCESS"
            ? ("Healthy" as const)
            : ("Idle" as const),
      problemCount: 0,
      totalOperations: 0,
      failedOperations: 0,
    },
    FTP: {
      state:
        args.ftp.lifecycle === "FAILED" || args.ftp.lifecycle === "TIMEOUT"
          ? ("Unhealthy" as const)
          : args.ftp.lifecycle === "SUCCESS"
            ? ("Healthy" as const)
            : ("Idle" as const),
      problemCount: 0,
      totalOperations: 0,
      failedOperations: 0,
    },
    TELNET: {
      state:
        args.telnet.lifecycle === "FAILED" || args.telnet.lifecycle === "TIMEOUT"
          ? ("Unhealthy" as const)
          : args.telnet.lifecycle === "SUCCESS"
            ? ("Healthy" as const)
            : ("Idle" as const),
      problemCount: 0,
      totalOperations: 0,
      failedOperations: 0,
    },
  };

  const connectivity = args.connectivity ?? deriveConnectivityState(getConnectionSnapshot().state);
  const overallHealth = rollUpHealth(
    contributors,
    connectivity,
    getDeclinedServices(getConnectedDeviceIdentity().uniqueId),
  );
  const latency = args.latency ?? computeLatencyPercentiles();
  const probes = {
    REST: args.rest.record,
    FTP: args.ftp.record,
    TELNET: args.telnet.record,
    CONFIG: args.config.record,
    RASTER: args.raster.record,
    JIFFY: args.jiffy.record,
  };

  return {
    runId: args.runId,
    startTimestamp: args.startTimestamp,
    endTimestamp: args.endTimestamp,
    totalDurationMs: args.totalDurationMs,
    overallHealth,
    connectivity,
    probes,
    latency: { p50: latency.p50, p90: latency.p90, p99: latency.p99 },
    deviceInfo: args.deviceInfo ? { ...args.deviceInfo, uptimeSeconds: args.uptimeSeconds ?? null } : undefined,
  };
};

export const runConnectivityProbeForTarget = async (
  target: HealthCheckTarget,
  options: {
    signal?: AbortSignal;
    context?: HealthCheckRunContext;
  } = {},
): Promise<HealthCheckRunResult> => {
  const runId = generateRunId();
  const startTimestamp = new Date().toISOString();
  const startedAtMs = Date.now();
  const runContext = normalizeHealthCheckRunContext({
    ...options,
    context: options.context ?? HEALTH_CHECK_CONTEXTS.backgroundMaintenance,
  });
  const runtime = buildProbeRuntime(runContext, target);
  const controller = new AbortController();
  const outerSignal = options.signal;
  const abortFromOuter = () => controller.abort(outerSignal?.reason);

  if (outerSignal) {
    if (outerSignal.aborted) {
      controller.abort(outerSignal.reason);
    } else {
      outerSignal.addEventListener("abort", abortFromOuter, { once: true });
    }
  }

  const skippedProbe = (probe: Exclude<HealthCheckProbeType, "REST">, reason: string): ProbeExecution => ({
    record: makeRecord(probe, "Skipped", null, reason, Date.now()),
    lifecycle: "CANCELLED",
  });

  try {
    const { record, deviceInfo } = await withProbeTimeout(
      (onDispatch) => probeRest(controller.signal, runtime, onDispatch),
      {
        timeoutMs: PROBE_TIMEOUT_MS.REST,
        timeoutMessage: (ms) => `REST timed out after ${ms}ms`,
        queueBudgetMs: GLOBAL_RUN_TIMEOUT_MS,
      },
    );
    const rest: ProbeExecution = {
      record,
      lifecycle: lifecycleFromRecord(record.outcome),
      deviceInfo,
    };
    const endTimestamp = new Date().toISOString();
    const skipReason = "Skipped: lightweight background connectivity probe";
    const ftp = skippedProbe("FTP", skipReason);
    const telnet = skippedProbe("TELNET", skipReason);
    const config = skippedProbe("CONFIG", skipReason);
    const raster = skippedProbe("RASTER", skipReason);
    const jiffy = skippedProbe("JIFFY", skipReason);

    return buildRunResult({
      runId,
      startTimestamp,
      endTimestamp,
      totalDurationMs: Date.now() - startedAtMs,
      rest,
      ftp,
      telnet,
      config,
      raster,
      jiffy,
      deviceInfo: rest.deviceInfo,
      uptimeSeconds: null,
      connectivity: rest.lifecycle === "SUCCESS" ? "Online" : "Offline",
      latency: computeProbeLatencyPercentiles({
        REST: rest.record,
        FTP: ftp.record,
        TELNET: telnet.record,
        CONFIG: config.record,
        RASTER: raster.record,
        JIFFY: jiffy.record,
      }),
    });
  } finally {
    if (outerSignal) {
      outerSignal.removeEventListener("abort", abortFromOuter);
    }
  }
};

export const runHealthCheckForTarget = async (
  target: HealthCheckTarget,
  options: {
    signal?: AbortSignal;
    mode?: HealthCheckTargetRunMode;
    context?: HealthCheckRunContext;
    onProgress?: (snapshot: HealthCheckProgressSnapshot) => void;
  } = {},
): Promise<HealthCheckRunResult> => {
  const runId = generateRunId();
  const startTimestamp = new Date().toISOString();
  const startedAtMs = Date.now();
  const deadlineMs = startedAtMs + GLOBAL_RUN_TIMEOUT_MS;
  const runContext = normalizeHealthCheckRunContext(options);
  const runtime = buildProbeRuntime(runContext, target);
  const controller = new AbortController();
  const probeStates = buildLocalProbeStates();
  const liveProbes: Partial<Record<HealthCheckProbeType, HealthCheckProbeRecord>> = {};
  const outerSignal = options.signal;
  const abortFromOuter = () => controller.abort(outerSignal?.reason);

  if (outerSignal) {
    if (outerSignal.aborted) {
      controller.abort(outerSignal.reason);
    } else {
      outerSignal.addEventListener("abort", abortFromOuter, { once: true });
    }
  }

  const emitProgress = () => {
    options.onProgress?.({
      liveProbes: { ...liveProbes },
      probeStates: cloneProbeStates(probeStates),
    });
  };

  const setLocalProbeLifecycle = (
    probe: HealthCheckProbeType,
    nextState: HealthCheckProbeLifecycle,
    updates: Partial<HealthCheckProbeExecutionState>,
    reason: string | null,
  ) => {
    probeStates[probe] = {
      ...probeStates[probe],
      ...updates,
      state: nextState,
      reason,
    };
  };

  const setLocalSkippedProbe = (probe: HealthCheckProbeType, reason: string): ProbeExecution => {
    const endedAt = new Date().toISOString();
    const record = makeRecord(probe, "Skipped", null, reason, Date.now());
    setLocalProbeLifecycle(
      probe,
      "CANCELLED",
      {
        startedAt: probeStates[probe].startedAt ?? endedAt,
        endedAt,
        durationMs: null,
        outcome: record.outcome,
      },
      reason,
    );
    liveProbes[probe] = record;
    emitProgress();
    return { record, lifecycle: "CANCELLED" };
  };

  const runLocalProbe = async <T>(
    probe: HealthCheckProbeType,
    execute: (signal: AbortSignal, onDispatch: () => void) => Promise<T>,
    normalize: (value: T) => ProbeExecution,
    timeoutCeilingMs: number = PROBE_TIMEOUT_MS[probe],
  ): Promise<ProbeExecution> => {
    const startedAt = new Date().toISOString();
    setLocalProbeLifecycle(
      probe,
      "RUNNING",
      {
        startedAt,
        endedAt: null,
        durationMs: null,
        outcome: null,
      },
      null,
    );
    emitProgress();

    const remainingBudgetMs = Math.max(1, deadlineMs - Date.now());
    const timeoutMs = Math.min(timeoutCeilingMs, remainingBudgetMs);

    try {
      const value = await withProbeTimeout((onDispatch) => execute(controller.signal, onDispatch), {
        timeoutMs,
        timeoutMessage: (ms) => `${probe} timed out after ${ms}ms`,
        queueBudgetMs: DISPATCH_TIMED_PROBES.has(probe) ? remainingBudgetMs : undefined,
      });
      const normalized = normalize(value);
      liveProbes[probe] = normalized.record;
      setLocalProbeLifecycle(
        probe,
        normalized.lifecycle,
        {
          outcome: normalized.record.outcome,
          endedAt: new Date().toISOString(),
          durationMs: normalized.record.durationMs,
        },
        normalized.record.reason,
      );
      emitProgress();
      return normalized;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error ?? `${probe} failed`);
      const timeout = isTimeoutLike(error);
      const cancelled = isAbortLike(error) || controller.signal.aborted;
      const record = makeRecord(probe, timeout ? "Fail" : "Skipped", timeout ? timeoutMs : null, reason, Date.now());
      const lifecycle: ProbeExecution["lifecycle"] = timeout ? "TIMEOUT" : cancelled ? "CANCELLED" : "FAILED";
      liveProbes[probe] = record;
      setLocalProbeLifecycle(
        probe,
        lifecycle,
        {
          outcome: record.outcome,
          endedAt: new Date().toISOString(),
          durationMs: record.durationMs,
        },
        reason,
      );
      emitProgress();
      if (cancelled) {
        throw error;
      }
      return { record, lifecycle };
    }
  };

  try {
    const rest = await runLocalProbe(
      "REST",
      (signal, onDispatch) => probeRest(signal, runtime, onDispatch),
      ({ record, deviceInfo }) => ({
        record,
        lifecycle: lifecycleFromRecord(record.outcome),
        deviceInfo,
      }),
      PROBE_TIMEOUT_MS.REST,
    );
    const restFailed = rest.lifecycle === "FAILED" || rest.lifecycle === "TIMEOUT";

    const ftp = restFailed
      ? setLocalSkippedProbe("FTP", "Skipped: REST probe failed")
      : await runLocalProbe(
          "FTP",
          async () => probeFtp(runtime),
          (record) => ({
            record,
            lifecycle: lifecycleFromRecord(record.outcome),
          }),
        );

    const telnet = restFailed
      ? setLocalSkippedProbe("TELNET", "Skipped: REST probe failed")
      : runContext.telnetProbePolicy === "skip"
        ? setLocalSkippedProbe(
            "TELNET",
            `Skipped: ${runContext.context} does not probe Telnet (reduces device session churn)`,
          )
        : await runLocalProbe(
            "TELNET",
            (signal) => probeTelnet(signal, runtime),
            (record) => ({
              record,
              lifecycle: lifecycleFromRecord(record.outcome),
            }),
            resolveTelnetProbeTimeoutMs(Boolean(runtime.password)),
          );

    const config = restFailed
      ? setLocalSkippedProbe("CONFIG", "Skipped: REST probe failed")
      : runContext.configPulsePolicy === "read-only"
        ? setLocalSkippedProbe("CONFIG", `Skipped: ${runContext.context} health check is read-only`)
        : await runLocalProbe(
            "CONFIG",
            (signal) => probeConfig(signal, runtime),
            (record) => ({
              record,
              lifecycle: lifecycleFromRecord(record.outcome),
            }),
          );

    const raster = restFailed
      ? setLocalSkippedProbe("RASTER", "Skipped: REST probe failed")
      : await runLocalProbe(
          "RASTER",
          (signal, onDispatch) => probeRaster(signal, runtime, onDispatch),
          (record) => ({
            record,
            lifecycle: lifecycleFromRecord(record.outcome),
          }),
        );

    const jiffy = restFailed
      ? setLocalSkippedProbe("JIFFY", "Skipped: REST probe failed")
      : await runLocalProbe(
          "JIFFY",
          (signal, onDispatch) => probeJiffy(signal, runtime, onDispatch),
          ({ record, uptimeSeconds }) => ({
            record,
            lifecycle: lifecycleFromRecord(record.outcome),
            uptimeSeconds,
          }),
        );

    const endTimestamp = new Date().toISOString();
    const result = buildRunResult({
      runId,
      startTimestamp,
      endTimestamp,
      totalDurationMs: Date.now() - startedAtMs,
      rest,
      ftp,
      telnet,
      config,
      raster,
      jiffy,
      deviceInfo: rest.deviceInfo,
      uptimeSeconds: jiffy.uptimeSeconds,
      connectivity: rest.lifecycle === "SUCCESS" ? "Online" : "Offline",
      latency: computeProbeLatencyPercentiles({
        REST: rest.record,
        FTP: ftp.record,
        TELNET: telnet.record,
        CONFIG: config.record,
        RASTER: raster.record,
        JIFFY: jiffy.record,
      }),
    });

    return result;
  } finally {
    if (outerSignal) {
      outerSignal.removeEventListener("abort", abortFromOuter);
    }
  }
};

const recordHealthHistory = (result: HealthCheckRunResult) => {
  pushHealthHistoryEntry({
    timestamp: result.startTimestamp,
    overallHealth: result.overallHealth,
    durationMs: result.totalDurationMs,
    probes: {
      rest: {
        outcome: result.probes.REST.outcome,
        durationMs: result.probes.REST.durationMs,
        reason: result.probes.REST.reason,
      },
      jiffy: {
        outcome: result.probes.JIFFY.outcome,
        durationMs: result.probes.JIFFY.durationMs,
        reason: result.probes.JIFFY.reason,
      },
      raster: {
        outcome: result.probes.RASTER.outcome,
        durationMs: result.probes.RASTER.durationMs,
        reason: result.probes.RASTER.reason,
      },
      config: {
        outcome: result.probes.CONFIG.outcome,
        durationMs: result.probes.CONFIG.durationMs,
        reason: result.probes.CONFIG.reason,
      },
      ftp: {
        outcome: result.probes.FTP.outcome,
        durationMs: result.probes.FTP.durationMs,
        reason: result.probes.FTP.reason,
      },
      telnet: {
        outcome: result.probes.TELNET.outcome,
        durationMs: result.probes.TELNET.durationMs,
        reason: result.probes.TELNET.reason,
      },
    },
    latency: result.latency,
  });
};

export const recoverStaleHealthCheckRun = (reason = "Health check run exceeded its allowed lifetime"): boolean => {
  const snapshot = getHealthCheckStateSnapshot();
  if (snapshot.runState !== "RUNNING" || snapshot.staleAfterMs === null || Date.now() <= snapshot.staleAfterMs) {
    return false;
  }
  return cancelActiveRun("TIMEOUT", reason);
};

export const cancelHealthCheck = (reason = "Canceled by user"): boolean => cancelActiveRun("CANCELLED", reason);

export const runHealthCheck = async (
  onProbeProgress?: (partial: Partial<Record<HealthCheckProbeType, HealthCheckProbeRecord>>) => void,
): Promise<HealthCheckRunResult | null> => {
  if (activeRun) {
    cancelActiveRun("CANCELLED", "Superseded by a new health check run");
  }

  const token = Symbol("health-check-run");
  const runId = generateRunId();
  const startTimestamp = new Date().toISOString();
  const startedAtMs = Date.now();
  const run: ActiveRun = {
    token,
    runId,
    controller: new AbortController(),
    startedAtMs,
    deadlineMs: startedAtMs + GLOBAL_RUN_TIMEOUT_MS,
  };
  activeRun = run;

  setHealthCheckStateSnapshot({
    running: true,
    runState: "RUNNING",
    currentRunId: runId,
    startedAt: startTimestamp,
    endedAt: null,
    staleAfterMs: run.deadlineMs + STALE_RUN_GRACE_MS,
    lastTransitionReason: null,
    liveProbes: {},
    probeStates: buildProbeStates(),
  });
  appendHealthCheckTransition({
    timestamp: startTimestamp,
    scope: "run",
    target: runId,
    from: getHealthCheckStateSnapshot().runState === "RUNNING" ? "IDLE" : getHealthCheckStateSnapshot().runState,
    to: "RUNNING",
    reason: null,
  });

  const publishProgress = (partial: Partial<Record<HealthCheckProbeType, HealthCheckProbeRecord>>) => {
    onProbeProgress?.(partial);
    updateLiveProbes(partial);
  };

  try {
    addLog("info", "Health check started", { runId });
    const runtime = buildProbeRuntime(HEALTH_CHECK_CONTEXTS.manualDiagnostics);

    const rest = await runProbe(
      run,
      "REST",
      (signal, onDispatch) => probeRest(signal, runtime, onDispatch),
      ({ record, deviceInfo }) => ({
        record,
        lifecycle: lifecycleFromRecord(record.outcome),
        deviceInfo,
      }),
      PROBE_TIMEOUT_MS.REST,
    );
    publishProgress({ ...(getHealthCheckStateSnapshot().liveProbes ?? {}), REST: rest.record });

    const restFailed = rest.lifecycle === "FAILED" || rest.lifecycle === "TIMEOUT";

    const ftp = restFailed
      ? setSkippedProbe("FTP", "Skipped: REST probe failed")
      : await runProbe(
          run,
          "FTP",
          async () => probeFtp(runtime),
          (record) => ({
            record,
            lifecycle: lifecycleFromRecord(record.outcome),
          }),
        );
    publishProgress({ ...(getHealthCheckStateSnapshot().liveProbes ?? {}), FTP: ftp.record });

    const telnet = restFailed
      ? setSkippedProbe("TELNET", "Skipped: REST probe failed")
      : await runProbe(
          run,
          "TELNET",
          (signal) => probeTelnet(signal, runtime),
          (record) => ({
            record,
            lifecycle: lifecycleFromRecord(record.outcome),
          }),
          resolveTelnetProbeTimeoutMs(Boolean(runtime.password)),
        );
    publishProgress({ ...(getHealthCheckStateSnapshot().liveProbes ?? {}), TELNET: telnet.record });

    const config = restFailed
      ? setSkippedProbe("CONFIG", "Skipped: REST probe failed")
      : await runProbe(
          run,
          "CONFIG",
          (signal) => probeConfig(signal, runtime),
          (record) => ({
            record,
            lifecycle: lifecycleFromRecord(record.outcome),
          }),
        );
    publishProgress({ ...(getHealthCheckStateSnapshot().liveProbes ?? {}), CONFIG: config.record });

    const raster = restFailed
      ? setSkippedProbe("RASTER", "Skipped: REST probe failed")
      : await runProbe(
          run,
          "RASTER",
          (signal, onDispatch) => probeRaster(signal, runtime, onDispatch),
          (record) => ({
            record,
            lifecycle: lifecycleFromRecord(record.outcome),
          }),
        );
    publishProgress({ ...(getHealthCheckStateSnapshot().liveProbes ?? {}), RASTER: raster.record });

    const jiffy = restFailed
      ? setSkippedProbe("JIFFY", "Skipped: REST probe failed")
      : await runProbe(
          run,
          "JIFFY",
          (signal, onDispatch) => probeJiffy(signal, runtime, onDispatch),
          ({ record, uptimeSeconds }) => ({
            record,
            lifecycle: lifecycleFromRecord(record.outcome),
            uptimeSeconds,
          }),
        );
    publishProgress({ ...(getHealthCheckStateSnapshot().liveProbes ?? {}), JIFFY: jiffy.record });

    if (!isCurrentRun(token)) {
      return null;
    }

    const endTimestamp = new Date().toISOString();
    const totalDurationMs = Date.now() - startedAtMs;
    const result = buildRunResult({
      runId,
      startTimestamp,
      endTimestamp,
      totalDurationMs,
      rest,
      ftp,
      telnet,
      config,
      raster,
      jiffy,
      deviceInfo: rest.deviceInfo,
      uptimeSeconds: jiffy.uptimeSeconds,
    });

    recordHealthHistory(result);

    const terminalRunState: HealthCheckRunLifecycle = [rest, ftp, telnet, config, raster, jiffy].some(
      (probe) => probe.lifecycle === "TIMEOUT",
    )
      ? "TIMEOUT"
      : [rest, ftp, telnet, config, raster, jiffy].some((probe) => probe.lifecycle === "FAILED")
        ? "FAILED"
        : "COMPLETED";

    addLog("info", "Health check completed", {
      runId,
      overallHealth: result.overallHealth,
      durationMs: totalDurationMs,
      outcomes: Object.fromEntries(Object.entries(result.probes).map(([key, value]) => [key, value.outcome])),
      runState: terminalRunState,
    });

    activeRun = null;
    setRunLifecycle(terminalRunState, terminalRunState === "TIMEOUT" ? "Health check timed out" : null, {
      currentRunId: runId,
      endedAt: endTimestamp,
      staleAfterMs: null,
      latestResult: result,
      liveProbes: null,
    });

    return result;
  } catch (error) {
    if (!isCurrentRun(token)) {
      addLog("debug", "Ignored stale health check failure after a newer run became active", {
        runId,
        error: error instanceof Error ? error.message : String(error ?? "unknown error"),
        stack: error instanceof Error ? (error.stack ?? null) : null,
      });
      return null;
    }
    const message = error instanceof Error ? error.message : String(error ?? "Health check failed");
    activeRun = null;
    setRunLifecycle(isTimeoutLike(error) ? "TIMEOUT" : isAbortLike(error) ? "CANCELLED" : "FAILED", message, {
      currentRunId: runId,
      endedAt: new Date().toISOString(),
      staleAfterMs: null,
      liveProbes: null,
    });
    addLog("error", "Health check run failed unexpectedly", {
      runId,
      error: message,
      stack: error instanceof Error ? error.stack : null,
    });
    throw error;
  }
};

export const isHealthCheckRunning = (): boolean =>
  activeRun !== null && getHealthCheckStateSnapshot().runState === "RUNNING";
