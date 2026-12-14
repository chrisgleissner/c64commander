/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import {
  ANDROID_CONNECT_REFUSED_MAX_MS,
  getHttpStatusFromError,
  getTransportClassFromError,
  isAuthRequiredError,
  isAuthRequiredHttpStatus,
  normalizeTransportError,
} from "@/lib/c64api/transportErrors";

describe("normalizeTransportError", () => {
  it("classifies DNS / unknown-host errors", () => {
    const result = normalizeTransportError(new Error("getaddrinfo ENOTFOUND u64"), { host: "u64" });
    expect(result.class).toBe("dns");
    expect(result.userMessage).toBe(
      "Couldn't find your C64 by that name. Enter the address shown on your C64 instead.",
    );
  });

  it.each([
    "Temporary failure in name resolution",
    "A server with the specified hostname could not be found.",
    "nodename nor servname provided, or not known",
    "Name or service not known",
  ])("classifies the resolver wording %s as a DNS failure", (message) => {
    expect(normalizeTransportError(new Error(message), { host: "u64" }).class).toBe("dns");
  });

  it("does not classify a host name that contains the letters dns as a DNS failure", () => {
    expect(normalizeTransportError(new Error("Failed to fetch http://dns-server.local/v1/info")).class).not.toBe("dns");
  });

  it("classifies the DNS failure Android actually reports", () => {
    // Captured from CapacitorHttp on the Pixel 4 against an unresolvable host.
    // Android says "Unable to resolve host", which none of the Node-shaped
    // patterns above match.
    const result = normalizeTransportError(
      new Error('Unable to resolve host "c64u": No address associated with hostname'),
      { host: "c64u" },
    );
    expect(result.class).toBe("dns");
    expect(result.userMessage).toBe(
      "Couldn't find your C64 by that name. Enter the address shown on your C64 instead.",
    );
  });

  it("classifies the DNS marker c64api leaves after it flattens the message", () => {
    // c64api.ts replaces a network failure with "Host unreachable (DNS)" before
    // the classifier sees it, so the classifier has to recognise its own app's
    // normalised form or the dns class is unreachable in production.
    const result = normalizeTransportError(new Error("Host unreachable (DNS)"), { host: "c64u" });
    expect(result.class).toBe("dns");
  });

  it("classifies no-route errors", () => {
    const result = normalizeTransportError(new Error("Network is unreachable"), { host: "c64u" });
    expect(result.class).toBe("no-route");
    expect(result.userMessage).toBe("Couldn't reach your C64. Check that your phone or tablet is on the same Wi-Fi.");
  });

  it("classifies connection-refused errors", () => {
    const result = normalizeTransportError(new Error("connect ECONNREFUSED 1.2.3.4:80"));
    expect(result.class).toBe("refused");
    expect(result.userMessage).toBe("Your C64 is there, but remote control is off.");
  });

  it("classifies connection reset / EPIPE errors", () => {
    expect(normalizeTransportError(new Error("read ECONNRESET")).class).toBe("reset");
    expect(normalizeTransportError(new Error("read ECONNRESET")).userMessage).toBe(
      "The connection dropped. Trying again.",
    );
    expect(normalizeTransportError(new Error("write EPIPE")).class).toBe("reset");
  });

  it("classifies timeout / abort errors", () => {
    expect(normalizeTransportError(new Error("Request timed out")).class).toBe("timeout");
    expect(normalizeTransportError(new Error("Request timed out")).userMessage).toBe(
      "Your C64 didn't answer. Check that it is switched on and on the same Wi-Fi.",
    );
    const abortError = Object.assign(new Error("Aborted"), { name: "AbortError" });
    expect(normalizeTransportError(abortError).class).toBe("timeout");
  });

  it("classifies CORS / Failed to fetch errors", () => {
    const result = normalizeTransportError(new TypeError("Failed to fetch"), { host: "u64" });
    expect(result.class).toBe("cors");
    expect(result.userMessage).toBe("Couldn't reach your C64 from this browser.");
  });

  it("falls back to unknown for unrecognised messages", () => {
    const result = normalizeTransportError(new Error("Quantum entanglement collapsed"));
    expect(result.class).toBe("unknown");
    expect(result.userMessage).toBe("Something went wrong talking to your C64. Try again.");
    expect(result.rawMessage).toBe("Quantum entanglement collapsed");
  });

  it("handles non-Error inputs", () => {
    expect(normalizeTransportError("Failed to fetch").class).toBe("cors");
    expect(normalizeTransportError(null).class).toBe("unknown");
    expect(normalizeTransportError(undefined).class).toBe("unknown");
  });
});

it("keeps every user message free of technical words", () => {
  const technicalWords = /\b(HTTP|REST|FTP|Telnet|IP|host|socket|timeout|timed out|error|404|403|500|WebView)\b/;
  const rawInputs = [
    "getaddrinfo ENOTFOUND u64",
    "connect ENETUNREACH",
    "connect ECONNREFUSED",
    "socket hang up ECONNRESET",
    "Request timed out",
    "Failed to fetch",
    "weird",
  ];

  for (const raw of rawInputs) {
    const { userMessage } = normalizeTransportError(new Error(raw), { host: "c64u" });
    expect(userMessage).not.toMatch(technicalWords);
    expect(userMessage).not.toContain("firmware booting");
    expect(userMessage).not.toContain("c64u");
  }
});

// Captured from CapacitorHttp on a Pixel 4 (Android API 37) on 2026-12-13, as c64api wraps them.
const ANDROID_REFUSED = "Failed to fetch (Failed to connect to /192.168.1.13:81)";
const ANDROID_ABSENT_HOST = "Failed to fetch (Failed to connect to /192.168.1.251:80)";
// The same failure for a C64 saved by name, captured on the same Pixel 4 on 2026-12-14.
const ANDROID_REFUSED_BY_NAME = "Failed to fetch (Failed to connect to c64u/192.168.1.146:81)";
const ANDROID_CONNECT_TIMEOUT_BY_NAME =
  "Failed to fetch (failed to connect to c64u/10.255.255.1 (port 80) from /192.168.1.166 (port 40422) after 3000ms)";
const ANDROID_CONNECT_TIMEOUT =
  "Failed to fetch (failed to connect to /10.255.255.1 (port 80) from /192.168.1.166 (port 40422) after 3000ms)";

describe("normalizeTransportError on Android connect failures", () => {
  it("classifies a connect failure that ended within the refusal window as refused", () => {
    expect(normalizeTransportError(new Error(ANDROID_REFUSED), { durationMs: 39 }).class).toBe("refused");
  });

  it("classifies the same connect failure as no-route when it took as long as an absent host", () => {
    expect(normalizeTransportError(new Error(ANDROID_ABSENT_HOST), { durationMs: 2311 }).class).toBe("no-route");
  });

  it("classifies an absent host as no-route when a recent failed address lookup makes it fail fast", () => {
    expect(normalizeTransportError(new Error(ANDROID_ABSENT_HOST), { durationMs: 562 }).class).toBe("no-route");
  });

  it("still classifies a refusal over a slow Wi-Fi round trip as refused", () => {
    expect(normalizeTransportError(new Error(ANDROID_REFUSED), { durationMs: 250 }).class).toBe("refused");
  });

  it("puts the refusal boundary at ANDROID_CONNECT_REFUSED_MAX_MS inclusive", () => {
    const at = normalizeTransportError(ANDROID_REFUSED, { durationMs: ANDROID_CONNECT_REFUSED_MAX_MS }).class;
    const after = normalizeTransportError(ANDROID_REFUSED, { durationMs: ANDROID_CONNECT_REFUSED_MAX_MS + 1 }).class;
    expect([at, after]).toEqual(["refused", "no-route"]);
  });

  it("does not claim refused for a connect failure whose duration is unknown", () => {
    expect(normalizeTransportError(ANDROID_REFUSED).class).toBe("no-route");
  });

  it("classifies a connect failure to a C64 saved by name the same way as one saved by address", () => {
    expect(normalizeTransportError(ANDROID_REFUSED_BY_NAME, { durationMs: 139 }).class).toBe("refused");
    expect(normalizeTransportError(ANDROID_REFUSED_BY_NAME, { durationMs: 2311 }).class).toBe("no-route");
    expect(normalizeTransportError(ANDROID_CONNECT_TIMEOUT_BY_NAME, { durationMs: 10 }).class).toBe("timeout");
  });

  it("classifies a native connect timeout as timeout whatever its duration", () => {
    expect(normalizeTransportError(ANDROID_CONNECT_TIMEOUT, { durationMs: 3020 }).class).toBe("timeout");
    expect(normalizeTransportError(ANDROID_CONNECT_TIMEOUT, { durationMs: 10 }).class).toBe("timeout");
  });
});

describe("getTransportClassFromError", () => {
  it("reads the class c64api attached to the thrown error", () => {
    const error = Object.assign(new Error("Host unreachable"), { c64uTransportClass: "refused" });
    expect(getTransportClassFromError(error)).toBe("refused");
  });

  it("returns null when no known class is attached", () => {
    expect(getTransportClassFromError(new Error("Host unreachable"))).toBeNull();
    expect(getTransportClassFromError(Object.assign(new Error("x"), { c64uTransportClass: "bogus" }))).toBeNull();
    expect(getTransportClassFromError("refused")).toBeNull();
    expect(getTransportClassFromError(null)).toBeNull();
  });
});

describe("auth-required detection (401/403)", () => {
  it("treats 401 and 403 as auth-required and nothing else", () => {
    expect(isAuthRequiredHttpStatus(401)).toBe(true);
    expect(isAuthRequiredHttpStatus(403)).toBe(true);
    expect(isAuthRequiredHttpStatus(404)).toBe(false);
    expect(isAuthRequiredHttpStatus(500)).toBe(false);
    expect(isAuthRequiredHttpStatus(200)).toBe(false);
    expect(isAuthRequiredHttpStatus(null)).toBe(false);
    expect(isAuthRequiredHttpStatus(undefined)).toBe(false);
  });

  it("extracts the status from the annotated c64uHttpStatus (main REST path)", () => {
    const err = Object.assign(new Error("HTTP 403: Forbidden"), { c64uHttpStatus: 403 });
    expect(getHttpStatusFromError(err)).toBe(403);
    expect(isAuthRequiredError(err)).toBe(true);
  });

  it("extracts the status from the structured c64api.status field", () => {
    const err = Object.assign(new Error("Malformed JSON"), { c64api: { status: 401 } });
    expect(getHttpStatusFromError(err)).toBe(401);
    expect(isAuthRequiredError(err)).toBe(true);
  });

  it("extracts the status from a bare status field", () => {
    expect(getHttpStatusFromError({ status: 403 })).toBe(403);
    expect(isAuthRequiredError({ status: 403 })).toBe(true);
  });

  it("parses the HTTP code from the message for specialized throw sites", () => {
    // readMemory throws "readMemory failed: HTTP 403" with no annotations.
    expect(getHttpStatusFromError(new Error("readMemory failed: HTTP 403"))).toBe(403);
    expect(isAuthRequiredError(new Error("readMemory failed: HTTP 403"))).toBe(true);
    expect(isAuthRequiredError("HTTP 401: Unauthorized")).toBe(true);
  });

  it("parses the embedded HTTP code from a plain object's string message", () => {
    // A non-Error object whose only status signal is a string message: exercises
    // the message-parsing branch for objects that aren't Error instances.
    expect(getHttpStatusFromError({ message: "boom HTTP 401" })).toBe(401);
    expect(isAuthRequiredError({ message: "denied HTTP 403" })).toBe(true);
  });

  it("returns null for an object error carrying no status fields or string message", () => {
    // Reaches the terminal `return null` when none of the extraction branches
    // match: object input, numeric/absent message, non-numeric status.
    expect(getHttpStatusFromError({})).toBeNull();
    expect(getHttpStatusFromError({ message: 500 })).toBeNull();
    expect(getHttpStatusFromError({ c64api: {}, status: "nope" })).toBeNull();
  });

  it("does not flag non-auth HTTP errors or transport failures", () => {
    expect(isAuthRequiredError(new Error("HTTP 404"))).toBe(false);
    expect(isAuthRequiredError(new Error("HTTP 500: Internal Server Error"))).toBe(false);
    expect(isAuthRequiredError(new Error("Failed to fetch"))).toBe(false);
    expect(isAuthRequiredError(new TypeError("Request timed out"))).toBe(false);
    expect(getHttpStatusFromError(null)).toBeNull();
    expect(getHttpStatusFromError(undefined)).toBeNull();
    // A 4030 byte count must not be mistaken for status 403.
    expect(getHttpStatusFromError(new Error("wrote 4030 bytes"))).toBeNull();
  });
});
