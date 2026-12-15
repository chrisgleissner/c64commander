/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, describe, expect, it } from "vitest";
import { classifyError } from "@/lib/tracing/failureTaxonomy";
import { recordNetworkStatus, resetNetworkStatusWatchForTests } from "@/lib/connection/networkStatusWatch";
import { LocalSourceListingError } from "@/lib/sourceNavigation/localSourceErrors";
import { resolveTransportFailureMessage } from "@/lib/c64api/requestFailureMessage";

describe("failureTaxonomy", () => {
  it("classifies user cancellation", () => {
    const err = new Error("Aborted");
    err.name = "AbortError";
    expect(classifyError(err).failureClass).toBe("user-cancellation");
  });

  it("classifies network timeouts as network-transient", () => {
    expect(classifyError(new Error("Request timed out")).failureClass).toBe("network-transient");
  });

  it("classifies a request the C64 did not answer within its time limit as a timeout and network-transient", () => {
    expect(classifyError(new Error("The C64 did not answer within 3 s"))).toMatchObject({
      category: "timeout",
      failureClass: "network-transient",
    });
  });

  it("classifies a connection the C64 did not accept, reported as Host unreachable, as a network failure", () => {
    expect(classifyError(new Error("Host unreachable"))).toMatchObject({
      category: "network",
      failureClass: "network-unreachable",
    });
  });

  it("classifies unreachable network as network-unreachable", () => {
    expect(classifyError(new Error("getaddrinfo ENOTFOUND c64u")).failureClass).toBe("network-unreachable");
  });

  it("does not read the letters dns inside a host name as an unreachable network", () => {
    expect(classifyError(new Error("Failed to fetch http://c64.ddns.net/v1/info")).failureClass).toBe(
      "network-transient",
    );
  });

  it("classifies a name resolution failure as network-unreachable", () => {
    expect(classifyError(new Error("DNS lookup failed for c64u")).failureClass).toBe("network-unreachable");
  });

  it.each(["net::ERR_NAME_NOT_RESOLVED", "DNS_PROBE_FINISHED_NXDOMAIN", "dns: no such host", "EAI_AGAIN"])(
    "classifies the name resolution failure %s as network-unreachable",
    (message) => {
      expect(classifyError(new Error(message)).failureClass).toBe("network-unreachable");
    },
  );

  it("classifies permission errors", () => {
    expect(classifyError(new Error("Permission denied: content://demo")).failureClass).toBe("permission-denied");
  });

  it("classifies parse errors", () => {
    expect(classifyError(new SyntaxError("Unexpected token")).failureClass).toBe("parse-failure");
  });

  it("classifies plugin failures", () => {
    expect(classifyError(new Error("Capacitor plugin call failed")).failureClass).toBe("plugin-failure");
  });

  it("classifies storage read/write failures", () => {
    expect(classifyError(new Error("No such file or directory")).failureClass).toBe("io-read-failure");
    expect(classifyError(new Error("Failed to write file")).failureClass).toBe("io-write-failure");
  });

  it("classifies resource exhaustion", () => {
    const err = new Error("QuotaExceededError");
    err.name = "QuotaExceededError";
    expect(classifyError(err).failureClass).toBe("resource-exhausted");
  });

  it("classifies metadata absent", () => {
    expect(classifyError(new Error("No songlength entry found")).failureClass).toBe("metadata-absent");
  });

  it("classifyError with null input wraps in Error (lines 42, 93)", () => {
    const result = classifyError(null);
    expect(result.failureClass).toBe("unknown");
  });

  it("classifyError with string input wraps in Error (lines 43, 93)", () => {
    const result = classifyError("aborted");
    // 'aborted' matches /aborted|canceled|cancelled/i → user-cancellation
    expect(result.failureClass).toBe("user-cancellation");
  });

  it("normalizeMessage returns empty string for non-string message property (line 46)", () => {
    const result = classifyError({ message: 42 });
    expect(result.failureClass).toBe("unknown");
  });

  it("classifies numeric error input (normalizeMessage skips object-branch for non-object, BRDA:47)", () => {
    // normalizeMessage(42): !42=false, typeof 42!=='string', typeof 42!=='object' → straight to return ''
    const result = classifyError(42);
    expect(result.failureClass).toBe("unknown");
  });

  it("classifies LocalSourceListingError with saf- code as permission-denied (lines 85, 135)", () => {
    const err = new LocalSourceListingError("Cannot list", "saf-listing-unavailable");
    const result = classifyError(err);
    expect(result.failureClass).toBe("permission-denied");
    expect(result.errorType).toContain("LocalSourceListingError");
  });

  it("classifies LocalSourceListingError with non-saf code as io-read-failure (line 136 FALSE)", () => {
    const err = new LocalSourceListingError("Cannot list", "local-entries-missing");
    const result = classifyError(err);
    expect(result.failureClass).toBe("io-read-failure");
  });

  it("classifies metadata-absent error by message (line 139)", () => {
    // Covers: isMetadataAbsentError branch — message matches /no duration/i
    // Does not match storage (no "not found"/"filesystem"), write, parse, or integration patterns.
    const result = classifyError(new Error("no duration available for this track"));
    expect(result.failureClass).toBe("metadata-absent");
  });

  it("classifies SAF picker cancel as cancelled category (HARD23-006 / HARD23-002 linchpin)", () => {
    // The Android SAF file/folder picker throws "File selection canceled" /
    // "Folder selection canceled" on user back-out. Both the songlengths file
    // picker (PlayFilesPage, HARD23-006) and the local-folder picker
    // (ItemSelectionDialog, HARD23-002) swallow the error only when
    // category === "cancelled". Lock that mapping so a taxonomy change can't
    // silently reintroduce the false-positive red "selection failed" toast.
    expect(classifyError(new Error("File selection canceled")).category).toBe("cancelled");
    expect(classifyError(new Error("Folder selection canceled")).category).toBe("cancelled");
    // A genuine permission failure must still surface (not swallowed).
    expect(classifyError(new Error("Songlengths file access was not granted.")).category).not.toBe("cancelled");
  });

  it("classifies storage read error as io-read-failure (line 138 FALSE branch)", () => {
    // isStorageError("filesystem error reading config") = true (has "filesystem")
    // isWriteError("filesystem error reading config") = false (no write keywords)
    // This hits the else-if(isStorageError) block → io-read-failure
    const result = classifyError(new Error("filesystem error reading config"));
    expect(result.failureClass).toBe("io-read-failure");
  });

  // A Live View stop sent as the phone left its network was traced as an unexpected "Host unreachable"
  // error, and the badge came home reading "degraded, 1 problem". Unreachable is expected only then.
  describe("while the phone has no network", () => {
    afterEach(() => resetNetworkStatusWatchForTests());

    const unreachable = [
      new Error("Host unreachable"),
      new Error(resolveTransportFailureMessage("timeout", { timedOut: true, timeoutMs: 15_000 })),
      new TypeError("Failed to fetch"),
      new Error("Request timed out"),
    ];

    it("marks a request that cannot reach the device as expected", () => {
      recordNetworkStatus({ online: true, supported: true });
      recordNetworkStatus({ online: false, supported: true });

      for (const error of unreachable) expect(classifyError(error).isExpected).toBe(true);
    });

    it("does not excuse the same failures while the network is up", () => {
      recordNetworkStatus({ online: true, supported: true });

      for (const error of unreachable) expect(classifyError(error).isExpected).toBe(false);
    });

    it("does not excuse a failure that has nothing to do with reaching the device", () => {
      recordNetworkStatus({ online: false, supported: true });

      expect(classifyError(new Error("Unexpected token < in JSON")).isExpected).toBe(false);
    });
  });
});
