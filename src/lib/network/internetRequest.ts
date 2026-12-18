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
import { NetworkRouting, type NativeInternetRequest } from "@/lib/native/networkRouting";

const DEFAULT_TIMEOUT_MS = 30_000;

let appBoundToLocalNetwork = false;

/** Fed by the platform: while the app is bound to a local network, internet requests must name the default one. */
export const setAppBoundToLocalNetwork = (bound: boolean) => {
  appBoundToLocalNetwork = bound;
};

export const isAppBoundToLocalNetwork = () => appBoundToLocalNetwork;

const mustNameTheDefaultNetwork = () => appBoundToLocalNetwork && getPlatform() === "android";

const headersOf = (init: HeadersInit | undefined): Record<string, string> => {
  const headers: Record<string, string> = {};
  new Headers(init).forEach((value, key) => {
    headers[key] = value;
  });
  return headers;
};

const raceAbort = <T>(promise: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> => {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
};

/**
 * Every request that leaves for the internet goes through here, so that it follows the phone's default network
 * even while the rest of the app is bound to a Wi-Fi that has no internet. With no binding it is the call it
 * replaces, unchanged.
 */
export const internetRequest = async (options: HttpOptions): Promise<HttpResponse> => {
  if (!mustNameTheDefaultNetwork()) return CapacitorHttp.request(options);
  if (options.data !== undefined) throw new Error(`Internet request with a body is not supported: ${options.url}`);
  const request: NativeInternetRequest = {
    url: options.url,
    method: (options.method ?? "GET").toUpperCase(),
    headers: Object.fromEntries(Object.entries(options.headers ?? {}).map(([key, value]) => [key, String(value)])),
    connectTimeoutMs: options.connectTimeout ?? DEFAULT_TIMEOUT_MS,
    readTimeoutMs: options.readTimeout ?? DEFAULT_TIMEOUT_MS,
    responseType: options.responseType === "arraybuffer" ? "arraybuffer" : "text",
  };
  const response = await NetworkRouting.internetRequest(request);
  return { status: response.status, headers: response.headers, url: options.url, data: response.data };
};

/** The `fetch` counterpart of {@link internetRequest}, for callers that read a `Response`. */
export const internetFetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
  if (!mustNameTheDefaultNetwork()) return fetch(url, init);
  if (init.body !== undefined && init.body !== null)
    throw new Error(`Internet request with a body is not supported: ${url}`);
  if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const response = await raceAbort(
    NetworkRouting.internetRequest({
      url,
      method: (init.method ?? "GET").toUpperCase(),
      headers: headersOf(init.headers),
      connectTimeoutMs: DEFAULT_TIMEOUT_MS,
      readTimeoutMs: DEFAULT_TIMEOUT_MS,
      responseType: "arraybuffer",
    }),
    init.signal,
  );
  const body = NULL_BODY_HTTP_STATUSES.has(response.status) ? null : decodeNativeBase64ToArrayBuffer(response.data);
  return new Response(body, { status: response.status, headers: response.headers });
};
