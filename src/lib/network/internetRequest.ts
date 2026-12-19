/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { CapacitorHttp, type HttpOptions, type HttpResponse } from "@capacitor/core";
import { decodeNativeBase64ToArrayBuffer, NULL_BODY_HTTP_STATUSES } from "@/lib/c64api/nativeResponseBody";
import { getPlatform } from "@/lib/native/platform";
import { addErrorLog } from "@/lib/logging";
import { NetworkRouting, type NativeInternetRequest } from "@/lib/native/networkRouting";

const DEFAULT_TIMEOUT_MS = 30_000;

const usesPlatformRequests = () => getPlatform() === "android";

const headersOf = (init: HeadersInit | undefined): Record<string, string> => {
  const headers: Record<string, string> = {};
  new Headers(init).forEach((value, key) => {
    headers[key] = value;
  });
  return headers;
};

const BYPASS_CACHE_MODES: ReadonlySet<RequestCache> = new Set(["no-store", "reload", "no-cache"]);

const headersFor = (init: RequestInit): Record<string, string> => {
  const headers = headersOf(init.headers);
  if (init.cache && BYPASS_CACHE_MODES.has(init.cache)) {
    headers["cache-control"] ??= "no-cache";
    headers["pragma"] ??= "no-cache";
  }
  return headers;
};

const requestIdPrefix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
let nextRequestId = 0;
const newRequestId = () => `internet-${requestIdPrefix}-${++nextRequestId}`;

const cancelNativeRequest = (requestId: string, url: string) => {
  NetworkRouting.cancelInternetRequest({ requestId }).catch((error: unknown) => {
    addErrorLog("Could not cancel an internet request on the platform", {
      url,
      error: error instanceof Error ? error.message : String(error),
    });
  });
};

const raceAbort = <T>(
  promise: Promise<T>,
  signal: AbortSignal | null | undefined,
  onAbortRequested: () => void,
): Promise<T> => {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      onAbortRequested();
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
};

/**
 * Every request that leaves for the internet goes through here. On Android the platform opens it on the phone's
 * default network, also while the app is bound to a Wi-Fi without internet, and decides at that moment whether a
 * binding exists. Other platforms make the call that this replaces.
 */
export const internetRequest = async (options: HttpOptions, signal?: AbortSignal): Promise<HttpResponse> => {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  if (!usesPlatformRequests()) return raceAbort(CapacitorHttp.request(options), signal, () => {});
  if (options.data !== undefined) throw new Error(`Internet request with a body is not supported: ${options.url}`);
  const requestId = newRequestId();
  const request: NativeInternetRequest = {
    requestId,
    url: options.url,
    method: (options.method ?? "GET").toUpperCase(),
    headers: Object.fromEntries(Object.entries(options.headers ?? {}).map(([key, value]) => [key, String(value)])),
    connectTimeoutMs: options.connectTimeout ?? DEFAULT_TIMEOUT_MS,
    readTimeoutMs: options.readTimeout ?? DEFAULT_TIMEOUT_MS,
    responseType: options.responseType === "arraybuffer" ? "arraybuffer" : "text",
  };
  const response = await raceAbort(NetworkRouting.internetRequest(request), signal, () =>
    cancelNativeRequest(requestId, options.url),
  );
  return { status: response.status, headers: response.headers, url: options.url, data: response.data };
};

/** The `fetch` counterpart of {@link internetRequest}, for callers that read a `Response`. */
export const internetFetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
  if (!usesPlatformRequests()) return fetch(url, init);
  if (init.body !== undefined && init.body !== null)
    throw new Error(`Internet request with a body is not supported: ${url}`);
  if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const requestId = newRequestId();
  const response = await raceAbort(
    NetworkRouting.internetRequest({
      requestId,
      url,
      method: (init.method ?? "GET").toUpperCase(),
      headers: headersFor(init),
      connectTimeoutMs: DEFAULT_TIMEOUT_MS,
      readTimeoutMs: DEFAULT_TIMEOUT_MS,
      responseType: "arraybuffer",
    }),
    init.signal,
    () => cancelNativeRequest(requestId, url),
  );
  const body = NULL_BODY_HTTP_STATUSES.has(response.status) ? null : decodeNativeBase64ToArrayBuffer(response.data);
  return new Response(body, { status: response.status, headers: response.headers });
};
