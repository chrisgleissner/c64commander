/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

// C64 Ultimate REST API Client
import {
  clearPassword as clearStoredPassword,
  getCachedPassword,
  getPassword as loadStoredPassword,
  hasStoredPasswordFlag,
  setPassword as storePassword,
} from "@/lib/secureStorage";
import { getSelectedSavedDevice, updateSelectedSavedDeviceConnection } from "@/lib/savedDevices/store";
import { notifyAuthRequired, notifyAuthSatisfied } from "@/lib/auth/authChallenge";
import {
  isAuthRequiredHttpStatus,
  normalizeTransportError,
  type TransportErrorClass,
} from "@/lib/c64api/transportErrors";
import { handleWebProxyGate } from "@/lib/c64api/webProxyGate";
import { CategoryPresence } from "@/lib/c64api/categoryPresence";
import { screenshotFailure } from "@/lib/c64api/screenshotApi";
import * as streamsApi from "@/lib/c64api/streamsApi";
import type { WifiStreamOptions } from "@/lib/config/streamLinkSettings";
import {
  hasStructuredConfigMetadata,
  mergeListedConfigItems,
  seedConfigItemsFromCache,
  mergeFetchedConfigItems,
} from "@/lib/c64api/configItemsMerge";
import { addErrorLog, addLog, buildErrorLogDetails } from "@/lib/logging";
import { reportFallback } from "@/lib/diagnostics/fallbackReporter";
import { isTransientConnectivityFailure } from "@/lib/uiErrors";
import { getSmokeConfig, isSmokeModeEnabled, isSmokeReadOnlyEnabled } from "@/lib/smoke/smokeMode";
import { isFuzzModeEnabled, isFuzzSafeBaseUrl } from "@/lib/fuzz/fuzzMode";
import { assertDeviceTrafficAllowed } from "@/lib/appMode/deviceTrafficGate";
import { scheduleConfigWrite } from "@/lib/config/configWriteThrottle";
import { loadDeviceSafetyConfig } from "@/lib/config/deviceSafetySettings";
import { FirmwareConfigWriteError } from "@/lib/config/configWriteErrors";
import { extractConfigValue } from "@/lib/config/configValueExtractor";
import { markConfigStoreReplaced, recordConfigWrite } from "@/lib/config/configWriteLedger";
import {
  getConfigCategoryItems,
  validateConfigBatchWrite,
  validateConfigWrite,
} from "@/lib/config/validateConfigWrite";
import { noteConfigWriteForFlash, notePersistedToFlash } from "@/lib/config/configFlashPersistence";
import { normalizeConfigItem } from "@/lib/config/normalizeConfigItem";
import { runWithImplicitAction } from "@/lib/tracing/actionTrace";
import { signalDriveWritten } from "@/lib/c64api/driveWriteSignal";
import {
  DEVICE_NO_ANSWER_PHRASE,
  isDnsFailure,
  isNetworkFailureMessage,
  resolveTransportFailureMessage,
} from "@/lib/c64api/requestFailureMessage";
import { recordRestRequest, recordRestResponse, recordTraceError } from "@/lib/tracing/traceSession";
import { classifyError } from "@/lib/tracing/failureTaxonomy";
import { withRestInteraction, type InteractionIntent } from "@/lib/deviceInteraction/deviceInteractionManager";
import { resolveRestDeviceScope } from "@/lib/deviceInteraction/deviceScope";
import {
  DEFAULT_BASE_URL,
  DEFAULT_DEVICE_HOST,
  DEFAULT_HTTP_PORT,
  DEFAULT_PROXY_URL,
  WEB_PROXY_PATH,
  buildBaseUrlFromDeviceHost,
  getDeviceHostHttpPort,
  getDeviceHostFromBaseUrl,
  hasPersistedDeviceHostConfig,
  isLocalProxy,
  normalizeDeviceHost,
  persistDeviceHostToStorage,
  resolveDeviceHostFromStorage,
  resolvePlatformApiBaseUrl,
  resolvePreferredDeviceHost,
} from "@/lib/c64api/hostConfig";
import { decodeNativeBase64ToArrayBuffer, NULL_BODY_HTTP_STATUSES } from "@/lib/c64api/nativeResponseBody";
import {
  awaitPromiseWithAbortSignal,
  buildReadRequestDedupeKey,
  cloneBudgetValue,
  createAbortError,
  estimateBudgetValueBytes,
  getIdleContext,
  inspectRequestPayload,
  inspectResponsePayload,
  isAbortLikeError,
  normalizeUrlPath,
  wait,
} from "@/lib/c64api/requestRuntime";
import {
  areConfigEnrichmentItemsEqual,
  loadConfigEnrichmentAbsentDomains,
  loadConfigEnrichmentCategory,
  loadConfigEnrichmentNamespaceForHost,
  rememberConfigEnrichmentNamespaceForHost,
  saveConfigEnrichmentAbsentDomains,
  saveConfigEnrichmentCategory,
} from "@/lib/c64api/configEnrichmentCache";
import { notifyConfigEnrichmentContent } from "@/lib/c64api/configEnrichmentContentSignal";
import { notifyConfigEnrichmentNamespaceChange } from "@/lib/c64api/configEnrichmentNamespaceSignal";
import { buildBinaryFingerprint } from "@/lib/binaryFingerprint";
import { TransmissionGuard, type SupportedC64FileType, type TransmissionValidationContext } from "@/lib/fileValidation";
import { collectTraceHeaders } from "@/lib/tracing/payloadPreview";
import { notifyReachable, notifyUnreachable } from "@/lib/connection/reachabilityEvents";
import { readNativeNetworkStatus } from "@/lib/connection/offlineStartup";
import { isNetworkSettling } from "@/lib/connection/networkStatusWatch";
import { getLifecycleState } from "@/lib/appLifecycle";
import { CapacitorHttp } from "@capacitor/core";
import { buildCreateDiskPlan, type CreateDiskArgs, type CreateDiskPlan } from "@/lib/disks/createDisk";

export type CreateDiskResult = CreateDiskPlan;

// A request that fails with a generic network/timeout class while the app is
// in the background is almost always the WebView/Capacitor pausing the request
// when the user backgrounds the app, not a real device problem. The matching
// rest-response already carries `expectedFailure:true, lifecycleState:"background"`
// (see recordRestResponse below), but a separate `error` trace event would still
// surface to derivePrimaryProblem and degrade the App contributor. Treat such
// failures as expected so the foreground UI stays Healthy when the user returns
// to a reachable device. (BUG-069)
const isExpectedBackgroundNetworkFailure = (
  error: Error | null | undefined,
  isAbort: boolean,
  isNetworkFailure: boolean,
  isTimeout: boolean,
): boolean => {
  if (isAbort) return false;
  if (!isNetworkFailure && !isTimeout) return false;
  if (getLifecycleState() !== "background") return false;
  const message = error instanceof Error ? error.message : "";
  return !/auth|unauthor|forbidden|401|403|404|500|http \d/i.test(message);
};
// Two timeout budgets for non-upload, non-playback requests:
// - INTERACTIVE: user-tappable controls and config writes the user is
//   staring at. Tighter than the firmware p99 (~600 ms) so a stuck
//   request surfaces feedback within ~1.5 s instead of the prior 3 s.
// - BACKGROUND: polling, prefetch, health checks. Tolerates slow
//   firmware paths under load.
export const INTERACTIVE_CONTROL_TIMEOUT_MS = 1500;
export const BACKGROUND_REQUEST_TIMEOUT_MS = 3000;
// Backwards-compatible aliases (kept until all call sites are migrated).
const CONTROL_REQUEST_TIMEOUT_MS = INTERACTIVE_CONTROL_TIMEOUT_MS;
// Runner endpoints answer only after the firmware has reset the machine and loaded the program:
// a 195-byte PRG upload to run_prg took 5.67 s on a healthy c64u, so 5 s failed real launches.
const UPLOAD_REQUEST_TIMEOUT_MS = 15_000;
const PLAYBACK_REQUEST_TIMEOUT_MS = 15_000;
// Real c64u-resident mounts took ~0.8-1.8 s and can be slower under load, so the
// interactive budget (1500 ms) failed slow-but-successful mounts.
const MOUNT_REQUEST_TIMEOUT_MS = 8000;
const RAM_BLOCK_WRITE_TIMEOUT_MS = 15_000;
// Formatting a blank image on slow USB media can exceed the normal control budget.
const DISK_CREATE_REQUEST_TIMEOUT_MS = 30_000;
const NETWORK_RETRY_DELAY_MS = 180;
const SETTLING_NETWORK_RETRY_DELAY_MS = 500;
const SID_UPLOAD_MAX_ATTEMPTS = 3;
const SID_UPLOAD_RETRYABLE_HTTP_STATUS = new Set([502, 503, 504]);
const DEDUPEABLE_READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const READ_REQUEST_BUDGET_WINDOW_MS = 500;
const READ_REQUEST_BUDGET_MAX_ENTRIES = 256;
const READ_REQUEST_BUDGET_MAX_VALUE_BYTES = 64 * 1024;
const CONFIG_WRITE_REQUEST_OPTIONS = {
  timeoutMs: CONTROL_REQUEST_TIMEOUT_MS,
} as const;

const resolveDefaultRestRequestTimeoutMs = (intent: InteractionIntent) =>
  intent === "background" ? BACKGROUND_REQUEST_TIMEOUT_MS : INTERACTIVE_CONTROL_TIMEOUT_MS;

/**
 * Returns the lone {category,item,value} of a config-write payload that targets
 * exactly one item in one category, or null if it spans multiple items/categories.
 * Used to route single-item writes to the body-less `PUT` endpoint instead of the
 * temp-file-buffering `POST /v1/configs` batch handler (see `updateConfigBatch`).
 */
const singleConfigEntry = (
  payload: Record<string, Record<string, string | number>>,
): { category: string; item: string; value: string | number } | null => {
  const categories = Object.entries(payload);
  if (categories.length !== 1) return null;
  const [category, updates] = categories[0];
  const items = Object.entries(updates);
  if (items.length !== 1) return null;
  const [item, value] = items[0];
  return { category, item, value };
};

// E2E/test-probe builds drive a mock device that models realistic firmware
// latencies (mount ~744 ms, stream start ~1015 ms) and run under coverage
// instrumentation across parallel CI shards, all of which inflate wall-clock
// time far beyond the production-tuned interactive budget. Floor every timed
// request's effective timeout in those builds so a healthy-but-slow mocked
// response is not aborted. Production budgets are unchanged.
const TEST_PROBE_REQUEST_TIMEOUT_FLOOR_MS = 8000;

// Read lazily and defensively: `import.meta.env` is undefined when this module is
// loaded by the Playwright runner in Node (e.g. `playwright test --list`), so
// touching it at module scope would throw there and break test collection.
const isTestProbeTimeoutFloorEnabled = () => {
  const env = import.meta.env as { VITE_ENABLE_TEST_PROBES?: string } | undefined;
  return env?.VITE_ENABLE_TEST_PROBES === "1";
};

const readViteEnv = () =>
  import.meta.env as
    | {
        VITE_ENABLE_TEST_PROBES?: string;
        VITE_WEB_PLATFORM?: string;
      }
    | undefined;

const resolveEffectiveRequestTimeoutMs = (timeoutMs?: number) =>
  timeoutMs !== undefined && isTestProbeTimeoutFloorEnabled() && TEST_PROBE_REQUEST_TIMEOUT_FLOOR_MS > timeoutMs
    ? TEST_PROBE_REQUEST_TIMEOUT_FLOOR_MS
    : timeoutMs;

type RestFailureKind = "timeout" | "abort" | "network" | "http-status";

const annotateRestFailure = <T extends Error>(
  error: T,
  kind: RestFailureKind,
  details: {
    httpStatus?: number;
    callerCancelled?: boolean;
    expected?: boolean;
    transportClass?: TransportErrorClass;
    responseBody?: unknown;
  } = {},
): T => {
  Object.assign(error, {
    c64uRestFailureKind: kind,
    ...(details.httpStatus !== undefined ? { c64uHttpStatus: details.httpStatus } : {}),
    ...(details.transportClass !== undefined ? { c64uTransportClass: details.transportClass } : {}),
    ...("responseBody" in details ? describeErrorBody(details.responseBody) : {}),
    ...(details.callerCancelled ? { c64uCallerCancelled: true } : {}),
    // Carried to the action trace, which classifies the thrown error without seeing the request options.
    ...(details.expected ? { c64uExpectedFailure: true } : {}),
  });
  return error;
};

// A JSON error body tells a route that answered apart from one the firmware does not have. Payloads the
// trace only describes (binary, oversized) carry sizeBytes instead of their content.
const describeErrorBody = (body: unknown) => {
  const isJson = body !== null && typeof body === "object" && !("sizeBytes" in body);
  const errors = isJson ? (body as { errors?: unknown }).errors : undefined;
  return {
    c64uResponseBodyIsJson: isJson,
    c64uFirmwareErrors: Array.isArray(errors) ? errors.filter((entry) => typeof entry === "string") : [],
  };
};

// The user-visible message is flattened to "Host unreachable", so the class is taken from the raw one.
const classifyRestTransportFailure = (
  rawMessage: string,
  timedOut: boolean,
  durationMs: number,
): TransportErrorClass => (timedOut ? "timeout" : normalizeTransportError(rawMessage, { durationMs }).class);

// Build a concise HTTP error message. When statusText is empty (common in HTTP/2)
// omit the trailing colon so the message reads "HTTP 404" instead of "HTTP 404: ".
const buildHttpErrorMessage = (status: number, statusText: string): string => {
  const text = statusText?.trim();
  return text ? `HTTP ${status}: ${text}` : `HTTP ${status}`;
};

const normalizeConfigWriteToken = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
const U64_SPECIFIC_SETTINGS_CATEGORY = "U64 Specific Settings";
const U64_TURBO_CONTROL_ITEM = "Turbo Control";
const U64_CPU_SPEED_DEPENDENT_ITEMS = new Set(["CPU Speed", "Badline Timing", "SuperCPU Detect (D0BC)"]);

const isTurboControlOffValue = (value: string | number) =>
  typeof value === "string" && normalizeConfigWriteToken(value) === "off";

const orderFirmwareSafeConfigUpdates = (
  category: string,
  updates: Record<string, string | number>,
): Array<[string, string | number]> => {
  const entries = Object.entries(updates);
  if (
    category !== U64_SPECIFIC_SETTINGS_CATEGORY ||
    !Object.prototype.hasOwnProperty.call(updates, U64_TURBO_CONTROL_ITEM) ||
    !entries.some(([item]) => U64_CPU_SPEED_DEPENDENT_ITEMS.has(item))
  ) {
    return entries;
  }

  const turboEntry = entries.find(([item]) => item === U64_TURBO_CONTROL_ITEM);
  if (!turboEntry) {
    return entries;
  }

  const turboFirst = !isTurboControlOffValue(turboEntry[1]);
  const ordered: Array<[string, string | number]> = [];
  let turboAdded = false;

  for (const entry of entries) {
    const [item] = entry;
    if (item === U64_TURBO_CONTROL_ITEM) {
      continue;
    }
    if (turboFirst && U64_CPU_SPEED_DEPENDENT_ITEMS.has(item) && !turboAdded) {
      ordered.push(turboEntry);
      turboAdded = true;
    }
    ordered.push(entry);
  }

  if (!turboAdded) {
    ordered.push(turboEntry);
  }

  return ordered;
};

// Combined POSTs that write Turbo Control together with a CPU-speed-dependent
// item have twice coincided with the Ultimate dropping off the network
// mid-write (BUG-010 on u64 3.14e, 2026-06-12 on c64u 1.1.0), while
// single-item writes are reliable. Send such batches as sequential
// single-item requests; the config write throttle spaces them out.
const requiresSequentialItemWrites = (category: string, entries: Array<[string, string | number]>) =>
  category === U64_SPECIFIC_SETTINGS_CATEGORY &&
  entries.length > 1 &&
  entries.some(([item]) => item === U64_TURBO_CONTROL_ITEM) &&
  entries.some(([item]) => U64_CPU_SPEED_DEPENDENT_ITEMS.has(item));

// Loading an app profile or reverting builds a payload of every writable item in
// every category - hundreds of items for a full config. Sending that as one
// merged POST /v1/configs is the exact temp-file-buffering handler documented
// above at its largest possible body; cap each merged POST at this many items
// (across however many categories) so a bulk load/revert becomes several small,
// throttled POSTs instead of the single largest body the app can produce. Small
// multi-item writes (a handful of items) are far below this and are unaffected.
const MAX_MERGED_CONFIG_WRITE_ITEMS = 20;

const chunkMergedConfigEntries = (
  entriesByCategory: Array<[string, Array<[string, string | number]>]>,
): Array<Record<string, Record<string, string | number>>> => {
  const chunks: Array<Record<string, Record<string, string | number>>> = [];
  let currentChunk: Record<string, Record<string, string | number>> = {};
  let currentChunkSize = 0;

  entriesByCategory.forEach(([category, entries]) => {
    entries.forEach(([item, value]) => {
      if (currentChunkSize >= MAX_MERGED_CONFIG_WRITE_ITEMS) {
        chunks.push(currentChunk);
        currentChunk = {};
        currentChunkSize = 0;
      }
      if (!currentChunk[category]) {
        currentChunk[category] = {};
      }
      currentChunk[category][item] = value;
      currentChunkSize += 1;
    });
  });
  if (currentChunkSize > 0) {
    chunks.push(currentChunk);
  }
  return chunks;
};

const resolveDeclaredConfigWriteValue = (
  category: string,
  item: string,
  value: string | number,
  categoryPayload: unknown,
) => {
  const itemConfig = getConfigCategoryItems(categoryPayload, category)[item];
  if (itemConfig === undefined) return value;
  const options = normalizeConfigItem(itemConfig).options;
  if (!Array.isArray(options) || options.length === 0) return value;
  const token = String(value);
  if (options.includes(token)) return token;
  const normalizedValue = normalizeConfigWriteToken(token);
  const matches = options.filter((option) => normalizeConfigWriteToken(option) === normalizedValue);
  return matches.length === 1 ? matches[0] : value;
};

// The Ultimate firmware lists "CPU Speed" choices as space-padded single-digit
// tokens (" 1".." 8") and rejects the unpadded form with
// "Value '8' is not a valid choice for item CPU Speed" (verified on u64 3.14e).
// The Home summary read returns CPU Speed as a bare value with no choices array,
// so the slider falls back to unpadded option constants and the write path has
// no declared options to map against. Re-pad single-digit CPU Speed writes for
// every Ultimate family (the item lives under "U64 Specific Settings", which
// applies to both u64 and C64U) and for numeric as well as string input, so the
// drag does not silently fail and snap back. (BUG-064)
const resolveU64CpuSpeedConfigWriteValue = (category: string, item: string, value: string | number) => {
  if (category !== "U64 Specific Settings" || item !== "CPU Speed") {
    return value;
  }
  const trimmedValue = typeof value === "string" ? value.trim() : String(value);
  return /^[1-9]$/.test(trimmedValue) ? ` ${trimmedValue}` : value;
};

const resolveConfigWriteValue = (category: string, item: string, value: string | number, categoryPayload: unknown) =>
  resolveU64CpuSpeedConfigWriteValue(
    category,
    item,
    resolveDeclaredConfigWriteValue(category, item, value, categoryPayload),
  );

const isDeviceNotReadyRequestGate = (message: string) => /device not ready for requests/i.test(message);
const isUnsupportedSignalError = (error: unknown) =>
  error instanceof Error && error.message.includes("Expected signal") && error.message.includes("AbortSignal");

const fetchWithSignalCompatibility = async (
  input: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<Response> => {
  const { signal: _ignoredSignal, ...initWithoutSignal } = init;
  try {
    return await fetch(input, {
      ...initWithoutSignal,
      redirect: "error",
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (!signal?.aborted && isUnsupportedSignalError(error)) {
      return fetch(input, { ...initWithoutSignal, redirect: "error" });
    }
    throw error;
  }
};

// Native device REST transport.
//
// On native platforms the Capacitor-patched `window.fetch` routes through the native
// HTTP client (Android: OkHttp-backed HttpURLConnection) but it neither forwards a
// connect/read timeout (the underlying timeout therefore defaults to 0 = infinite) nor
// lets us control the `Connection` header (it is stripped/managed by the stack, so the
// wire is always keep-alive). Connections are consequently pooled and reused. When the
// device's TCP endpoint silently goes away — e.g. it is rebooted and its fresh stack no
// longer knows the old socket, sending no RST — a request that reuses such a pooled
// connection blocks forever at the native read. The JS-level AbortSignal/timeout rejects
// the JS promise but cannot cancel the native read, so the dead connection is never
// marked broken: OkHttp keeps handing it back out and every probe times out. The device
// looks offline until the OS finally tears the half-open socket down (~30s) or the app is
// restarted (a fresh process starts with an empty pool) — which is exactly why a
// fresh-process CLI health check succeeds while the running app stays wedged.
//
// Calling CapacitorHttp.request directly lets us set a real native connect/read timeout.
// A reused-but-dead connection now fails fast with a socket timeout; OkHttp evicts it and
// the next request opens a fresh connection, so the app recovers on its own within a probe
// cycle instead of staying offline until a restart. (BUG-066)
const capacitorHttpDeviceFetch = async (
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: BodyInit | null },
  timeoutMs: number,
  responseType: "json" | "arraybuffer" = "json",
): Promise<Response> => {
  const method = (init.method || "GET").toUpperCase();
  const headers = init.headers ?? {};
  let native: { status: number; headers?: Record<string, string>; data?: unknown };
  try {
    native = await CapacitorHttp.request({
      url,
      method,
      headers,
      ...(init.body != null ? { data: init.body } : {}),
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
      disableRedirects: true,
      responseType,
    });
  } catch (error) {
    // Normalize to the shape the patched WebFetch produces on a transport error so the
    // downstream classification / circuit-breaker / retry logic stays unchanged.
    const message = error instanceof Error ? error.message : String(error ?? "");
    throw new Error(
      /time\s?d?\s?out|timeout/i.test(message)
        ? `Failed to fetch: timed out (${message})`
        : `Failed to fetch (${message})`,
    );
  }

  const responseHeaders = new Headers();
  for (const [key, value] of Object.entries(native.headers ?? {})) {
    if (value != null) responseHeaders.set(key, String(value));
  }
  const status = native.status;
  const data = native.data;

  // Binary responses (responseType "arraybuffer") come back as a base64 string we decode
  // to the original bytes. CapacitorHttp still parses a JSON content-type into an object
  // even when arraybuffer was requested, so an object here is the JSON path (e.g. an error
  // body or readMemory's JSON fallback) — fall through to the JSON branch below.
  if (responseType === "arraybuffer" && typeof data === "string") {
    return new Response(NULL_BODY_HTTP_STATUSES.has(status) ? null : decodeNativeBase64ToArrayBuffer(data), {
      status,
      statusText: "",
      headers: responseHeaders,
    });
  }

  // CapacitorHttp parses JSON bodies into an object; mirror the on-wire content type so
  // the JSON parsing in parseResponseJson/inspectResponsePayload accepts the body.
  const body = typeof data === "string" ? data : JSON.stringify(data ?? {});
  if (typeof data !== "string" && !responseHeaders.has("content-type")) {
    responseHeaders.set("content-type", "application/json");
  }
  return new Response(NULL_BODY_HTTP_STATUSES.has(status) ? null : body, {
    status,
    statusText: "",
    headers: responseHeaders,
  });
};

const parseHttpStatusFromErrorMessage = (message: string) => {
  const match = /http\s+(\d{3})/i.exec(message);
  if (!match) return null;
  const status = Number(match[1]);
  return Number.isFinite(status) ? status : null;
};

const getHeaderValue = (headers: HeadersInit | undefined, name: string): string | null => {
  if (!headers) return null;
  if (headers instanceof Headers) {
    return headers.get(name);
  }
  if (Array.isArray(headers)) {
    const match = headers.find(([key]) => key.toLowerCase() === name.toLowerCase());
    return match?.[1] ?? null;
  }
  const record = headers;
  const direct = record[name];
  if (typeof direct === "string") return direct;
  const ciKey = Object.keys(record).find((key) => key.toLowerCase() === name.toLowerCase());
  return ciKey ? (record[ciKey] ?? null) : null;
};

const isOctetStreamRequest = (headers: HeadersInit | undefined) => {
  const contentType = getHeaderValue(headers, "content-type");
  if (!contentType) return false;
  return contentType.split(";")[0]?.trim().toLowerCase() === "application/octet-stream";
};

const normalizeNativeBinaryRequestBody = (
  body: BodyInit | null | undefined,
  headers: HeadersInit | undefined,
): { body: BodyInit | null | undefined; transport: "default" | "file" } => {
  if (!isNativePlatform() || typeof File === "undefined" || !isOctetStreamRequest(headers) || body == null) {
    return { body, transport: "default" };
  }

  if (body instanceof File) {
    return { body, transport: "file" };
  }

  if (body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    return {
      body: new File([body], "upload.bin", { type: "application/octet-stream" }),
      transport: "file",
    };
  }

  return { body, transport: "default" };
};

const isSidUploadTransientFailure = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (
    isNetworkFailureMessage(message) ||
    /timed out|timeout|host unreachable/i.test(message) ||
    message.includes(DEVICE_NO_ANSWER_PHRASE)
  ) {
    return true;
  }
  const status = parseHttpStatusFromErrorMessage(message);
  return status !== null && SID_UPLOAD_RETRYABLE_HTTP_STATUS.has(status);
};

let requestSequence = 0;
const buildRequestId = () => {
  requestSequence = (requestSequence + 1) % 1_000_000;
  return `c64req-${Date.now().toString(36)}-${requestSequence.toString(36)}`;
};

// Serialize native direct-device REST requests, one lane per device. The c64u 1.1.0 firmware (without the
// lwIP socket-timeout and Tx-starvation fixes of the 3.14x line: GideonZ/1541ultimate 57c7c8a6a / 802d6143b /
// ddd28dd17 / fdb521a5b) runs one network task on one shared Rx/Tx WiFi buffer and never times out stuck sockets,
// so concurrent connections can wedge its TCP stack until a power-cycle (docs/c64/c64u-firmware-tcp-wedge-report.md).
// Per device, an Ultimate that does not answer cannot hold the connection another one needs.
type NativeDeviceRequestLane = { active: number; queue: Array<{ limit: number; resolve: () => void }> };
const nativeDeviceRequestLanes = new Map<string, NativeDeviceRequestLane>();
const nativeDeviceRequestLaneFor = (deviceScope: string) => {
  const lane = nativeDeviceRequestLanes.get(deviceScope) ?? { active: 0, queue: [] };
  nativeDeviceRequestLanes.set(deviceScope, lane);
  return lane;
};
const pumpNativeDeviceRequestQueue = (lane: NativeDeviceRequestLane) => {
  while (lane.queue.length > 0 && lane.active < (lane.queue[0]?.limit ?? 1)) {
    const next = lane.queue.shift();
    if (!next) break;
    lane.active += 1;
    next.resolve();
  }
};
// HARD27-014: a handler registers the native call it started, so the lane can stay
// held until the socket is actually gone rather than until the JavaScript promise
// settles. `CapacitorHttp.request` takes no abort signal and cannot be cancelled, so
// an aborted request rejects its promise while the native call keeps the connection
// open for up to its own timeout.
// Grace on top of the native connect/read timeout before the lane stops waiting for a
// native call. OkHttp applies its read timeout per read, so a slow-but-alive response can
// legitimately outlive `requestTimeoutMs`; the grace keeps that case from being logged and
// released as a wedge.
const NATIVE_CALL_HOLD_GRACE_MS = 2000;

export type HoldNativeDeviceCall = (nativeCall: Promise<unknown>, holdTimeoutMs: number) => void;

const noopHoldNativeDeviceCall: HoldNativeDeviceCall = () => {};

// Resolve when the native call settles, or when `holdTimeoutMs` passes — whichever
// comes first. The deadline is what stops a wedged native bridge from holding the
// lane forever; without it a single call that never settles would stall every later
// device request for the lifetime of the process.
const awaitNativeCallWithinHoldDeadline = (nativeCall: Promise<unknown>, holdTimeoutMs: number): Promise<void> => {
  const deadlineMs = Number.isFinite(holdTimeoutMs) ? Math.max(0, holdTimeoutMs) : 0;
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      addLog("warn", "Native device call outlived its connection-lane hold deadline", { deadlineMs });
      resolve();
    }, deadlineMs);
    const settle = () => {
      clearTimeout(timer);
      resolve();
    };
    void nativeCall.then(settle, settle);
  });
};

// Run `run` once a device connection slot is free, allowing at most
// `maxConcurrent` native device requests in flight at a time (1 = fully
// serialized — one connection). The limit comes from the resolved device-safety
// profile (restMaxConcurrency): CONSERVATIVE = 1 for the unfixed-firmware c64u,
// higher for firmware that shipped the Ultimate network-stack fixes.
//
// The slot is freed once `run` has settled AND every native call it registered with
// `hold` has settled (or hit its hold deadline). Freeing it on the JavaScript promise
// alone let an abort — React Query cancellation, a saved-device switch, a discovery
// restart — start the next request while the aborted request's socket was still open,
// which is exactly the overlapping-connection pattern that can wedge the unfixed
// firmware. Exported for unit testing. See docs/c64/c64u-firmware-tcp-wedge-report.md.
export const serializeNativeDeviceRequest = async <T>(
  run: (hold: HoldNativeDeviceCall) => Promise<T>,
  maxConcurrent = 1,
  deviceScope = "",
): Promise<T> => {
  const limit = Number.isFinite(maxConcurrent) ? Math.max(1, Math.floor(maxConcurrent)) : 1;
  const lane = nativeDeviceRequestLaneFor(deviceScope);
  await new Promise<void>((resolve) => {
    lane.queue.push({ limit, resolve });
    pumpNativeDeviceRequestQueue(lane);
  });
  const heldNativeCalls: Array<Promise<void>> = [];
  const hold: HoldNativeDeviceCall = (nativeCall, holdTimeoutMs) => {
    heldNativeCalls.push(awaitNativeCallWithinHoldDeadline(nativeCall, holdTimeoutMs));
  };
  const releaseLane = () => {
    lane.active = Math.max(0, lane.active - 1);
    pumpNativeDeviceRequestQueue(lane);
  };
  try {
    return await run(hold);
  } finally {
    // Detach the caller's promise from the lane: an abort must reject immediately,
    // and only the slot waits for the native call.
    if (heldNativeCalls.length === 0) releaseLane();
    else void Promise.all(heldNativeCalls).then(releaseLane);
  }
};

// HARD13: a dedicated, single-slot lane for the machine-input relay (remote
// joystick/keyboard). It is intentionally SEPARATE from the shared bulk-REST
// semaphore above so a burst of slow polling (config/drive/info reads) can never
// starve the high-frequency input relay and drop it below the 10/sec floor. It
// stays single-slot so the input path still opens at most one connection to the
// device's single-threaded network task at a time (the JS-side machineInput
// throttle already caps the send rate; this bounds in-flight concurrency).
let activeMachineInputRequests = 0;
const machineInputRequestQueue: Array<{ resolve: () => void }> = [];
const pumpMachineInputRequestQueue = () => {
  while (machineInputRequestQueue.length > 0 && activeMachineInputRequests < 1) {
    const next = machineInputRequestQueue.shift();
    if (!next) break;
    activeMachineInputRequests += 1;
    next.resolve();
  }
};
export const serializeMachineInputRequest = async <T>(run: () => Promise<T>): Promise<T> => {
  await new Promise<void>((resolve) => {
    machineInputRequestQueue.push({ resolve });
    pumpMachineInputRequestQueue();
  });
  try {
    return await run();
  } finally {
    activeMachineInputRequests = Math.max(0, activeMachineInputRequests - 1);
    pumpMachineInputRequestQueue();
  }
};

const createTimedRequestSignal = (outerSignal: AbortSignal | undefined, timeoutMs?: number) => {
  const effectiveTimeoutMs = resolveEffectiveRequestTimeoutMs(timeoutMs);
  let timedOut = false;
  const controller = effectiveTimeoutMs ? new AbortController() : null;
  const abortFromOuter = () => controller?.abort();
  if (outerSignal && controller) {
    if (outerSignal.aborted) {
      controller.abort();
    } else {
      outerSignal.addEventListener("abort", abortFromOuter, { once: true });
    }
  }
  const timeoutId =
    effectiveTimeoutMs && controller
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, effectiveTimeoutMs)
      : null;

  return {
    signal: controller ? controller.signal : outerSignal,
    effectiveTimeoutMs,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timeoutId) clearTimeout(timeoutId);
      if (outerSignal && controller) {
        outerSignal.removeEventListener("abort", abortFromOuter);
      }
    },
  };
};

const noteRestReachable = (url: string, deviceHost: string, deviceInfo: DeviceInfo | null = null) => {
  const host = (() => {
    try {
      return new URL(url).host;
    } catch (error) {
      reportFallback("c64api.noteRestReachable", error, { fallbackHost: deviceHost });
      return deviceHost;
    }
  })();
  notifyReachable(host, "rest", deviceInfo);
};

let lastDeviceHost: string | null = null;

const logDeviceHostChange = (nextHost: string, context: { baseUrl: string; mode: "persisted" | "runtime" }) => {
  if (lastDeviceHost && lastDeviceHost !== nextHost) {
    addLog("info", "API device host changed", {
      previous: lastDeviceHost,
      next: nextHost,
      baseUrl: context.baseUrl,
      mode: context.mode,
    });
    void runWithImplicitAction(`api.host-change:${lastDeviceHost}->${nextHost}`, async () => {
      return;
    });
  }
  lastDeviceHost = nextHost;
};

const isNativePlatform = () => {
  try {
    const override =
      (
        globalThis as {
          __C64U_NATIVE_OVERRIDE__?: boolean;
          __c64uAllowNativePlatform?: boolean;
        }
      ).__C64U_NATIVE_OVERRIDE__ ??
      (typeof window !== "undefined"
        ? (window as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__
        : undefined) ??
      (globalThis as { __c64uAllowNativePlatform?: boolean }).__c64uAllowNativePlatform;
    if (typeof override === "boolean") {
      return override;
    }
    if (typeof process !== "undefined") {
      const env = (process as { env?: Record<string, string | undefined> }).env ?? {};
      if (env.VITEST === "true" || env.NODE_ENV === "test") {
        return false;
      }
    }
    return Boolean((window as any)?.Capacitor?.isNativePlatform?.());
  } catch (error) {
    addLog("warn", "Failed to detect native platform in API client", {
      error: (error as Error).message,
    });
    return false;
  }
};

const isReadOnlyMethod = (method: string) => ["GET", "HEAD", "OPTIONS"].includes(method);

type UploadValidationMetadata = {
  filename?: string;
};

const getUploadFilename = (body: Blob) => {
  const candidate = (body as Blob & { name?: unknown }).name;
  return typeof candidate === "string" && candidate.trim().length > 0 ? candidate : null;
};

const extractUploadFilename = (body: Blob, fallbackName: string) => {
  return getUploadFilename(body) ?? fallbackName;
};

const requireUploadFilename = (body: Blob, metadata: UploadValidationMetadata, operation: string) => {
  const filename = metadata.filename ?? getUploadFilename(body);
  if (filename) {
    return filename;
  }
  throw new Error(`${operation} requires a File upload or explicit metadata.filename for Blob uploads`);
};

const resolveDiskUploadType = (type?: string): SupportedC64FileType | undefined => {
  if (type === "d64" || type === "d71" || type === "d81") {
    return type;
  }
  return undefined;
};

const shouldBlockSmokeMutation = (method: string) =>
  isSmokeModeEnabled() && isSmokeReadOnlyEnabled() && !isReadOnlyMethod(method);

export const getDefaultBaseUrl = () => DEFAULT_BASE_URL;

export interface DeviceInfo {
  product?: string;
  firmware_version?: string;
  fpga_version?: string;
  core_version?: string;
  hostname?: string;
  unique_id?: string;
  errors: string[];
}

export interface VersionInfo {
  version: string;
  errors: string[];
}

export type {
  MachineInputStateResponse,
  JoystickInputName,
  KeyboardInputName,
  MachineInputTransition,
  MachineInputKeyboardEvent,
  MachineInputJoystickEvent,
  MachineInputReleaseAllEvent,
  MachineInputEvent,
  MachineInputBatch,
} from "@/lib/c64api/machineInputTypes";
import type { MachineInputBatch, MachineInputStateResponse } from "@/lib/c64api/machineInputTypes";

export interface ConfigCategory {
  [itemName: string]:
    | {
        selected?: string | number;
        options?: string[];
        details?: {
          min?: number;
          max?: number;
          format?: string;
          presets?: string[];
        };
      }
    | string
    | number;
}

export interface ConfigResponse {
  [categoryName: string]: ConfigCategory | string[];
}

export interface ConfigResponseWithErrors extends ConfigResponse {
  errors: string[];
}

export interface CategoriesResponse {
  categories: string[];
  errors: string[];
}

type C64ReadRequestOptions = RequestInit & {
  timeoutMs?: number;
  __c64uTraceSuppressed?: boolean;
  __c64uIntent?: InteractionIntent;
  __c64uAllowDuringDiscovery?: boolean;
  /** The answer is only returned to the caller: it is not reported as the reachability or identity of a device. */
  __c64uPrivateAnswer?: boolean;
  __c64uAllowDuringError?: boolean;
  __c64uBypassCache?: boolean;
  __c64uBypassCooldown?: boolean;
  __c64uBypassBackoff?: boolean;
  __c64uBypassCircuit?: boolean;
  /**
   * A config write the app intends to UNDO, so it must not be persisted to flash.
   *
   * Two callers set a config item, do something, and then set it back: the launch-safety cartridge
   * swap and the health-check probe. Their intermediate value is not a setting the user chose, and
   * if the restore never happened — the device dropped out mid-sequence — writing it to flash would
   * make a transient workaround permanent.
   */
  __c64uTransientConfigWrite?: boolean;
  /**
   * A transient config write that RESTORES the user's own value.
   *
   * Implies `__c64uTransientConfigWrite`. The device is back to what the user chose, so a flash save
   * that was armed before the transient write and held by it may now go out. See HARD27-011.
   */
  __c64uTransientConfigRestore?: boolean;
  /** A write whose caller saves to flash by itself, so it neither arms nor holds the automatic save. */
  __c64uUntrackedConfigWrite?: boolean;
  /** A remote seek's CPU Speed write: spaced by `seekCpuSpeedWriteIntervalMs`, not the config cooldown. */
  __c64uSeekCpuSpeedWrite?: boolean;
  /**
   * An explicit, user-forced probe (the Diagnostics "Run health check" button).
   * Implies every bypass flag AND overrides the device-state gate, so it always
   * reaches the wire regardless of a stale circuit/backoff/cooldown/ERROR state.
   * Use ONLY for genuinely user-initiated checks - never for background traffic.
   */
  __c64uForceProbe?: boolean;
  /**
   * Diagnostic/health probe: record the failure for the health UI but do NOT let
   * it contribute to the REST circuit-breaker streak (observers must never trip
   * the breaker that guards real user traffic). See deviceInteractionManager.
   */
  __c64uSuppressCircuitContribution?: boolean;
  /**
   * A recovery/discovery/health-reachability probe that must never be STARVED by
   * an open circuit breaker (otherwise the app can't observe the device has
   * recovered). The gateway translates this into a circuit bypass while KEEPING
   * the ordinary backoff/cooldown pacing (unlike `__c64uForceProbe`, which is a
   * user-forced total override). Kept as a high-level flag so the low-level
   * `__c64uBypassCircuit` decision stays inside this gateway (device-gateway
   * guard) rather than leaking into callers.
   */
  __c64uRecoveryProbe?: boolean;
  /**
   * HARD13: route this request through the dedicated low-latency machine-input
   * lane instead of the shared bulk-REST concurrency semaphore, so the
   * high-frequency joystick/keyboard relay is never starved behind slow polling
   * (config/drive/info) requests. Combined with the bypass flags above, this
   * keeps the input relay flowing at its own throttle-governed rate (>=10/sec).
   */
  __c64uInputLane?: boolean;
  __c64uExpectedMissing?: boolean;
  __c64uExpectedFailure?: boolean;
  __c64uSkipItemEnrichment?: boolean;
  __c64uSkipSuccessBodyInspection?: boolean;
  __c64uInspectSkippedSuccessBody?: boolean;
  /**
   * Suppress the global "network password required" popup for this call. Set on
   * background connection/discovery probes (which have their own password UX);
   * `intent: "system"` is also suppressed automatically.
   */
  __c64uSuppressAuthChallenge?: boolean;
  /** Called as each attempt leaves the app's queues, so a caller's timeout measures the device, not the queue. */
  __c64uOnDispatch?: () => void;
};

const FETCH_PROBE_OPTION_KEYS = [
  "__c64uForceProbe",
  "__c64uRecoveryProbe",
  "__c64uSuppressCircuitContribution",
  "__c64uOnDispatch",
] as const;

export interface DriveInfo {
  enabled?: boolean;
  bus_id?: number;
  type?: string;
  rom?: string;
  image_file?: string;
  image_path?: string;
  last_error?: string;
  partitions?: Array<{ id: number; path: string }>;
}

export interface DrivesResponse {
  drives: Array<{ [key: string]: DriveInfo }>;
  errors: string[];
}

export class C64API {
  private password?: string;
  // Per-boot token for the in-app demo-mode mock server. Sent as `X-Mock-Token`
  // so the (now authenticated) loopback mock accepts WebView requests. Only ever
  // set while routing to the mock; cleared on every routing change (HARD10-005).
  private mockToken?: string;
  private deviceHost: string;
  private apiBaseUrl: string;
  private readonly inFlightReadRequests = new Map<string, Promise<unknown>>();
  private readonly readRequestBudget = new Map<string, { recordedAtMs: number; value: unknown }>();
  private readonly categoryPresence = new CategoryPresence();
  private readonly configCategoryItemsCache = new Map<string, Record<string, unknown>>();
  private activeConfigEnrichmentNamespaceKey: string | null;
  private absentConfigDomains = new Set<string>();
  private absentConfigDomainsNamespaceKey: string | null = null;
  private requestGeneration = 0;

  constructor(baseUrl: string = DEFAULT_BASE_URL, password?: string, deviceHost: string = DEFAULT_DEVICE_HOST) {
    this.deviceHost = normalizeDeviceHost(deviceHost || getDeviceHostFromBaseUrl(baseUrl));
    const initialBaseUrl =
      readViteEnv()?.VITE_WEB_PLATFORM === "1" ? baseUrl : buildBaseUrlFromDeviceHost(this.deviceHost);
    this.apiBaseUrl = resolvePlatformApiBaseUrl(this.deviceHost, initialBaseUrl);
    this.password = password;
    this.activeConfigEnrichmentNamespaceKey = loadConfigEnrichmentNamespaceForHost(this.deviceHost);
  }

  setBaseUrl(url: string) {
    const host = readViteEnv()?.VITE_WEB_PLATFORM !== "1" ? normalizeDeviceHost(getDeviceHostFromBaseUrl(url)) : null;
    this.applyRouting(host ?? this.deviceHost, url);
  }

  setPassword(password?: string) {
    if (password === this.password) return;
    this.password = password;
    this.resetRequestReadState();
    this.bumpRequestGeneration();
  }

  setDeviceHost(deviceHost?: string) {
    const host = normalizeDeviceHost(deviceHost);
    this.applyRouting(host, buildBaseUrlFromDeviceHost(host));
  }

  private applyRouting(deviceHost: string, url: string) {
    const baseUrl = resolvePlatformApiBaseUrl(deviceHost, url);
    if (deviceHost === this.deviceHost && baseUrl === this.apiBaseUrl) return;
    this.deviceHost = deviceHost;
    this.apiBaseUrl = baseUrl;
    this.resetRequestReadState();
    this.bumpRequestGeneration();
    this.setActiveConfigEnrichmentNamespaceForCurrentHost();
  }
  listsCategory(category: string): boolean | null {
    return this.categoryPresence.lists(category);
  }

  getBaseUrl() {
    return this.apiBaseUrl;
  }

  getPassword() {
    return this.password;
  }

  setMockToken(token?: string) {
    this.mockToken = token;
  }

  getMockToken() {
    return this.mockToken;
  }

  getDeviceHost() {
    return this.deviceHost;
  }

  /**
   * Raise the global "network password required" popup when a device call
   * returns Forbidden/Unauthorized. Single-flighted downstream, so a burst of
   * Forbidden responses yields exactly one popup. Identity (saved-device id +
   * label) is resolved from this client's host by the auth-challenge store.
   */
  private maybeRaiseAuthChallenge(status: number, suppress: boolean, headers?: Headers | null) {
    if (suppress || !isAuthRequiredHttpStatus(status)) return;
    // HARD27-029/HARD27-030: on web the same statuses also carry the proxy's own
    // session and host-policy gates. No device saw those requests, so the device
    // password cannot satisfy them; the gate handler takes the user to the login
    // page instead.
    if (handleWebProxyGate(headers)) return;
    notifyAuthRequired({ host: this.deviceHost });
  }

  /**
   * A successful device response proves the active password works, so close any
   * popup left open for this host (e.g. by a transient re-probe failure). No-op
   * when no challenge is open.
   */
  private clearAuthChallengeOnSuccess() {
    notifyAuthSatisfied(this.deviceHost);
  }

  private buildAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.password) {
      headers["X-Password"] = this.password;
    }
    if (this.mockToken) {
      headers["X-Mock-Token"] = this.mockToken;
    }
    const baseUrl = this.getBaseUrl();
    if (baseUrl.includes(WEB_PROXY_PATH) || isLocalProxy(baseUrl)) {
      headers["X-C64U-Host"] = this.deviceHost;
    }
    return headers;
  }

  private buildTransportHeaders(): Record<string, string> {
    const baseUrl = this.getBaseUrl();
    if (!isNativePlatform() || baseUrl.includes(WEB_PROXY_PATH) || isLocalProxy(baseUrl)) {
      return {};
    }
    return { Connection: "close" };
  }

  private validateUploadBytes(body: ArrayBuffer, context: TransmissionValidationContext) {
    TransmissionGuard.validateOrThrow(new Uint8Array(body), context);
  }

  private async buildBinaryUploadRequest(
    body: Blob,
    validationContext: TransmissionValidationContext,
  ): Promise<{
    headers: Record<string, string>;
    body: ArrayBuffer;
  }> {
    const uploadBody =
      typeof body.arrayBuffer === "function" ? await body.arrayBuffer() : await new Response(body).arrayBuffer();
    this.validateUploadBytes(uploadBody, validationContext);
    return {
      headers: {
        ...this.buildAuthHeaders(),
        "Content-Type": "application/octet-stream",
      },
      body: uploadBody,
    };
  }

  private buildMalformedResponseError(
    path: string,
    response: Response,
    reason: "non-json-content-type" | "invalid-json",
    details?: { contentType?: string; parseError?: string },
  ) {
    const contentType = details?.contentType ?? response.headers.get("content-type")?.toLowerCase() ?? "";
    const error = new Error(`Malformed JSON response for ${path}: HTTP ${response.status} (${reason})`) as Error & {
      code?: "C64API_MALFORMED_JSON_RESPONSE";
      c64api?: {
        path: string;
        status: number;
        reason: "non-json-content-type" | "invalid-json";
        contentType: string;
      };
    };
    error.code = "C64API_MALFORMED_JSON_RESPONSE";
    error.c64api = {
      path,
      status: response.status,
      reason,
      contentType,
    };
    addErrorLog(
      "C64 API parse failed",
      buildErrorLogDetails(error, {
        path,
        status: response.status,
        reason,
        contentType,
        parseError: details?.parseError,
      }),
    );
    return error;
  }

  private async parseResponseJson<T>(
    response: Response,
    path: string,
    options?: { allowNonJsonSuccess?: boolean },
  ): Promise<T> {
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (!contentType.includes("application/json")) {
      if (options?.allowNonJsonSuccess) {
        addLog("warn", "C64 API non-JSON success payload accepted", {
          path,
          status: response.status,
          contentType,
        });
        return { errors: [] } as T;
      }
      throw this.buildMalformedResponseError(path, response, "non-json-content-type", { contentType });
    }
    try {
      return (await response.clone().json()) as T;
    } catch (error) {
      if (isAbortLikeError(error)) {
        addLog("debug", "C64 API response body read cancelled", {
          path,
          status: response.status,
          contentType,
        });
        throw createAbortError();
      }
      throw this.buildMalformedResponseError(path, response, "invalid-json", {
        contentType,
        parseError: (error as Error).message,
      });
    }
  }

  private logRestCall(method: string, path: string, status: number | "error", startedAt: number) {
    const endedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    const latencyMs = Math.max(0, Math.round(endedAt - startedAt));
    addLog("debug", "C64 API request", {
      method,
      path,
      status,
      latencyMs,
      baseUrl: this.getBaseUrl(),
      deviceHost: this.deviceHost,
    });
  }

  private resetRequestReadState() {
    this.inFlightReadRequests.clear();
    this.readRequestBudget.clear();
  }

  private bumpRequestGeneration() {
    this.requestGeneration = (this.requestGeneration + 1) % 1_000_000;
    this.categoryPresence.reset();
  }

  private setActiveConfigEnrichmentNamespaceForCurrentHost() {
    const nextNamespaceKey = loadConfigEnrichmentNamespaceForHost(this.deviceHost);
    if (this.activeConfigEnrichmentNamespaceKey === nextNamespaceKey) {
      return;
    }
    this.activeConfigEnrichmentNamespaceKey = nextNamespaceKey;
    this.configCategoryItemsCache.clear();
  }

  private rememberConfigEnrichmentNamespace(deviceInfo: DeviceInfo) {
    if (!deviceInfo.unique_id || !deviceInfo.firmware_version) {
      return;
    }

    const previousKey = this.activeConfigEnrichmentNamespaceKey;
    const nextNamespaceKey = rememberConfigEnrichmentNamespaceForHost(
      this.deviceHost,
      deviceInfo.unique_id,
      deviceInfo.firmware_version,
    );
    if (previousKey === nextNamespaceKey) {
      return;
    }
    this.activeConfigEnrichmentNamespaceKey = nextNamespaceKey;

    if (previousKey === null) {
      // HARD16-004: an anonymous pre-identity session — the in-memory items were
      // enriched before any identity arrived, so migrating them into the now-known
      // namespace is their legitimate home.
      this.configCategoryItemsCache.forEach((items, category) => {
        saveConfigEnrichmentCategory(nextNamespaceKey, category, items);
      });
      return;
    }

    // HARD16-004: the identity actually changed (firmware upgrade, or a different
    // unit behind the same hostname). The in-memory items belong to the PREVIOUS
    // identity — copying them into the new namespace durably served the old
    // device's enums. Drop them instead; the new identity's own data stays
    // persisted under its own namespace and re-loads lazily. Signal mounted Home
    // controls to re-resolve, since a same-host flip does not bump the routing epoch.
    this.configCategoryItemsCache.clear();
    notifyConfigEnrichmentNamespaceChange();
    notifyConfigEnrichmentContent();
  }

  private getCachedConfigCategoryItems(category: string) {
    const inMemoryItems = this.configCategoryItemsCache.get(category);
    if (inMemoryItems) {
      return inMemoryItems;
    }
    const persistedItems = loadConfigEnrichmentCategory(this.activeConfigEnrichmentNamespaceKey, category);
    if (persistedItems) {
      this.configCategoryItemsCache.set(category, persistedItems);
      return persistedItems;
    }
    return undefined;
  }

  private rememberConfigCategoryItems(category: string, payload: unknown) {
    const nextItems = getConfigCategoryItems(payload, category);
    if (!Object.keys(nextItems).length) {
      return;
    }
    const previousItems = this.getCachedConfigCategoryItems(category) ?? {};
    const mergedItems: Record<string, unknown> = { ...previousItems };
    Object.entries(nextItems).forEach(([itemName, nextItem]) => {
      const previousItem = previousItems[itemName];
      if (hasStructuredConfigMetadata(previousItem) && !hasStructuredConfigMetadata(nextItem)) {
        mergedItems[itemName] = {
          ...(previousItem as Record<string, unknown>),
          selected: extractConfigValue(nextItem),
        };
        return;
      }
      mergedItems[itemName] = nextItem;
    });
    if (areConfigEnrichmentItemsEqual(previousItems, mergedItems)) return;
    this.configCategoryItemsCache.set(category, mergedItems);
    saveConfigEnrichmentCategory(this.activeConfigEnrichmentNamespaceKey, category, mergedItems);
    notifyConfigEnrichmentContent();
  }

  private setCachedConfigValue(category: string, item: string, value: string | number) {
    const previousItems = this.getCachedConfigCategoryItems(category);
    if (!previousItems || previousItems[item] === undefined) {
      return;
    }
    const previousConfig = previousItems[item];
    let nextItems: Record<string, unknown>;
    if (typeof previousConfig !== "object" || previousConfig === null || Array.isArray(previousConfig)) {
      nextItems = {
        ...previousItems,
        [item]: value,
      };
    } else {
      nextItems = {
        ...previousItems,
        [item]: {
          ...(previousConfig as Record<string, unknown>),
          selected: value,
        },
      };
    }
    this.configCategoryItemsCache.set(category, nextItems);
    saveConfigEnrichmentCategory(this.activeConfigEnrichmentNamespaceKey, category, nextItems);
  }

  /**
   * Synchronous read of a single item's CACHED config metadata (options/values + details),
   * served from the firmware-namespaced persistent enrichment cache (in-memory → localStorage).
   * Returns `undefined` on a miss or when only a bare scalar is cached (no options metadata),
   * so callers know whether they can render the control without a per-item network fetch. The
   * device-fresh VALUE is supplied separately by the category read; this only avoids re-fetching
   * the static option set on every session (the per-item read path otherwise ignores this cache).
   */
  getCachedConfigItem(category: string, item: string): Record<string, unknown> | undefined {
    if (!category || !item) return undefined;
    const cachedItems = this.getCachedConfigCategoryItems(category);
    const cached = cachedItems?.[item];
    if (!hasStructuredConfigMetadata(cached)) return undefined;
    return cloneBudgetValue(cached) as Record<string, unknown>;
  }

  private ensureAbsentConfigDomainsLoaded() {
    if (this.absentConfigDomainsNamespaceKey === this.activeConfigEnrichmentNamespaceKey) return;
    this.absentConfigDomainsNamespaceKey = this.activeConfigEnrichmentNamespaceKey;
    this.absentConfigDomains = new Set(loadConfigEnrichmentAbsentDomains(this.activeConfigEnrichmentNamespaceKey));
  }

  /**
   * HARD16-005: a config item that a model does not report (a definitive HTTP
   * 404) or that answers 200 with no option domain otherwise repeats its
   * `GET /v1/configs/{cat}/{item}` on every Home/Disks mount forever. This
   * absence sentinel is namespaced by `uniqueId|firmware` like the positive
   * cache, so a firmware/identity change (HARD16-004) invalidates it for free.
   * Only definitive absences are recorded — never a timeout/network/5xx/auth
   * failure (that would recreate the HARD15-002 poisoning class).
   */
  isConfigItemDomainKnownAbsent(category: string, item: string): boolean {
    if (!category || !item) return false;
    this.ensureAbsentConfigDomainsLoaded();
    return this.absentConfigDomains.has(`${category}::${item}`);
  }

  markConfigItemDomainAbsent(category: string, item: string): void {
    if (!category || !item) return;
    this.ensureAbsentConfigDomainsLoaded();
    const key = `${category}::${item}`;
    if (this.absentConfigDomains.has(key)) return;
    this.absentConfigDomains.add(key);
    saveConfigEnrichmentAbsentDomains(this.activeConfigEnrichmentNamespaceKey, [...this.absentConfigDomains]);
  }

  private async ensureConfigCategoryItems(category: string, itemNames: string[]) {
    const cachedItems = this.getCachedConfigCategoryItems(category) ?? {};
    const missingItems = itemNames.filter((item) => cachedItems[item] === undefined);
    if (missingItems.length === 0) {
      return cachedItems;
    }

    const categoryPayload = await this.getCategory(category, { __c64uIntent: "user" });
    this.rememberConfigCategoryItems(category, categoryPayload);

    let resolvedItems = this.getCachedConfigCategoryItems(category) ?? {};
    const remainingItems = itemNames.filter((item) => resolvedItems[item] === undefined);
    if (remainingItems.length === 0) {
      return resolvedItems;
    }

    await Promise.all(
      remainingItems.map(async (item) => {
        const itemPayload = await this.getConfigItem(category, item, { __c64uIntent: "user" });
        this.rememberConfigCategoryItems(category, itemPayload);
      }),
    );
    resolvedItems = this.getCachedConfigCategoryItems(category) ?? {};
    return resolvedItems;
  }

  getInFlightReadRequestCount() {
    return this.inFlightReadRequests.size;
  }

  private assertConfigWriteAccepted(
    response: { errors?: string[] },
    context: {
      category?: string;
      item?: string;
      value?: string | number;
      payload?: Record<string, Record<string, string | number>>;
    },
  ) {
    const firmwareErrors = Array.isArray(response.errors)
      ? response.errors.filter((entry) => entry.trim().length > 0)
      : [];
    if (firmwareErrors.length === 0) {
      return;
    }

    const target =
      context.item && context.category
        ? `${context.category}/${context.item}`
        : context.category
          ? context.category
          : "config write";
    throw new FirmwareConfigWriteError(`Firmware rejected ${target}: ${firmwareErrors.join("; ")}`, {
      ...context,
      firmwareErrors,
    });
  }

  // Mount/eject success was previously judged by HTTP status only - the
  // firmware reports many rejections as HTTP 200 with a non-empty `errors`
  // array (same shape assertConfigWriteAccepted already checks), which
  // callers weren't inspecting, so a rejected mount still showed a "Disk
  // mounted" toast with the drive unchanged. See HARD9-010.
  private assertDriveWriteAccepted(response: { errors?: string[] }, operation: string, drive: string) {
    this.assertActionAccepted(response, `drive ${drive.toUpperCase()} ${operation}`);
    signalDriveWritten(this.deviceHost, drive);
  }

  private assertActionAccepted(response: { errors?: string[] }, operation: string) {
    const firmwareErrors = Array.isArray(response.errors)
      ? response.errors.filter((entry) => entry.trim().length > 0)
      : [];
    if (firmwareErrors.length === 0) {
      return;
    }
    throw new Error(`Firmware rejected ${operation}: ${firmwareErrors.join("; ")}`);
  }

  private getReadRequestBudgetValue<T>(key: string, nowMs: number): T | null {
    this.pruneReadRequestBudget(nowMs);
    const cached = this.readRequestBudget.get(key);
    if (!cached) return null;
    if (nowMs - cached.recordedAtMs > READ_REQUEST_BUDGET_WINDOW_MS) {
      this.readRequestBudget.delete(key);
      return null;
    }
    return cloneBudgetValue(cached.value as T);
  }

  private saveReadRequestBudgetValue(key: string, value: unknown) {
    const nowMs = Date.now();
    this.pruneReadRequestBudget(nowMs);
    const budgetValue = cloneBudgetValue(value);
    const estimatedBytes = estimateBudgetValueBytes(budgetValue);
    if (estimatedBytes !== null && estimatedBytes > READ_REQUEST_BUDGET_MAX_VALUE_BYTES) {
      addLog("debug", "Skipping oversized C64 API request budget value", {
        key,
        estimatedBytes,
        maxBytes: READ_REQUEST_BUDGET_MAX_VALUE_BYTES,
      });
      return;
    }
    this.readRequestBudget.set(key, {
      recordedAtMs: nowMs,
      value: budgetValue,
    });
    while (this.readRequestBudget.size > READ_REQUEST_BUDGET_MAX_ENTRIES) {
      const oldestKey = this.readRequestBudget.keys().next().value;
      if (typeof oldestKey !== "string") break;
      this.readRequestBudget.delete(oldestKey);
    }
  }

  private pruneReadRequestBudget(nowMs: number) {
    this.readRequestBudget.forEach((entry, key) => {
      if (nowMs - entry.recordedAtMs > READ_REQUEST_BUDGET_WINDOW_MS) {
        this.readRequestBudget.delete(key);
      }
    });
  }

  private async request<T>(path: string, options: C64ReadRequestOptions = {}): Promise<T> {
    assertDeviceTrafficAllowed("rest", { host: this.deviceHost, path, method: options.method });
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...this.buildTransportHeaders(),
      ...this.buildAuthHeaders(),
      ...((options.headers as Record<string, string>) || {}),
    };

    const baseUrl = this.getBaseUrl();
    const url = `${baseUrl}${path}`;
    const requestGeneration = this.requestGeneration;
    const requestDeviceHost = this.deviceHost;
    const method = (options.method || "GET").toString().toUpperCase();
    const timeoutMs = options.timeoutMs;
    const intent = options.__c64uIntent ?? "user";
    const allowDuringDiscovery = Boolean(options.__c64uAllowDuringDiscovery);
    const privateAnswer = Boolean(options.__c64uPrivateAnswer);
    const allowDuringError = Boolean(options.__c64uAllowDuringError);
    // A user-forced probe must reach the wire past EVERY governor: it implies
    // all four bypasses here, and additionally overrides the device-state gate
    // inside withRestInteraction (see meta.forceProbe below).
    const forceProbe = Boolean(options.__c64uForceProbe);
    // A recovery/health-reachability probe bypasses ONLY the circuit (so an open
    // breaker can't hide a recovered device) while still respecting backoff and
    // cooldown pacing - unlike forceProbe, which overrides everything.
    const recoveryProbe = Boolean(options.__c64uRecoveryProbe);
    const bypassCache = Boolean(options.__c64uBypassCache) || forceProbe;
    const bypassCooldown = Boolean(options.__c64uBypassCooldown) || forceProbe;
    const seekCpuSpeedWrite = Boolean(options.__c64uSeekCpuSpeedWrite);
    const bypassBackoff = Boolean(options.__c64uBypassBackoff) || forceProbe;
    const bypassCircuit = Boolean(options.__c64uBypassCircuit) || forceProbe || recoveryProbe;
    const suppressCircuitContribution = Boolean(options.__c64uSuppressCircuitContribution);
    const useInputLane = Boolean(options.__c64uInputLane);
    const expectedMissing = Boolean(options.__c64uExpectedMissing);
    const expectedFailureOption = Boolean(options.__c64uExpectedFailure);
    const skipSuccessBodyInspection = Boolean(options.__c64uSkipSuccessBodyInspection);
    const inspectSkippedSuccessBody = Boolean(options.__c64uInspectSkippedSuccessBody);
    // Background connection/discovery probes (intent "system") manage their own
    // password UX, so they never raise the global Forbidden popup; every other
    // call does, covering info/config/drives/runners/play/health-check uniformly.
    const suppressAuthChallenge = Boolean(options.__c64uSuppressAuthChallenge) || intent === "system";
    const onDispatch = options.__c64uOnDispatch;
    const requestOptions = { ...options } as C64ReadRequestOptions;
    requestOptions.__c64uTraceSuppressed = true;
    delete (requestOptions as { __c64uIntent?: InteractionIntent }).__c64uIntent;
    delete (requestOptions as { __c64uAllowDuringDiscovery?: boolean }).__c64uAllowDuringDiscovery;
    delete (requestOptions as { __c64uPrivateAnswer?: boolean }).__c64uPrivateAnswer;
    delete (requestOptions as { __c64uAllowDuringError?: boolean }).__c64uAllowDuringError;
    delete (requestOptions as { __c64uBypassCache?: boolean }).__c64uBypassCache;
    delete (requestOptions as { __c64uBypassCooldown?: boolean }).__c64uBypassCooldown;
    delete (requestOptions as { __c64uBypassBackoff?: boolean }).__c64uBypassBackoff;
    delete (requestOptions as { __c64uBypassCircuit?: boolean }).__c64uBypassCircuit;
    delete (requestOptions as { __c64uForceProbe?: boolean }).__c64uForceProbe;
    delete (requestOptions as { __c64uSuppressCircuitContribution?: boolean }).__c64uSuppressCircuitContribution;
    delete (requestOptions as { __c64uRecoveryProbe?: boolean }).__c64uRecoveryProbe;
    delete (requestOptions as { __c64uInputLane?: boolean }).__c64uInputLane;
    delete (requestOptions as { __c64uExpectedMissing?: boolean }).__c64uExpectedMissing;
    delete (requestOptions as { __c64uExpectedFailure?: boolean }).__c64uExpectedFailure;
    delete (requestOptions as { __c64uSkipSuccessBodyInspection?: boolean }).__c64uSkipSuccessBodyInspection;
    delete (requestOptions as { __c64uInspectSkippedSuccessBody?: boolean }).__c64uInspectSkippedSuccessBody;
    delete (requestOptions as { __c64uSuppressAuthChallenge?: boolean }).__c64uSuppressAuthChallenge;
    delete (requestOptions as { __c64uOnDispatch?: () => void }).__c64uOnDispatch;
    delete (requestOptions as { timeoutMs?: number }).timeoutMs;

    const requestSignal = requestOptions.signal ?? undefined;
    const readRequestKey = buildReadRequestDedupeKey(method, url, headers, requestOptions.body);
    const allowInFlightDedupe = Boolean(readRequestKey) && !bypassCache;
    const allowBudgetReplay = allowInFlightDedupe && !bypassCooldown;

    if (allowBudgetReplay && readRequestKey) {
      const cachedValue = this.getReadRequestBudgetValue<T>(readRequestKey, Date.now());
      if (cachedValue !== null) {
        addLog("debug", "C64 API request budget replay hit", {
          method,
          path,
          readRequestKey,
        });
        return awaitPromiseWithAbortSignal(Promise.resolve(cachedValue), requestSignal);
      }
    }

    if (allowInFlightDedupe && readRequestKey) {
      const inFlight = this.inFlightReadRequests.get(readRequestKey);
      if (inFlight) {
        addLog("debug", "C64 API in-flight dedupe hit", {
          method,
          path,
          readRequestKey,
        });
        onDispatch?.(); // the request it joins is already with the device
        return awaitPromiseWithAbortSignal(inFlight as Promise<T>, requestSignal);
      }
    }

    const deviceScope = resolveRestDeviceScope({ baseUrl, deviceHost: requestDeviceHost });
    const serializeOnDevice = isNativePlatform() && !baseUrl.includes(WEB_PROXY_PATH) && !isLocalProxy(baseUrl);
    // Only the shared bulk-REST lane holds its slot for the native call (HARD27-014).
    // The machine-input lane keeps the previous release-on-settle behaviour so its
    // 10/sec floor is not put at risk; see DECISIONS.md.
    const runNativeSerialized = <R>(handler: (hold: HoldNativeDeviceCall) => Promise<R>) =>
      serializeOnDevice
        ? useInputLane
          ? serializeMachineInputRequest(() => handler(noopHoldNativeDeviceCall))
          : serializeNativeDeviceRequest(handler, loadDeviceSafetyConfig().restMaxConcurrency, deviceScope)
        : handler(noopHoldNativeDeviceCall);
    const runRequest = () =>
      runWithImplicitAction(`rest.${method.toLowerCase()} ${path}`, async (action) =>
        withRestInteraction(
          {
            action,
            method,
            path,
            normalizedUrl: normalizeUrlPath(url),
            intent,
            baseUrl,
            deviceHost: requestDeviceHost,
            allowDuringDiscovery,
            allowDuringError,
            bypassCache,
            bypassCooldown,
            seekCpuSpeedWrite,
            bypassBackoff,
            bypassCircuit,
            forceProbe,
            suppressCircuitContribution,
            useInputLane,
          },
          () =>
            runNativeSerialized(async (holdNativeCall) => {
              const requestId = buildRequestId();
              const idleContext = getIdleContext();
              const scheduledRequest = intent === "background";
              const requestTimeoutMs = timeoutMs ?? resolveDefaultRestRequestTimeoutMs(intent);
              const maxAttempts = DEDUPEABLE_READ_METHODS.has(method) && !expectedFailureOption ? 2 : 1;
              const requestTrace = await inspectRequestPayload(requestOptions.body);
              let lastError: unknown = null;
              const isSuperseded = () => this.requestGeneration !== requestGeneration;
              const throwIfSuperseded = () => {
                if (!isSuperseded()) return;
                addLog("debug", "C64 API request superseded by routing change", {
                  method,
                  path,
                  url,
                  requestId,
                  requestDeviceHost,
                  currentDeviceHost: this.deviceHost,
                });
                throw createAbortError();
              };

              for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
                const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
                let status: number | "error" = "error";
                let responseRecorded = false;
                recordRestRequest(action, {
                  method,
                  url,
                  normalizedUrl: normalizeUrlPath(url),
                  headers: collectTraceHeaders(headers),
                  body: requestTrace.body,
                  payloadPreview: requestTrace.payloadPreview,
                });

                onDispatch?.();
                const timedSignal = createTimedRequestSignal(requestSignal, requestTimeoutMs);
                try {
                  if (shouldBlockSmokeMutation(method)) {
                    addErrorLog(
                      "Smoke mode blocked mutating request",
                      buildErrorLogDetails(new Error("Smoke mode blocked mutating request"), {
                        path,
                        url,
                        method,
                        baseUrl,
                        deviceHost: this.deviceHost,
                      }),
                    );
                    console.info("C64U_SMOKE_MUTATION_BLOCKED", JSON.stringify({ method, path, url, requestId }));
                    throw new Error("Smoke mode blocked mutating request");
                  }
                  if (isFuzzModeEnabled() && !isFuzzSafeBaseUrl(baseUrl)) {
                    addErrorLog(
                      "Fuzz mode blocked real device request",
                      buildErrorLogDetails(new Error("Fuzz mode blocked request"), {
                        path,
                        url,
                        baseUrl,
                        deviceHost: this.deviceHost,
                      }),
                    );
                    const blocked = new Error("Fuzz mode blocked request") as Error & { __fuzzBlocked?: boolean };
                    blocked.__fuzzBlocked = true;
                    throw blocked;
                  }

                  if (isSmokeModeEnabled()) {
                    console.info("C64U_HTTP", JSON.stringify({ method, path, url, requestId, attempt }));
                  }

                  // Keep C64U REST calls stateless and avoid cookie bridge churn on native startup.
                  // Native direct-device requests go through CapacitorHttp.request so we can set a
                  // real native connect/read timeout; the patched window.fetch sets none, which lets a
                  // reused-but-dead pooled connection hang indefinitely after the device reboots (see
                  // capacitorHttpDeviceFetch). Web/proxy transports keep the standard fetch path.
                  const useNativeDeviceTransport =
                    isNativePlatform() && !baseUrl.includes(WEB_PROXY_PATH) && !isLocalProxy(baseUrl);
                  if (useNativeDeviceTransport && timedSignal.signal?.aborted) throw createAbortError();
                  const nativeCall = useNativeDeviceTransport
                    ? capacitorHttpDeviceFetch(url, { method, headers, body: requestOptions.body }, requestTimeoutMs)
                    : null;
                  if (nativeCall) {
                    // Keep the connection lane held until this uncancellable native call is
                    // done, even if the abort below rejects our promise first (HARD27-014).
                    holdNativeCall(nativeCall, requestTimeoutMs + NATIVE_CALL_HOLD_GRACE_MS);
                  }
                  const response = await awaitPromiseWithAbortSignal(
                    nativeCall ??
                      fetchWithSignalCompatibility(
                        url,
                        {
                          ...requestOptions,
                          headers,
                          credentials: requestOptions.credentials ?? "omit",
                        },
                        timedSignal.signal,
                      ),
                    timedSignal.signal,
                  );
                  throwIfSuperseded();

                  status = response.status;
                  const durationMs = Math.max(
                    0,
                    Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt),
                  );
                  const responseTrace = await inspectResponsePayload(response);
                  throwIfSuperseded();
                  if (!response.ok) {
                    const expectedFailure =
                      (expectedMissing && method === "GET" && response.status === 404) || expectedFailureOption;
                    // Marked on the error as well, or the catch below logged an item the caller expected to be missing.
                    const err = annotateRestFailure(
                      new Error(buildHttpErrorMessage(response.status, response.statusText)),
                      "http-status",
                      { httpStatus: response.status, expected: expectedFailure, responseBody: responseTrace.body },
                    );
                    const failure = classifyError(err, "integration");
                    recordRestResponse(action, {
                      method,
                      path,
                      url,
                      status: response.status,
                      headers: responseTrace.headers,
                      body: responseTrace.body,
                      payloadPreview: responseTrace.payloadPreview,
                      durationMs,
                      error: err,
                      expectedFailure,
                    });
                    if (!expectedFailure) {
                      recordTraceError(action, err, failure);
                    }
                    responseRecorded = true;
                    this.maybeRaiseAuthChallenge(response.status, suppressAuthChallenge, response.headers);
                    throw err;
                  }

                  if (skipSuccessBodyInspection) {
                    const responseContentType = response.headers.get("content-type")?.toLowerCase() ?? "";
                    const parsedBody =
                      inspectSkippedSuccessBody && responseContentType.includes("application/json")
                        ? await this.parseResponseJson<T>(response, path)
                        : null;
                    if (!privateAnswer) noteRestReachable(url, requestDeviceHost);
                    this.clearAuthChallengeOnSuccess();
                    recordRestResponse(action, {
                      method,
                      path,
                      url,
                      status: response.status,
                      headers: responseTrace.headers,
                      body: responseTrace.body ?? parsedBody,
                      payloadPreview: responseTrace.payloadPreview,
                      durationMs,
                      error: null,
                    });
                    responseRecorded = true;
                    if (!DEDUPEABLE_READ_METHODS.has(method)) {
                      this.resetRequestReadState();
                    }
                    return parsedBody ?? ({ errors: [] } as T);
                  }

                  const parsedBody = await this.parseResponseJson<T>(response, path);
                  throwIfSuperseded();
                  if (!privateAnswer) {
                    noteRestReachable(url, requestDeviceHost, path === "/v1/info" ? (parsedBody as DeviceInfo) : null);
                  }
                  this.clearAuthChallengeOnSuccess();
                  recordRestResponse(action, {
                    method,
                    path,
                    url,
                    status: response.status,
                    headers: responseTrace.headers,
                    body: responseTrace.body ?? parsedBody,
                    payloadPreview: responseTrace.payloadPreview,
                    durationMs,
                    error: null,
                  });
                  responseRecorded = true;

                  if (!DEDUPEABLE_READ_METHODS.has(method)) {
                    this.resetRequestReadState();
                  }

                  return parsedBody;
                } catch (error) {
                  const failedAfterMs = Math.max(
                    0,
                    Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt),
                  );
                  lastError = error;
                  const fuzzBlocked = (error as { __fuzzBlocked?: boolean }).__fuzzBlocked;
                  const rawMessage = (error as Error).message || "Request failed";
                  const callerAborted = requestSignal?.aborted === true;
                  const superseded = isSuperseded();
                  const cancelledAbort = isAbortLikeError(error) && !timedSignal.didTimeout();
                  const isAbort = isAbortLikeError(error) || timedSignal.didTimeout() || /timed out/i.test(rawMessage);
                  const isNetworkFailure = isNetworkFailureMessage(rawMessage);
                  const timedOut = timedSignal.didTimeout() || /timed out/i.test(rawMessage);
                  const timeoutMs = timedSignal.effectiveTimeoutMs;
                  // Leaving the network fails requests before the platform's callback says so; asking now lets
                  // everything below see the real cause.
                  const transportFailure = (isNetworkFailure || timedSignal.didTimeout()) && !callerAborted;
                  if (transportFailure) await readNativeNetworkStatus();
                  // A read dropped by Wi-Fi that has only just come back is repeated once rather than reported.
                  if (attempt < maxAttempts && isNetworkFailure && !isAbort && !superseded && isNetworkSettling()) {
                    await wait(SETTLING_NETWORK_RETRY_DELAY_MS);
                    continue;
                  }
                  const failure = classifyError(error);
                  const normalizedError =
                    !callerAborted && !superseded && (isAbort || isNetworkFailure)
                      ? resolveTransportFailureMessage(rawMessage, { timedOut, timeoutMs })
                      : rawMessage;
                  const durationMs = Math.max(
                    0,
                    Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt),
                  );
                  const scheduledTimeoutFailure = scheduledRequest && !callerAborted && !superseded && isAbort;
                  if (!responseRecorded) {
                    const expectedFailure =
                      callerAborted ||
                      superseded ||
                      cancelledAbort ||
                      scheduledTimeoutFailure ||
                      expectedFailureOption ||
                      failure.isExpected ||
                      isExpectedBackgroundNetworkFailure(
                        error as Error,
                        isAbort,
                        isNetworkFailure,
                        timedSignal.didTimeout() || /timed out/i.test(rawMessage),
                      );
                    recordRestResponse(action, {
                      method,
                      path,
                      url,
                      status: status === "error" ? null : status,
                      headers: {},
                      body: null,
                      payloadPreview: null,
                      durationMs,
                      error: error as Error,
                      expectedFailure,
                    });
                    if (!expectedFailure) {
                      recordTraceError(action, error as Error, failure);
                    }
                  }
                  if (transportFailure && !superseded && !cancelledAbort) notifyUnreachable(requestDeviceHost, "rest");
                  if (superseded) {
                    addLog("debug", "C64 API request failure ignored after routing change", {
                      method,
                      path,
                      url,
                      requestId,
                      requestDeviceHost,
                      currentDeviceHost: this.deviceHost,
                      rawError: rawMessage,
                    });
                    throw createAbortError();
                  }
                  if (
                    !fuzzBlocked &&
                    intent !== "system" &&
                    !callerAborted &&
                    !cancelledAbort &&
                    !scheduledTimeoutFailure &&
                    !expectedFailureOption &&
                    !failure.isExpected &&
                    (error as { c64uExpectedFailure?: boolean }).c64uExpectedFailure !== true &&
                    !isExpectedBackgroundNetworkFailure(
                      error as Error,
                      isAbort,
                      isNetworkFailure,
                      timedSignal.didTimeout() || /timed out/i.test(rawMessage),
                    )
                  ) {
                    const isTransientFailure =
                      isAbort ||
                      isNetworkFailure ||
                      isTransientConnectivityFailure(rawMessage) ||
                      isTransientConnectivityFailure(normalizedError);
                    const failureDetails = buildErrorLogDetails(error as Error, {
                      path,
                      url,
                      requestId,
                      attempt,
                      maxAttempts,
                      retryCount: attempt - 1,
                      method,
                      deviceState: idleContext.deviceState,
                      idleMs: idleContext.idleMs,
                      wasIdle: idleContext.wasIdle,
                      durationMs,
                      error: normalizedError,
                      rawError: rawMessage,
                      errorDetail: isDnsFailure(rawMessage) ? "DNS lookup failed" : undefined,
                    });
                    // BUG-078: transient failures (idle/device-switch blips, c64u TCP wedge signatures) are
                    // recovered by the caller or engine, so an error entry beside a recovered "Healthy" badge
                    // confused; they log at warn. HTTP 4xx/5xx and parse failures are real defects and log at
                    // error. The `transient` flag stays on the details for the Problems tab and diagnostics ZIP.
                    if (isTransientFailure) {
                      addLog("warn", "C64 API request failed", { ...failureDetails, transient: true });
                    } else {
                      addErrorLog("C64 API request failed", failureDetails);
                    }
                    console.info(
                      "C64U_HTTP_FAILURE",
                      JSON.stringify({
                        requestId,
                        method,
                        path,
                        attempt,
                        maxAttempts,
                        idleMs: idleContext.idleMs,
                        wasIdle: idleContext.wasIdle,
                        durationMs,
                        error: normalizedError,
                      }),
                    );
                  }

                  if (callerAborted) {
                    throw annotateRestFailure(createAbortError(), "abort", { callerCancelled: true });
                  }

                  if (cancelledAbort) {
                    throw annotateRestFailure(createAbortError(), "abort", { callerCancelled: true });
                  }

                  if (isAbort || isNetworkFailure) {
                    throw annotateRestFailure(new Error(normalizedError), timedOut ? "timeout" : "network", {
                      expected: expectedFailureOption,
                      transportClass: classifyRestTransportFailure(rawMessage, timedOut, failedAfterMs),
                    });
                  }
                  throw error;
                } finally {
                  timedSignal.cleanup();
                  this.logRestCall(method, path, status, startedAt);
                }
              }

              throw lastError as Error;
            }),
        ),
      );

    const executeRequest = runRequest;

    if (!allowInFlightDedupe || !readRequestKey) {
      return executeRequest();
    }

    const sharedPromise = executeRequest()
      .then((result) => {
        if (allowBudgetReplay) {
          this.saveReadRequestBudgetValue(readRequestKey, result);
        }
        return result;
      })
      .finally(() => {
        this.inFlightReadRequests.delete(readRequestKey);
      });
    this.inFlightReadRequests.set(readRequestKey, sharedPromise);
    return awaitPromiseWithAbortSignal(sharedPromise, requestSignal);
  }

  private async fetchWithTimeout(
    url: string,
    options: RequestInit & {
      __c64uIntent?: InteractionIntent;
      __c64uTraceSuppressed?: boolean;
      // Opt-in (readMemory only): bodyless native GET whose binary response should be
      // fetched via CapacitorHttp.request so it gets a real native read timeout. Body
      // carrying callers (uploads / writeMemoryBlock) deliberately do NOT set this and
      // keep the battle-tested patched-fetch marshalling untouched.
      __c64uNativeArrayBufferResponse?: boolean;
      __c64uBypassCooldown?: boolean;
    } & Pick<C64ReadRequestOptions, (typeof FETCH_PROBE_OPTION_KEYS)[number]>,
    timeoutMs?: number,
  ): Promise<Response> {
    assertDeviceTrafficAllowed("rest", { host: this.deviceHost, url, method: options.method });
    const intent = options.__c64uIntent ?? "user";
    const forceProbe = Boolean(options.__c64uForceProbe);
    const bypassCooldown = Boolean(options.__c64uBypassCooldown) || forceProbe;
    const bypassCircuit = Boolean(options.__c64uRecoveryProbe) || forceProbe;
    const suppressCircuitContribution = Boolean(options.__c64uSuppressCircuitContribution);
    const onDispatch = options.__c64uOnDispatch;
    options.__c64uTraceSuppressed = true;
    delete (options as { __c64uIntent?: InteractionIntent }).__c64uIntent;
    delete (options as { __c64uBypassCooldown?: boolean }).__c64uBypassCooldown;
    for (const key of FETCH_PROBE_OPTION_KEYS) delete options[key];
    const nativeArrayBufferResponse = Boolean(
      (options as { __c64uNativeArrayBufferResponse?: boolean }).__c64uNativeArrayBufferResponse,
    );
    delete (options as { __c64uNativeArrayBufferResponse?: boolean }).__c64uNativeArrayBufferResponse;
    const body = options.body;

    const method = (options.method || "GET").toString().toUpperCase();

    return runWithImplicitAction(`rest.${method.toLowerCase()} ${normalizeUrlPath(url)}`, async (action) =>
      withRestInteraction(
        {
          action,
          method,
          path: normalizeUrlPath(url),
          normalizedUrl: normalizeUrlPath(url),
          intent,
          deviceHost: this.deviceHost,
          bypassCooldown,
          bypassBackoff: forceProbe,
          bypassCache: forceProbe,
          bypassCircuit,
          forceProbe,
          suppressCircuitContribution,
          baseUrl: (() => {
            try {
              return new URL(url).origin;
            } catch (error) {
              addLog("warn", "Failed to parse base URL origin for upload", {
                url,
                error: (error as Error).message,
              });
              return "";
            }
          })(),
        },
        async () => {
          const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
          const requestId = buildRequestId();
          const idleContext = getIdleContext();
          const headers = (options.headers as Record<string, string>) || {};
          const normalizedBody = normalizeNativeBinaryRequestBody(body, options.headers);
          const requestTrace = await inspectRequestPayload(normalizedBody.body);
          if (normalizedBody.transport === "file") {
            addLog("debug", "Normalized native binary request body", {
              method,
              path: normalizeUrlPath(url),
              requestId,
              contentType: getHeaderValue(options.headers, "content-type"),
            });
          }
          recordRestRequest(action, {
            method,
            url,
            normalizedUrl: normalizeUrlPath(url),
            headers: collectTraceHeaders(headers),
            body: requestTrace.body,
            payloadPreview: requestTrace.payloadPreview,
          });

          if (isSmokeModeEnabled()) {
            console.info("C64U_HTTP", JSON.stringify({ method, url }));
          }

          onDispatch?.();
          // Keep upload/control calls stateless to avoid cookie bridge lookups.
          const timedSignal = createTimedRequestSignal(options.signal ?? undefined, timeoutMs);
          // Only a bodyless native direct-device GET (readMemory) is routed through
          // CapacitorHttp.request, for the native read timeout (see capacitorHttpDeviceFetch
          // / BUG-066). The `normalizedBody.body == null` guard guarantees no body-carrying
          // upload ever takes this path, so their patched-fetch marshalling is untouched.
          const useNativeArrayBufferTransport =
            nativeArrayBufferResponse &&
            normalizedBody.body == null &&
            isNativePlatform() &&
            !url.includes(WEB_PROXY_PATH) &&
            !isLocalProxy(url);
          try {
            const response = await awaitPromiseWithAbortSignal(
              useNativeArrayBufferTransport
                ? capacitorHttpDeviceFetch(
                    url,
                    { method, headers: options.headers as Record<string, string> | undefined },
                    timeoutMs ?? CONTROL_REQUEST_TIMEOUT_MS,
                    "arraybuffer",
                  )
                : fetchWithSignalCompatibility(
                    url,
                    {
                      ...options,
                      body: normalizedBody.body,
                      credentials: options.credentials ?? "omit",
                    },
                    timedSignal.signal,
                  ),
              timedSignal.signal,
            );
            if (response.ok) {
              noteRestReachable(url, this.deviceHost);
            }
            const durationMs = Math.max(
              0,
              Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt),
            );
            const responseTrace = await inspectResponsePayload(response);
            recordRestResponse(action, {
              method,
              path: normalizeUrlPath(url),
              url,
              status: response.status,
              headers: responseTrace.headers,
              body: responseTrace.body,
              payloadPreview: responseTrace.payloadPreview,
              durationMs,
              error: null,
            });
            return response;
          } catch (error) {
            const rawMessage = (error as Error).message || "Request failed";
            const isAbort =
              (error as { name?: string }).name === "AbortError" ||
              timedSignal.didTimeout() ||
              /timed out/i.test(rawMessage);
            const isNetworkFailure = isNetworkFailureMessage(rawMessage);
            const timedOut = timedSignal.didTimeout() || /timed out/i.test(rawMessage);
            const normalizedError =
              isAbort || isNetworkFailure
                ? resolveTransportFailureMessage(rawMessage, { timedOut, timeoutMs: timedSignal.effectiveTimeoutMs })
                : rawMessage;
            const durationMs = Math.max(
              0,
              Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt),
            );
            const failure = classifyError(error);
            const callerAborted = options.signal?.aborted === true;
            const expectedFailure =
              callerAborted ||
              failure.isExpected ||
              isExpectedBackgroundNetworkFailure(
                error as Error,
                isAbort,
                isNetworkFailure,
                timedSignal.didTimeout() || /timed out/i.test(rawMessage),
              );
            recordRestResponse(action, {
              method,
              path: normalizeUrlPath(url),
              url,
              status: null,
              headers: {},
              body: null,
              payloadPreview: null,
              durationMs,
              error: error as Error,
              expectedFailure,
            });
            if (!expectedFailure) {
              recordTraceError(action, error as Error, failure);
            }
            const transientUploadFailure = isAbort || isNetworkFailure || isTransientConnectivityFailure(rawMessage);
            const uploadFailureDetails = buildErrorLogDetails(error as Error, {
              url,
              requestId,
              method,
              path: normalizeUrlPath(url),
              deviceState: idleContext.deviceState,
              idleMs: idleContext.idleMs,
              wasIdle: idleContext.wasIdle,
              durationMs,
              error: normalizedError,
              rawError: rawMessage,
            });
            if (!failure.isExpected) {
              // Always log as error so the entry is captured when the diagnostics
              // overlay is open. The transient flag marks recoverable upload failures.
              addErrorLog(
                // This path also carries readMemory, whose failures are reads, not uploads.
                nativeArrayBufferResponse ? "C64 API memory read failed" : "C64 API upload failed",
                transientUploadFailure ? { ...uploadFailureDetails, transient: true } : uploadFailureDetails,
              );
            }
            console.info(
              "C64U_HTTP_FAILURE",
              JSON.stringify({
                requestId,
                method,
                path: normalizeUrlPath(url),
                idleMs: idleContext.idleMs,
                wasIdle: idleContext.wasIdle,
                durationMs,
                error: normalizedError,
              }),
            );
            // A read the caller dropped, as closing the device switcher does, did not find the host unreachable.
            if (callerAborted && !timedSignal.didTimeout()) {
              throw annotateRestFailure(createAbortError(), "abort", { callerCancelled: true });
            }
            if (isAbort || isNetworkFailure) {
              throw annotateRestFailure(new Error(normalizedError), timedOut ? "timeout" : "network", {
                transportClass: classifyRestTransportFailure(rawMessage, timedOut, durationMs),
              });
            }
            throw error;
          } finally {
            timedSignal.cleanup();
          }
        },
      ),
    );
  }

  // About endpoints
  async getVersion(): Promise<VersionInfo> {
    return this.request("/v1/version");
  }

  async getInfo(options: C64ReadRequestOptions = {}): Promise<DeviceInfo> {
    const info = await this.request<DeviceInfo>("/v1/info", options);
    if (info && typeof info === "object") {
      this.rememberConfigEnrichmentNamespace(info);
    }
    return info;
  }

  // Config endpoints
  async getCategories(options: C64ReadRequestOptions = {}): Promise<CategoriesResponse> {
    const response = await this.request<CategoriesResponse>("/v1/configs", options);
    this.categoryPresence.recordList(response?.categories);
    return response;
  }

  async getCategory(category: string, options: C64ReadRequestOptions = {}): Promise<ConfigResponse> {
    const encoded = encodeURIComponent(category);
    const response = await this.request<ConfigResponse>(`/v1/configs/${encoded}`, options);
    this.rememberConfigCategoryItems(category, response);
    return response;
  }

  async getConfigItem(category: string, item: string, options: C64ReadRequestOptions = {}): Promise<ConfigResponse> {
    const catEncoded = encodeURIComponent(category);
    const itemEncoded = encodeURIComponent(item);
    const response = await this.request<ConfigResponse>(`/v1/configs/${catEncoded}/${itemEncoded}`, options);
    this.rememberConfigCategoryItems(category, response);
    return response;
  }

  async getConfigItems(
    category: string,
    items: string[],
    options: C64ReadRequestOptions = {},
  ): Promise<ConfigResponse> {
    const uniqueItems = Array.from(new Set(items));
    if (!uniqueItems.length || this.categoryPresence.isAbsent(category)) {
      return {
        [category]: {
          items: {},
        },
        errors: [],
      };
    }

    const skipItemEnrichment = options.__c64uSkipItemEnrichment === true;
    const cachedItems = this.getCachedConfigCategoryItems(category) ?? {};
    const mergedItems = seedConfigItemsFromCache(uniqueItems, cachedItems);
    let itemsNeedingEnrichment = new Set<string>();
    // An item the category listing omits is one the device does not have; asking for it only earns a 404.
    let categoryListed = false;
    let categoryReadError: unknown;
    try {
      const categoryPayload = await this.getCategory(category, {
        ...options,
        __c64uExpectedFailure: true,
      });
      categoryListed = true;
      const payload = categoryPayload as Record<string, any>;
      const categoryBlock = payload?.[category] ?? payload;
      const itemsBlock = categoryBlock?.items ?? categoryBlock;
      if (itemsBlock && typeof itemsBlock === "object") {
        itemsNeedingEnrichment = mergeListedConfigItems(uniqueItems, itemsBlock, cachedItems, mergedItems);
      }
    } catch (error) {
      const categoryErrorMessage = error instanceof Error ? error.message : String(error ?? "");
      if (parseHttpStatusFromErrorMessage(categoryErrorMessage) === 404) {
        this.categoryPresence.recordMissing(category);
        addLog("debug", "Category config fetch returned 404; treating category as unavailable", {
          category,
          error: categoryErrorMessage,
        });
        return {
          [category]: {
            items: {},
          },
          errors: [],
        };
      }

      // Dropped by a device switch: one request per item would go to the new device, which may not have them.
      if (isAbortLikeError(error)) throw error;

      if (isDeviceNotReadyRequestGate(categoryErrorMessage)) {
        addLog("warn", "Category config fetch skipped item fallback because device is not ready", {
          category,
          error: categoryErrorMessage,
          itemCount: uniqueItems.length,
        });
        throw error;
      }

      categoryReadError = error;
      addLog("debug", "Category config fetch failed; falling back to item fetches", {
        category,
        error: categoryErrorMessage,
      });
    }

    const missingItems = uniqueItems.filter(
      (item) =>
        (!categoryListed && !Object.prototype.hasOwnProperty.call(mergedItems, item)) ||
        itemsNeedingEnrichment.has(item),
    );
    if (!skipItemEnrichment && missingItems.length > 0) {
      const responses = await Promise.allSettled(
        missingItems.map((item) =>
          this.getConfigItem(category, item, {
            ...options,
            __c64uExpectedMissing: true,
          }),
        ),
      );
      mergeFetchedConfigItems(category, missingItems, responses, mergedItems);
    }

    // An empty answer after a failed read would be cached as a success and render blank controls.
    if (categoryReadError !== undefined && !uniqueItems.some((item) => Object.hasOwn(mergedItems, item))) {
      throw categoryReadError;
    }

    return {
      [category]: {
        items: mergedItems,
      },
      errors: [],
    };
  }

  /** Every category's current values in one read (firmware wildcard), recorded for categories the cache tracks. */
  async getAllConfigCategories(options: C64ReadRequestOptions = {}): Promise<Record<string, unknown>> {
    const response = await this.request<Record<string, unknown>>("/v1/configs/*", options);
    Object.keys(response ?? {}).forEach((category) => {
      if (category === "errors" || !this.getCachedConfigCategoryItems(category)) return;
      this.rememberConfigCategoryItems(category, { [category]: response[category] });
    });
    return response;
  }

  /** What `getConfigItems(category, items)` would return, built from a `getAllConfigCategories` response. */
  selectConfigItems(allCategories: Record<string, unknown>, category: string, items: string[]): ConfigResponse | null {
    if (!Object.prototype.hasOwnProperty.call(allCategories, category)) return null;
    const uniqueItems = Array.from(new Set(items));
    const cachedItems = this.getCachedConfigCategoryItems(category) ?? {};
    const mergedItems = seedConfigItemsFromCache(uniqueItems, cachedItems);
    const itemsBlock = getConfigCategoryItems({ [category]: allCategories[category] }, category);
    mergeListedConfigItems(uniqueItems, itemsBlock, cachedItems, mergedItems);
    return { [category]: { items: mergedItems }, errors: [] };
  }

  async setConfigValue(
    category: string,
    item: string,
    value: string | number,
    options: C64ReadRequestOptions = {},
  ): Promise<ConfigResponse> {
    const catEncoded = encodeURIComponent(category);
    const itemEncoded = encodeURIComponent(item);
    const categoryPayload = {
      [category]: {
        items: await this.ensureConfigCategoryItems(category, [item]),
      },
    };
    const resolvedValue = resolveConfigWriteValue(category, item, value, categoryPayload);
    const valEncoded = encodeURIComponent(String(resolvedValue));
    validateConfigWrite({
      category,
      item,
      value: resolvedValue,
      categoryPayload,
    });
    const ledgerBaseUrl = buildBaseUrlFromDeviceHost(this.deviceHost);
    const response = await scheduleConfigWrite(
      () =>
        this.request<ConfigResponse>(`/v1/configs/${catEncoded}/${itemEncoded}?value=${valEncoded}`, {
          method: "PUT",
          ...CONFIG_WRITE_REQUEST_OPTIONS,
          ...options,
        }),
      { seekCpuSpeedWrite: Boolean(options.__c64uSeekCpuSpeedWrite) },
    );
    this.assertConfigWriteAccepted(response, { category, item, value: resolvedValue });
    this.setCachedConfigValue(category, item, resolvedValue);
    recordConfigWrite(ledgerBaseUrl, category, item, resolvedValue);
    // The device has now EFFECTUATED this value but has not written it to flash — that needs a
    // separate `save_to_flash`, which is what this arms. Only after the write was accepted: a
    // rejected write left nothing to persist.
    this.noteConfigWriteForFlash(options);
    return response;
  }

  /** Tells the flash-persist policy what kind of write just landed (HARD27-011). */
  private noteConfigWriteForFlash(options: C64ReadRequestOptions): void {
    noteConfigWriteForFlash(options, () => this.saveConfig({ __c64uIntent: "user" }));
  }

  // HARD19-025: the firmware reports flash-save/load and reset-to-default failures
  // as HTTP 200 with a non-empty `errors` array (same convention as every config
  // write). These three endpoints were the only config operations that skipped
  // assertConfigWriteAccepted, so a failed "To flash" still toasted success and the
  // user's tuning silently vanished on the next power-up. Assert like every other
  // config write so a rejection reaches the error path.
  async saveConfig(options: C64ReadRequestOptions = {}): Promise<{ errors: string[] }> {
    const response = await scheduleConfigWrite(() =>
      this.request<{ errors: string[] }>("/v1/configs:save_to_flash", { method: "PUT", ...options }),
    );
    this.assertConfigWriteAccepted(response, { category: "flash-save" });
    notePersistedToFlash();
    return response;
  }

  async loadConfig(options: C64ReadRequestOptions = {}): Promise<{ errors: string[] }> {
    const ledgerBaseUrl = buildBaseUrlFromDeviceHost(this.deviceHost);
    const response = await scheduleConfigWrite(() =>
      this.request<{ errors: string[] }>("/v1/configs:load_from_flash", { method: "PUT", ...options }),
    );
    this.assertConfigWriteAccepted(response, { category: "flash-load" });
    notePersistedToFlash();
    markConfigStoreReplaced(ledgerBaseUrl);
    return response;
  }

  async resetConfig(options: C64ReadRequestOptions = {}): Promise<{ errors: string[] }> {
    const ledgerBaseUrl = buildBaseUrlFromDeviceHost(this.deviceHost);
    const response = await scheduleConfigWrite(() =>
      this.request<{ errors: string[] }>("/v1/configs:reset_to_default", { method: "PUT", ...options }),
    );
    this.assertConfigWriteAccepted(response, { category: "reset-defaults" });
    markConfigStoreReplaced(ledgerBaseUrl);
    return response;
  }

  async updateConfigBatch(
    payload: Record<string, Record<string, string | number>>,
    options: C64ReadRequestOptions = {},
  ): Promise<{ errors: string[] }> {
    const categories = Object.entries(payload);
    const resolvedEntriesByCategory: Record<string, Array<[string, string | number]>> = {};
    await Promise.all(
      categories.map(async ([category, updates]) => {
        const categoryPayload = {
          [category]: {
            items: await this.ensureConfigCategoryItems(category, Object.keys(updates)),
          },
        };
        const resolvedEntries = orderFirmwareSafeConfigUpdates(category, updates).map(
          ([item, value]): [string, string | number] => [
            item,
            resolveConfigWriteValue(category, item, value, categoryPayload),
          ],
        );
        resolvedEntriesByCategory[category] = resolvedEntries;
        validateConfigBatchWrite({
          category,
          updates: Object.fromEntries(resolvedEntries),
          categoryPayload,
        });
      }),
    );
    const mergedEntriesByCategory: Array<[string, Array<[string, string | number]>]> = [];
    const sequentialPayloads: Array<Record<string, Record<string, string | number>>> = [];
    Object.entries(resolvedEntriesByCategory).forEach(([category, entries]) => {
      if (requiresSequentialItemWrites(category, entries)) {
        entries.forEach(([item, value]) => {
          sequentialPayloads.push({ [category]: { [item]: value } });
        });
        return;
      }
      mergedEntriesByCategory.push([category, entries]);
    });
    const requestPayloads = [...chunkMergedConfigEntries(mergedEntriesByCategory), ...sequentialPayloads];
    const errors: string[] = [];
    for (const requestPayload of requestPayloads) {
      // Device-safety: the firmware's `POST /v1/configs` handler buffers the
      // request body into a temp file before parsing it (TempfileWriter on the
      // single-threaded embedded HTTP task). Under rapid interactive writes —
      // e.g. dragging an LED brightness/colour slider — that filesystem churn
      // stalls and then drops the device's whole network stack (verified on
      // hardware: a single such POST takes c64u offline). The body-less
      // `PUT /v1/configs/{cat}/{item}?value=` path has no temp file and survives
      // sustained rapid writes. So whenever a payload is a single item (the slider
      // case and most interactive writes), send it via PUT; only genuine
      // multi-item batches keep the POST form.
      const single = singleConfigEntry(requestPayload);
      const run = (): Promise<{ errors: string[] }> =>
        single
          ? this.request(
              `/v1/configs/${encodeURIComponent(single.category)}/${encodeURIComponent(single.item)}?value=${encodeURIComponent(String(single.value))}`,
              {
                method: "PUT",
                ...CONFIG_WRITE_REQUEST_OPTIONS,
                ...options,
              },
            )
          : this.request("/v1/configs", {
              method: "POST",
              ...CONFIG_WRITE_REQUEST_OPTIONS,
              ...options,
              body: JSON.stringify(requestPayload),
            });
      const ledgerBaseUrl = buildBaseUrlFromDeviceHost(this.deviceHost);
      const response = await scheduleConfigWrite(run);
      this.assertConfigWriteAccepted(response, { payload: requestPayload });
      Object.entries(requestPayload).forEach(([category, updates]) => {
        Object.entries(updates).forEach(([item, value]) => {
          this.setCachedConfigValue(category, item, value);
          recordConfigWrite(ledgerBaseUrl, category, item, value);
        });
      });
      errors.push(...(response.errors ?? []));
      this.noteConfigWriteForFlash(options);
    }
    return { errors };
  }

  // Machine control endpoints
  // The machine control verbs are fire-and-forget: the firmware acts on the PUT
  // and its reply body carries nothing worth inspecting, so success-body
  // inspection is skipped for all of them alike.
  private machineAction(verb: string): Promise<{ errors: string[] }> {
    return this.request(`/v1/machine:${verb}`, {
      method: "PUT",
      timeoutMs: CONTROL_REQUEST_TIMEOUT_MS,
      __c64uSkipSuccessBodyInspection: true,
    });
  }

  async machineReset(): Promise<{ errors: string[] }> {
    return this.machineAction("reset");
  }

  async machineReboot(): Promise<{ errors: string[] }> {
    return this.machineAction("reboot");
  }

  async machinePause(): Promise<{ errors: string[] }> {
    return this.machineAction("pause");
  }

  async machineResume(): Promise<{ errors: string[] }> {
    return this.machineAction("resume");
  }

  async machinePowerOff(): Promise<{ errors: string[] }> {
    return this.machineAction("poweroff");
  }

  async machineMenuButton(): Promise<{ errors: string[] }> {
    return this.machineAction("menu_button");
  }

  async getMachineInputState(options: C64ReadRequestOptions = {}): Promise<MachineInputStateResponse> {
    const response = await this.request<MachineInputStateResponse>("/v1/machine:input", {
      timeoutMs: CONTROL_REQUEST_TIMEOUT_MS,
      ...options,
    });
    this.assertActionAccepted(response, "machine input state read");
    return response;
  }

  // HARD12-017: relay keyboard/joystick events to the C64 (U64-family + machine:input
  // firmware only; gated by deviceCapabilities.supportsMachineInput before use).
  // HARD13: the relay is a purpose-built, low-latency, high-frequency lane. It
  // must NOT be governed by the bulk-REST circuit breaker / backoff / cooldown /
  // shared concurrency semaphore that protect heavy config/drive reads: those
  // trip on transient (e.g. Wi-Fi roam) failures or saturate under polling and
  // would silently stall key/joystick relay even while the device is fast. The
  // relay has its own rate limit (machineInputThrottle) and drop-coalesce, so it
  // bypasses those governors and runs on its own single-slot input lane, keeping
  // throughput at the configured >=10/sec floor independent of polling load.
  async sendMachineInputBatch(batch: MachineInputBatch): Promise<MachineInputStateResponse> {
    const response = await this.request<MachineInputStateResponse>("/v1/machine:input", {
      method: "POST",
      timeoutMs: CONTROL_REQUEST_TIMEOUT_MS,
      body: JSON.stringify(batch),
      __c64uBypassCircuit: true,
      __c64uBypassBackoff: true,
      __c64uBypassCooldown: true,
      __c64uInputLane: true,
    });
    this.assertActionAccepted(response, "machine input event batch");
    return response;
  }

  /**
   * Tell the device to start streaming `stream` to `ip` (host:port).
   */
  async startStream(stream: string, ip: string): Promise<{ errors: string[] }> {
    const response = await this.request<{ errors: string[] }>(
      `/v1/streams/${encodeURIComponent(stream)}:start?ip=${encodeURIComponent(ip)}`,
      {
        method: "PUT",
        timeoutMs: CONTROL_REQUEST_TIMEOUT_MS,
      },
    );
    this.assertActionAccepted(response, `stream ${stream} start`);
    return response;
  }

  async startWifiStream(stream: "video" | "audio", ip: string, options: WifiStreamOptions): Promise<void> {
    const path = streamsApi.wifiStreamStartPath(stream, ip, options);
    const response = await this.request<{ errors: string[] }>(path, streamsApi.WIFI_START_REQUEST);
    this.assertActionAccepted(response, `stream ${stream} start over Wi-Fi`);
  }

  async listStreams(options: streamsApi.StopStreamOptions = {}): Promise<streamsApi.RunningStream[]> {
    const body = await this.request<unknown>("/v1/streams", {
      ...streamsApi.STREAM_LIST_REQUEST,
      __c64uSuppressAuthChallenge: options.suppressAuthChallenge,
    });
    return streamsApi.parseRunningStreams(body);
  }

  async stopStream(stream: string, options: streamsApi.StopStreamOptions = {}): Promise<{ errors: string[] }> {
    const response = await this.request<{ errors: string[] }>(streamsApi.streamStopPath(stream, options.link), {
      method: "PUT",
      timeoutMs: CONTROL_REQUEST_TIMEOUT_MS,
      __c64uSkipSuccessBodyInspection: true,
      __c64uInspectSkippedSuccessBody: true,
      __c64uSuppressAuthChallenge: options.suppressAuthChallenge,
    });
    this.assertActionAccepted(response, `stream ${stream} stop`);
    return response;
  }

  /** The picture of the C64 as a PNG, which needs no running stream. */
  async takeScreenshot(): Promise<Blob> {
    const response = await this.fetchWithTimeout(
      `${this.getBaseUrl()}/v1/machine:screenshot?format=png`,
      { headers: { ...this.buildAuthHeaders() }, __c64uNativeArrayBufferResponse: true },
      CONTROL_REQUEST_TIMEOUT_MS,
    );
    if (!response.ok) {
      this.maybeRaiseAuthChallenge(response.status, false, response.headers);
      throw await screenshotFailure(response);
    }
    return new Blob([await response.arrayBuffer()], { type: "image/png" });
  }

  async readMemory(address: string, length = 1, options: C64ReadRequestOptions = {}): Promise<Uint8Array> {
    const path = `/v1/machine:readmem?address=${address}&length=${length}`;
    const baseUrl = this.getBaseUrl();
    const url = `${baseUrl}${path}`;
    const headers: Record<string, string> = {
      ...this.buildAuthHeaders(),
    };
    const response = await this.fetchWithTimeout(
      url,
      {
        headers,
        signal: options.signal,
        __c64uIntent: options.__c64uIntent,
        __c64uBypassCooldown: options.__c64uBypassCooldown,
        __c64uForceProbe: options.__c64uForceProbe,
        __c64uRecoveryProbe: options.__c64uRecoveryProbe,
        __c64uSuppressCircuitContribution: options.__c64uSuppressCircuitContribution,
        __c64uOnDispatch: options.__c64uOnDispatch,
        // Bodyless GET: route through CapacitorHttp.request on native so the binary read
        // gets a real native read timeout and a dead pooled connection is evicted after a
        // device reboot instead of hanging (BUG-066).
        __c64uNativeArrayBufferResponse: true,
      },
      options.timeoutMs ?? CONTROL_REQUEST_TIMEOUT_MS,
    );
    if (!response.ok) {
      this.maybeRaiseAuthChallenge(
        response.status,
        Boolean(options.__c64uSuppressAuthChallenge) || options.__c64uIntent === "system",
        response.headers,
      );
      throw new Error(`readMemory failed: HTTP ${response.status}`);
    }
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("application/octet-stream") || contentType.includes("application/binary")) {
      const buffer = await response.arrayBuffer();
      return new Uint8Array(buffer);
    }
    // Fall back to JSON parsing
    const payload = (await response.json()) as { data?: string | number[] };
    const data = payload.data;
    if (!data) return new Uint8Array();
    if (typeof data === "string") {
      let binary: string;
      try {
        binary = atob(data);
      } catch (error) {
        throw new Error(
          `readMemory ${address} length ${length} returned malformed base64 data (${data.length} characters)`,
          {
            cause: error,
          },
        );
      }
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }
    return new Uint8Array(data);
  }

  async writeMemory(
    address: string,
    data: Uint8Array,
    options: C64ReadRequestOptions = {},
  ): Promise<{ errors: string[] }> {
    const hex = Array.from(data)
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("");
    return this.request(`/v1/machine:writemem?address=${address}&data=${hex}`, {
      method: "PUT",
      ...options,
    });
  }

  async writeMemoryBlock(
    address: string,
    data: Uint8Array,
    options: C64ReadRequestOptions = {},
  ): Promise<{ errors: string[] }> {
    const path = `/v1/machine:writemem?address=${address}`;
    const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    let status: number | "error" = "error";
    const method = "POST";
    let response: Response;
    try {
      const baseUrl = this.getBaseUrl();
      const payload = new Uint8Array(data).buffer;
      response = await this.fetchWithTimeout(
        `${baseUrl}${path}`,
        {
          method,
          headers: {
            ...this.buildAuthHeaders(),
            "Content-Type": "application/octet-stream",
          },
          body: payload,
          signal: options.signal,
          __c64uIntent: options.__c64uIntent,
        },
        options.timeoutMs ?? RAM_BLOCK_WRITE_TIMEOUT_MS,
      );
      status = response.status;
    } finally {
      this.logRestCall(method, path, status, startedAt);
    }

    if (!response.ok) {
      const error = new Error(buildHttpErrorMessage(response.status, response.statusText));
      addErrorLog(
        "Memory DMA write failed",
        buildErrorLogDetails(error, {
          status: response.status,
          statusText: response.statusText,
        }),
      );
      throw error;
    }

    return this.parseResponseJson(response, path, {
      allowNonJsonSuccess: true,
    });
  }

  // Drive endpoints
  async getDrives(options: C64ReadRequestOptions = {}): Promise<DrivesResponse> {
    return this.request("/v1/drives", options);
  }

  async mountDrive(
    drive: "a" | "b",
    image: string,
    type?: string,
    mode?: "readwrite" | "readonly" | "unlinked",
  ): Promise<{ errors: string[] }> {
    let path = `/v1/drives/${drive}:mount?image=${encodeURIComponent(image)}`;
    if (type) path += `&type=${encodeURIComponent(type)}`;
    if (mode) path += `&mode=${encodeURIComponent(mode)}`;
    const response = await this.request<{ errors: string[] }>(path, {
      method: "PUT",
      timeoutMs: MOUNT_REQUEST_TIMEOUT_MS,
    });
    this.assertDriveWriteAccepted(response, "mount", drive);
    return response;
  }

  // The shape every binary-upload endpoint shares: resolve the filename and
  // validate the bytes, POST them as one octet-stream body, log the REST call
  // whether or not it got that far, then parse. Callers supply what differs and
  // assert the parsed body themselves, because a drive mount and a runner
  // report a refusal differently.
  private async postBinaryUpload(
    file: Blob,
    spec: {
      path: string;
      operation: string;
      expectedType?: SupportedC64FileType;
      resolveFilename: () => string;
      failureLogMessage: string;
      onPayloadReady?: (upload: { headers: Record<string, string>; body: ArrayBuffer }, baseUrl: string) => void;
    },
    options: C64ReadRequestOptions,
  ): Promise<{ errors: string[] }> {
    const { path } = spec;
    const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    let status: number | "error" = "error";
    const method = "POST";
    let response: Response;
    try {
      const baseUrl = this.getBaseUrl();
      const upload = await this.buildBinaryUploadRequest(file, {
        filename: spec.resolveFilename(),
        operation: spec.operation,
        endpoint: path,
        expectedType: spec.expectedType,
      });
      spec.onPayloadReady?.(upload, baseUrl);
      response = await this.fetchWithTimeout(
        `${baseUrl}${path}`,
        {
          method,
          headers: upload.headers,
          body: upload.body,
          signal: options.signal,
          __c64uIntent: options.__c64uIntent,
        },
        options.timeoutMs ?? UPLOAD_REQUEST_TIMEOUT_MS,
      );
      status = response.status;
    } finally {
      this.logRestCall(method, path, status, startedAt);
    }

    if (!response.ok) {
      const error = new Error(buildHttpErrorMessage(response.status, response.statusText));
      addErrorLog(
        spec.failureLogMessage,
        buildErrorLogDetails(error, {
          status: response.status,
          statusText: response.statusText,
        }),
      );
      throw error;
    }

    return this.parseResponseJson<{ errors: string[] }>(response, path, {
      allowNonJsonSuccess: true,
    });
  }

  async mountDriveUpload(
    drive: "a" | "b",
    image: Blob,
    type?: string,
    mode?: "readwrite" | "readonly" | "unlinked",
    metadata: UploadValidationMetadata = {},
    options: C64ReadRequestOptions = {},
  ): Promise<{ errors: string[] }> {
    let path = `/v1/drives/${drive}:mount`;
    if (type || mode) {
      const params = new URLSearchParams();
      if (type) params.set("type", type);
      if (mode) params.set("mode", mode);
      path = `${path}?${params.toString()}`;
    }

    const result = await this.postBinaryUpload(
      image,
      {
        path,
        operation: "DRIVE_MOUNT_UPLOAD",
        expectedType: resolveDiskUploadType(type),
        resolveFilename: () => metadata.filename ?? extractUploadFilename(image, `disk.${type ?? "img"}`),
        failureLogMessage: "Drive mount upload failed",
        onPayloadReady: (upload, baseUrl) => {
          addLog("debug", "Drive mount upload payload ready", {
            drive,
            type: type ?? null,
            mode: mode ?? null,
            baseUrl,
            deviceHost: this.deviceHost,
            fingerprint: buildBinaryFingerprint(new Uint8Array(upload.body)),
          });
          addLog("debug", "Drive mount upload payload prepared", {
            drive,
            type: type ?? null,
            mode: mode ?? null,
            sizeBytes: typeof image?.size === "number" ? image.size : null,
            baseUrl,
            deviceHost: this.deviceHost,
          });
        },
      },
      options,
    );
    this.assertDriveWriteAccepted(result, "mount", drive);
    return result;
  }

  async unmountDrive(drive: "a" | "b"): Promise<{ errors: string[] }> {
    const response = await this.request<{ errors: string[] }>(`/v1/drives/${drive}:remove`, {
      method: "PUT",
      timeoutMs: MOUNT_REQUEST_TIMEOUT_MS,
    });
    this.assertDriveWriteAccepted(response, "eject", drive);
    return response;
  }

  async resetDrive(drive: string): Promise<{ errors: string[] }> {
    return this.request(`/v1/drives/${drive}:reset`, { method: "PUT" });
  }

  async driveOn(drive: string): Promise<{ errors: string[] }> {
    return this.request(`/v1/drives/${drive}:on`, { method: "PUT" });
  }

  async driveOff(drive: string): Promise<{ errors: string[] }> {
    return this.request(`/v1/drives/${drive}:off`, { method: "PUT" });
  }

  async setDriveMode(drive: string, mode: "1541" | "1571" | "1581"): Promise<{ errors: string[] }> {
    return this.request(`/v1/drives/${drive}:set_mode?mode=${mode}`, {
      method: "PUT",
    });
  }

  // Runner endpoints
  async playSid(file: string, songNr?: number): Promise<{ errors: string[] }> {
    let path = `/v1/runners:sidplay?file=${encodeURIComponent(file)}`;
    if (songNr !== undefined) path += `&songnr=${songNr}`;
    const baseUrl = this.getBaseUrl();
    const headers = this.buildAuthHeaders();
    addLog("debug", "SID playback request", {
      baseUrl,
      deviceHost: this.deviceHost,
      url: `${baseUrl}${path}`,
      headerKeys: Object.keys(headers),
      proxyHostHeader: headers["X-C64U-Host"] ?? null,
      hasPasswordHeader: Boolean(headers["X-Password"]),
    });
    const response = await this.request<{ errors: string[] }>(path, {
      method: "PUT",
      timeoutMs: PLAYBACK_REQUEST_TIMEOUT_MS,
    });
    this.assertActionAccepted(response, "SID playback");
    return response;
  }

  async playSidUpload(
    sidFile: Blob,
    songNr?: number,
    sslFile?: Blob,
    metadata: UploadValidationMetadata = {},
    options: C64ReadRequestOptions = {},
  ): Promise<{ errors: string[] }> {
    const url = new URL(`${this.getBaseUrl()}/v1/runners:sidplay`);
    if (songNr !== undefined) {
      url.searchParams.set("songnr", String(songNr));
    }
    const headers = this.buildAuthHeaders();

    const sidUploadBody =
      typeof sidFile.arrayBuffer === "function"
        ? await sidFile.arrayBuffer()
        : await new Response(sidFile).arrayBuffer();
    this.validateUploadBytes(sidUploadBody, {
      filename: metadata.filename ?? extractUploadFilename(sidFile, "track.sid"),
      operation: "SID_PLAY_UPLOAD",
      endpoint: `${url.pathname}${url.search}`,
      expectedType: "sid",
    });

    const form = new FormData();
    form.append("file", sidFile, (sidFile as any).name ?? "track.sid");
    if (sslFile) {
      form.append("file", sslFile, (sslFile as any).name ?? "songlengths.ssl");
    }

    const path = `${url.pathname}${url.search}`;
    const method = "POST";
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= SID_UPLOAD_MAX_ATTEMPTS; attempt += 1) {
      const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
      let status: number | "error" = "error";
      try {
        const response = await this.fetchWithTimeout(
          url.toString(),
          {
            method,
            headers,
            body: form,
            signal: options.signal,
            __c64uIntent: options.__c64uIntent,
          },
          options.timeoutMs ?? UPLOAD_REQUEST_TIMEOUT_MS,
        );
        status = response.status;

        if (!response.ok) {
          const error = new Error(buildHttpErrorMessage(response.status, response.statusText));
          addErrorLog(
            "SID upload failed",
            buildErrorLogDetails(error, {
              status: response.status,
              statusText: response.statusText,
              attempt,
              maxAttempts: SID_UPLOAD_MAX_ATTEMPTS,
            }),
          );
          throw error;
        }

        const parsed = await this.parseResponseJson<{ errors: string[] }>(response, path, {
          allowNonJsonSuccess: true,
        });
        this.assertActionAccepted(parsed, "SID upload playback");
        return parsed;
      } catch (error) {
        const err = error as Error;
        lastError = err;
        const transient = isSidUploadTransientFailure(err);
        if (attempt < SID_UPLOAD_MAX_ATTEMPTS && transient) {
          const retryDelayMs = NETWORK_RETRY_DELAY_MS * Math.pow(2, attempt - 1);
          const failure = classifyError(err);
          addLog("warn", "SID upload retry scheduled", {
            path,
            attempt,
            maxAttempts: SID_UPLOAD_MAX_ATTEMPTS,
            retryDelayMs,
            failureClass: failure.failureClass,
            errorCategory: failure.category,
            error: err.message,
          });
          await wait(retryDelayMs);
          continue;
        }
        throw err;
      } finally {
        this.logRestCall(method, path, status, startedAt);
      }
    }

    throw lastError ?? new Error("SID upload failed");
  }

  async playMod(file: string): Promise<{ errors: string[] }> {
    const response = await this.request<{ errors: string[] }>(`/v1/runners:modplay?file=${encodeURIComponent(file)}`, {
      method: "PUT",
      timeoutMs: PLAYBACK_REQUEST_TIMEOUT_MS,
    });
    this.assertActionAccepted(response, "MOD playback");
    return response;
  }

  async playModUpload(
    modFile: Blob,
    metadata: UploadValidationMetadata = {},
    options: C64ReadRequestOptions = {},
  ): Promise<{ errors: string[] }> {
    const parsed = await this.postBinaryUpload(
      modFile,
      {
        path: "/v1/runners:modplay",
        operation: "MOD_PLAY_UPLOAD",
        expectedType: "mod",
        resolveFilename: () => metadata.filename ?? extractUploadFilename(modFile, "track.mod"),
        failureLogMessage: "MOD upload failed",
      },
      options,
    );
    this.assertActionAccepted(parsed, "MOD upload playback");
    return parsed;
  }

  async runPrg(file: string): Promise<{ errors: string[] }> {
    const response = await this.request<{ errors: string[] }>(`/v1/runners:run_prg?file=${encodeURIComponent(file)}`, {
      method: "PUT",
      timeoutMs: PLAYBACK_REQUEST_TIMEOUT_MS,
    });
    this.assertActionAccepted(response, "PRG run");
    return response;
  }

  async runPrgUpload(
    prgFile: Blob,
    metadata: UploadValidationMetadata = {},
    options: C64ReadRequestOptions = {},
  ): Promise<{ errors: string[] }> {
    const parsed = await this.postBinaryUpload(
      prgFile,
      {
        path: "/v1/runners:run_prg",
        operation: "PRG_RUN_UPLOAD",
        expectedType: "prg",
        resolveFilename: () => metadata.filename ?? extractUploadFilename(prgFile, "program.prg"),
        failureLogMessage: "PRG upload failed",
      },
      options,
    );
    this.assertActionAccepted(parsed, "PRG upload run");
    return parsed;
  }

  async loadPrg(file: string): Promise<{ errors: string[] }> {
    const response = await this.request<{ errors: string[] }>(`/v1/runners:load_prg?file=${encodeURIComponent(file)}`, {
      method: "PUT",
      timeoutMs: PLAYBACK_REQUEST_TIMEOUT_MS,
    });
    this.assertActionAccepted(response, "PRG load");
    return response;
  }

  async loadPrgUpload(
    prgFile: Blob,
    metadata: UploadValidationMetadata = {},
    options: C64ReadRequestOptions = {},
  ): Promise<{ errors: string[] }> {
    const parsed = await this.postBinaryUpload(
      prgFile,
      {
        path: "/v1/runners:load_prg",
        operation: "PRG_LOAD_UPLOAD",
        expectedType: "prg",
        resolveFilename: () => metadata.filename ?? extractUploadFilename(prgFile, "program.prg"),
        failureLogMessage: "PRG upload failed",
      },
      options,
    );
    this.assertActionAccepted(parsed, "PRG upload load");
    return parsed;
  }

  async runCartridge(file: string): Promise<{ errors: string[] }> {
    const response = await this.request<{ errors: string[] }>(`/v1/runners:run_crt?file=${encodeURIComponent(file)}`, {
      method: "PUT",
      timeoutMs: PLAYBACK_REQUEST_TIMEOUT_MS,
    });
    this.assertActionAccepted(response, "CRT run");
    return response;
  }

  /**
   * Content Explorer capability F: create a formatted blank disk image on the
   * device. Formatting on slow USB media can exceed the normal REST budget, so
   * this call gets an elevated (~30s) timeout. See src/lib/disks/createDisk.ts for
   * the validated URL/param building (rejects the virtual `/`, clamps the label,
   * bounds the track count).
   */
  async createDisk(args: CreateDiskArgs): Promise<CreateDiskResult> {
    const plan = buildCreateDiskPlan(args);
    const response = await this.request<{ errors: string[] }>(plan.path, {
      method: "PUT",
      timeoutMs: DISK_CREATE_REQUEST_TIMEOUT_MS,
      __c64uSkipSuccessBodyInspection: true,
      __c64uInspectSkippedSuccessBody: true,
    });
    this.assertActionAccepted(response, `create ${plan.kind} disk`);
    return { ...plan };
  }

  async runCartridgeUpload(
    crtFile: Blob,
    metadata: UploadValidationMetadata = {},
    options: C64ReadRequestOptions = {},
  ): Promise<{ errors: string[] }> {
    const parsed = await this.postBinaryUpload(
      crtFile,
      {
        path: "/v1/runners:run_crt",
        operation: "CRT_RUN_UPLOAD",
        expectedType: "crt",
        resolveFilename: () => requireUploadFilename(crtFile, metadata, "CRT_RUN_UPLOAD"),
        failureLogMessage: "CRT upload failed",
      },
      options,
    );
    this.assertActionAccepted(parsed, "CRT upload run");
    return parsed;
  }
}

// Singleton instance
let apiInstance: C64API | null = null;
let apiProxy: C64API | null = null;

const createApiProxy = (api: C64API): C64API =>
  new Proxy(api, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value === "function") {
        return value.bind(target);
      }
      return value;
    },
  });

const isTestProbeEnabled = () => {
  if (readViteEnv()?.VITE_ENABLE_TEST_PROBES === "1") return true;
  if (typeof window !== "undefined") {
    const win = window as Window & { __c64uTestProbeEnabled?: boolean };
    return win.__c64uTestProbeEnabled === true;
  }
  return false;
};

const resolveInjectedTestBaseUrl = () => {
  if (typeof window === "undefined" || !isTestProbeEnabled()) return null;
  const win = window as Window & {
    __c64uExpectedBaseUrl?: string;
    __c64uMockServerBaseUrl?: string;
  };
  const rawUrl = win.__c64uExpectedBaseUrl ?? win.__c64uMockServerBaseUrl ?? null;
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).toString();
  } catch (error) {
    addLog("warn", "Failed to parse injected test base URL", {
      baseUrl: rawUrl,
      error: (error as Error).message,
    });
    return rawUrl;
  }
};

export function getC64API(): C64API {
  if (!apiInstance) {
    const storedDeviceHost = resolveDeviceHostFromStorage();
    const injectedTestBaseUrl = resolveInjectedTestBaseUrl();
    const resolvedDeviceHost = injectedTestBaseUrl ? getDeviceHostFromBaseUrl(injectedTestBaseUrl) : storedDeviceHost;
    const resolvedBaseUrl = resolvePlatformApiBaseUrl(
      resolvedDeviceHost,
      injectedTestBaseUrl ?? buildBaseUrlFromDeviceHost(storedDeviceHost),
    );
    const cachedPassword = getCachedPassword();
    apiInstance = new C64API(resolvedBaseUrl, cachedPassword ?? undefined, resolvedDeviceHost);
    if (!lastDeviceHost) {
      lastDeviceHost = apiInstance.getDeviceHost();
    }
    if (hasStoredPasswordFlag() && cachedPassword === null) {
      void loadStoredPassword()
        .then((password) => {
          apiInstance?.setPassword(password ?? undefined);
        })
        .catch((error) => {
          // The native keystore can reject if locked/unavailable; don't let it
          // surface as an unhandled rejection — the password stays unset and a
          // later auth challenge handles it.
          addLog("warn", "Failed to hydrate stored device password", {
            error: error instanceof Error ? error.message : String(error ?? "unknown error"),
          });
        });
    }
  }
  if (!apiProxy) {
    apiProxy = createApiProxy(apiInstance);
  }
  return apiProxy;
}

const persistPassword = (password: string | undefined) => {
  if (password) {
    storePassword(password).catch((error) => {
      addErrorLog("Failed to persist password to secure storage", { error: (error as Error).message });
    });
  } else {
    clearStoredPassword().catch((error) => {
      addErrorLog("Failed to clear password from secure storage", { error: (error as Error).message });
    });
  }
};

export function updateC64APIConfig(
  baseUrl: string,
  password?: string,
  deviceHost?: string,
  options?: { reason?: string; keepStoredPassword?: boolean },
) {
  const api = getC64API();
  const resolvedDeviceHost = resolvePreferredDeviceHost(baseUrl, deviceHost, {
    preserveLocalhostBaseUrl: getSmokeConfig()?.target === "mock",
  });
  const resolvedBaseUrl = resolvePlatformApiBaseUrl(resolvedDeviceHost, buildBaseUrlFromDeviceHost(resolvedDeviceHost));

  api.setBaseUrl(resolvedBaseUrl);
  api.setPassword(password);
  api.setDeviceHost(resolvedDeviceHost);
  // A host the user enters is never the simulated device, so its token must not follow them there.
  api.setMockToken(undefined);
  localStorage.removeItem("c64u_base_url");
  persistDeviceHostToStorage(resolvedDeviceHost);
  localStorage.removeItem("c64u_password");
  updateSelectedSavedDeviceConnection({
    deviceHost: resolvedDeviceHost,
    passwordPresent: options?.keepStoredPassword ? Boolean(getSelectedSavedDevice()?.hasPassword) : Boolean(password),
    httpPort: getDeviceHostHttpPort(resolvedDeviceHost, resolvedBaseUrl),
  });
  if (!options?.keepStoredPassword) persistPassword(password);

  addLog("info", "API routing updated (persisted)", {
    baseUrl: resolvedBaseUrl,
    deviceHost: resolvedDeviceHost,
  });
  logDeviceHostChange(resolvedDeviceHost, {
    baseUrl: resolvedBaseUrl,
    mode: "persisted",
  });
  if (isSmokeModeEnabled()) {
    console.info(
      "C64U_ROUTING_UPDATED",
      JSON.stringify({
        baseUrl: resolvedBaseUrl,
        deviceHost: resolvedDeviceHost,
        mode: "persisted",
      }),
    );
  }

  window.dispatchEvent(
    new CustomEvent("c64u-connection-change", {
      detail: {
        baseUrl: resolvedBaseUrl,
        password: password || "",
        deviceHost: resolvedDeviceHost,
        reason: options?.reason,
        // A persisted change is the user's: they typed a hostname or a password. Listeners that
        // re-run discovery act on these and ignore the runtime ones below.
        mode: "persisted",
      },
    }),
  );
}

export type C64ApiConfigSnapshot = {
  baseUrl: string;
  password?: string;
  deviceHost: string;
};

export function getC64APIConfigSnapshot(): C64ApiConfigSnapshot {
  const api = getC64API();
  return {
    baseUrl: api.getBaseUrl(),
    password: api.getPassword(),
    deviceHost: api.getDeviceHost(),
  };
}

/**
 * Update the active in-memory API configuration without persisting it.
 * This is used for session-limited modes (e.g. Demo Mode).
 */
export function applyC64APIRuntimeConfig(
  baseUrl: string,
  password?: string,
  deviceHost?: string,
  options?: { reason?: string; mockToken?: string },
) {
  const api = getC64API();
  const resolvedDeviceHost = resolvePreferredDeviceHost(baseUrl, deviceHost, {
    preserveLocalhostBaseUrl: getSmokeConfig()?.target === "mock",
  });
  const resolvedBaseUrl = resolvePlatformApiBaseUrl(resolvedDeviceHost, baseUrl);
  api.setBaseUrl(resolvedBaseUrl);
  api.setPassword(password);
  api.setDeviceHost(resolvedDeviceHost);
  // Only a route to the simulated device carries its token, so it never leaks to a real device (HARD10-005).
  // It is set here, before the change is announced below: listeners refetch at once, and a request built
  // before the token was in place was refused 401 by the simulated device.
  api.setMockToken(options?.mockToken);
  addLog("info", "API routing updated (runtime)", {
    baseUrl: resolvedBaseUrl,
    deviceHost: resolvedDeviceHost,
  });
  logDeviceHostChange(resolvedDeviceHost, {
    baseUrl: resolvedBaseUrl,
    mode: "runtime",
  });
  if (isSmokeModeEnabled()) {
    console.info(
      "C64U_ROUTING_UPDATED",
      JSON.stringify({
        baseUrl: resolvedBaseUrl,
        deviceHost: resolvedDeviceHost,
        mode: "runtime",
      }),
    );
  }

  window.dispatchEvent(
    new CustomEvent("c64u-connection-change", {
      detail: {
        baseUrl: resolvedBaseUrl,
        password: password || "",
        deviceHost: resolvedDeviceHost,
        reason: options?.reason,
        // The app re-routed itself — entering Demo Mode, switching saved device, smoke mode. It is
        // not a settings edit, and treating it as one made Demo Mode re-run discovery against the
        // still-stored real host and connect straight back to it.
        mode: "runtime",
      },
    }),
  );
}

export type StoredC64APIConfig = { baseUrl: string; deviceHost: string; password?: string };

export const resolveStoredC64APITarget = (): Omit<StoredC64APIConfig, "password"> => {
  const deviceHost = resolveDeviceHostFromStorage();
  const baseUrl = resolvePlatformApiBaseUrl(deviceHost, buildBaseUrlFromDeviceHost(deviceHost));
  return { baseUrl, deviceHost };
};

/** Reads the stored target and password without applying them, so a caller can apply them in one synchronous step. */
export async function readC64APIConfigFromStorage(): Promise<StoredC64APIConfig> {
  const savedPassword = await loadStoredPassword();
  return { ...resolveStoredC64APITarget(), password: savedPassword ?? undefined };
}

export async function applyC64APIConfigFromStorage() {
  const config = await readC64APIConfigFromStorage();
  applyC64APIRuntimeConfig(config.baseUrl, config.password, config.deviceHost);
}

export const C64_DEFAULTS = {
  DEFAULT_BASE_URL,
  DEFAULT_DEVICE_HOST,
  DEFAULT_PROXY_URL,
  DEFAULT_HTTP_PORT,
};

export {
  buildBaseUrlFromDeviceHost,
  getDeviceHostFromBaseUrl,
  hasPersistedDeviceHostConfig,
  normalizeDeviceHost,
  resolveDeviceHostFromStorage,
};
