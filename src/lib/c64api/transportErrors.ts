/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { variant } from "@/generated/variant";
import { appDeviceName } from "@/lib/docs/deviceNames";
import { isDnsFailureMessage } from "@/lib/c64api/dnsFailure";

export type TransportErrorClass = "dns" | "no-route" | "refused" | "reset" | "timeout" | "cors" | "unknown";

export type TransportFailure = {
  class: TransportErrorClass;
  /** Concise message safe to show in OFFLINE banner / Add-Device error rows. */
  userMessage: string;
  /** Original raw message for logging / diagnostics. */
  rawMessage: string;
};

const TRANSPORT_USER_MESSAGES: Record<TransportErrorClass, () => string> = {
  dns: () => "Couldn't find your C64 by that name. Enter the address shown on your C64 instead.",
  "no-route": () => `Couldn't reach your C64. Check that your ${appDeviceName(variant.appId)} is on the same Wi-Fi.`,
  refused: () => "Your C64 is there, but remote control is off.",
  reset: () => "The connection dropped. Trying again.",
  timeout: () => "Your C64 didn't answer. Check that it is switched on and on the same Wi-Fi.",
  cors: () => "Couldn't reach your C64 from this browser.",
  unknown: () => "Something went wrong talking to your C64. Try again.",
};

/** The words a user sees for a transport failure of this class. */
export const transportUserMessage = (transportClass: TransportErrorClass): string =>
  TRANSPORT_USER_MESSAGES[transportClass]();

const getMessage = (error: unknown): string => {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    const m = (error as { message?: unknown }).message;
    if (typeof m === "string") return m;
  }
  return String(error ?? "");
};

/**
 * Map a low-level transport failure (TypeError from fetch, AbortError, etc.)
 * into a stable category plus a short, user-actionable message. This is the
 * single place where raw `Failed to fetch` is translated into something a
 * user can act on (check WiFi, retype IP, retry).
 *
 * Used by:
 * - the OFFLINE banner reason text
 * - the diagnostics ring buffer transport entries
 * - Add-Device dialog error rows
 */
const TRANSPORT_ERROR_CLASSES: ReadonlySet<string> = new Set<TransportErrorClass>([
  "dns",
  "no-route",
  "refused",
  "reset",
  "timeout",
  "cors",
  "unknown",
]);

/**
 * Android reports a refused connection and an absent host on the same subnet with the same text,
 * "Failed to connect to /<ip>:<port>", or "<name>/<ip>:<port>" when the C64 is saved by name. Measured:
 * a refusal arrives in 9-40 ms (139 ms by name, the lookup included); an absent host fails after its
 * ARP lookup gives up, about 2.3 s, or in about 560 ms on the keypad phone while a recent failed lookup
 * is still cached.
 */
export const ANDROID_CONNECT_REFUSED_MAX_MS = 300;

const ANDROID_CONNECT_FAILURE = /failed to connect to [^\s/]*\//i;
const ANDROID_CONNECT_TIMEOUT = /failed to connect to [^\s/]*\/.*\bafter \d+\s?ms/i;

const classifyAndroidConnectFailure = (lower: string, durationMs: number | undefined): TransportErrorClass | null => {
  if (!ANDROID_CONNECT_FAILURE.test(lower)) return null;
  if (ANDROID_CONNECT_TIMEOUT.test(lower)) return "timeout";
  return durationMs !== undefined && durationMs <= ANDROID_CONNECT_REFUSED_MAX_MS ? "refused" : "no-route";
};

export const normalizeTransportError = (
  error: unknown,
  context: { host?: string; durationMs?: number } = {},
): TransportFailure => {
  const raw = getMessage(error);
  const lower = raw.toLowerCase();
  // "unable to resolve host" is what Android's CapacitorHttp reports, and
  // "host unreachable (dns)" is the form c64api leaves behind once it has
  // flattened a network failure. Neither is a Node-shaped message, and missing
  // both made the dns class unreachable on the Android app path.
  if (isDnsFailureMessage(lower)) {
    return {
      class: "dns",
      userMessage: transportUserMessage("dns"),
      rawMessage: raw,
    };
  }
  const androidConnectClass = classifyAndroidConnectFailure(lower, context.durationMs);
  if (
    androidConnectClass === "no-route" ||
    /(network is unreachable|no route to host|enetunreach|ehostunreach)/i.test(lower)
  ) {
    return {
      class: "no-route",
      userMessage: transportUserMessage("no-route"),
      rawMessage: raw,
    };
  }
  if (androidConnectClass === "refused" || /(connection refused|econnrefused)/i.test(lower)) {
    return {
      class: "refused",
      userMessage: transportUserMessage("refused"),
      rawMessage: raw,
    };
  }
  if (/(connection reset|econnreset|epipe|broken pipe)/i.test(lower)) {
    return {
      class: "reset",
      userMessage: transportUserMessage("reset"),
      rawMessage: raw,
    };
  }
  if (
    androidConnectClass === "timeout" ||
    /(request timed out|timeout|aborterror|aborted|deadline exceeded)/i.test(lower)
  ) {
    return {
      class: "timeout",
      userMessage: transportUserMessage("timeout"),
      rawMessage: raw,
    };
  }
  // c64api wraps every native Android failure as "Failed to fetch (<native message>)"; only the bare
  // form comes from a browser.
  if (/(failed to fetch(?! \()|networkerror|cors|access-control)/i.test(lower)) {
    return {
      class: "cors",
      userMessage: transportUserMessage("cors"),
      rawMessage: raw,
    };
  }
  return {
    class: "unknown",
    userMessage: transportUserMessage("unknown"),
    rawMessage: raw,
  };
};

/**
 * HTTP statuses an Ultimate returns when a network password is required and the
 * request was unauthenticated or wrongly authenticated. The firmware returns
 * **403 Forbidden** today; **401 Unauthorized** is handled too for forward
 * compatibility and other auth-gated firmware builds.
 */
export const AUTH_REQUIRED_HTTP_STATUSES: ReadonlySet<number> = new Set([401, 403]);

export const isAuthRequiredHttpStatus = (status: number | null | undefined): boolean =>
  status !== null && status !== undefined && AUTH_REQUIRED_HTTP_STATUSES.has(status);

const parseHttpStatusFromMessage = (message: string): number | null => {
  // Matches both "HTTP 403" / "HTTP 403: Forbidden" (request layer) and
  // "readMemory failed: HTTP 403" (specialized binary paths).
  const match = /\bHTTP\s+(\d{3})\b/i.exec(message);
  if (!match) return null;
  const status = Number(match[1]);
  return Number.isFinite(status) ? status : null;
};

/**
 * Best-effort extraction of the HTTP status from any error a device call may
 * throw, regardless of which throw site produced it: the annotated
 * `c64uHttpStatus` (main REST path), the structured `c64api.status` (malformed
 * JSON), a bare `status` field, or — as a last resort — the `HTTP <code>` token
 * embedded in the message. This is the single detection chokepoint so 401/403
 * is recognised no matter how the error was constructed.
 */
export const getHttpStatusFromError = (error: unknown): number | null => {
  if (typeof error === "string") return parseHttpStatusFromMessage(error);
  if (!error || typeof error !== "object") return null;
  const candidate = error as {
    c64uHttpStatus?: unknown;
    c64api?: { status?: unknown } | null;
    status?: unknown;
    message?: unknown;
  };
  if (typeof candidate.c64uHttpStatus === "number") return candidate.c64uHttpStatus;
  if (candidate.c64api && typeof candidate.c64api === "object" && typeof candidate.c64api.status === "number") {
    return candidate.c64api.status;
  }
  if (typeof candidate.status === "number") return candidate.status;
  if (typeof candidate.message === "string") return parseHttpStatusFromMessage(candidate.message);
  return null;
};

/** The `errors` strings of the JSON body c64api attached to an HTTP failure, or none. */
export const getFirmwareErrorsFromError = (error: unknown): string[] => {
  const candidate = (error as { c64uFirmwareErrors?: unknown } | null)?.c64uFirmwareErrors;
  return Array.isArray(candidate) ? candidate.filter((entry): entry is string => typeof entry === "string") : [];
};

/** The transport class c64api attached to a REST failure it threw, or null when none is attached. */
export const getTransportClassFromError = (error: unknown): TransportErrorClass | null => {
  if (!error || typeof error !== "object") return null;
  const candidate = (error as { c64uTransportClass?: unknown }).c64uTransportClass;
  return typeof candidate === "string" && TRANSPORT_ERROR_CLASSES.has(candidate)
    ? (candidate as TransportErrorClass)
    : null;
};

/**
 * True when an error from any device call means "the device requires a network
 * password" (HTTP 401/403). Used app-wide to raise a single global password
 * popup instead of patching every call site.
 */
export const isAuthRequiredError = (error: unknown): boolean => isAuthRequiredHttpStatus(getHttpStatusFromError(error));
