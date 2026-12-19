/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import fs from "node:fs/promises";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { getConnectionHelpState, resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";
import { transportUserMessage } from "@/lib/c64api/transportErrors";
import {
  reportUserError,
  clearToastForSuccessfulOperation,
  clearToastsOnDeviceSwitch,
  clearConnectivityErrorToastsForHost,
  __clearDedupStateForTests,
  isTransientConnectivityFailure,
} from "@/lib/uiErrors";
import { toast } from "@/hooks/use-toast";
import { addErrorLog, addLog } from "@/lib/logging";
import { getSavedDevicesSnapshot } from "@/lib/savedDevices/store";
import { recordNetworkStatus, resetNetworkStatusWatchForTests } from "@/lib/connection/networkStatusWatch";
import { updateDeviceConnectionState } from "@/lib/deviceInteraction/deviceStateStore";
import { getConnectionHelpSheet, resetConnectionHelpSheetForTests } from "@/lib/connection/connectionHelpSheet";

// Mock dependencies
vi.mock("@/hooks/use-toast", () => ({
  toast: vi.fn(),
}));

vi.mock("@/lib/logging", () => ({
  addErrorLog: vi.fn(),
  addLog: vi.fn(),
}));

vi.mock("@/lib/savedDevices/store", () => ({
  getSavedDevicesSnapshot: vi.fn(() => ({ devices: [], selectedDeviceId: null })),
}));

describe("uiErrors", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __clearDedupStateForTests();
  });

  it("reports basic error to log and toast", () => {
    reportUserError({
      operation: "TEST_OP",
      title: "Something failed",
      description: "Please try again",
    });

    expect(addErrorLog).toHaveBeenCalledWith("TEST_OP: Something failed", {
      operation: "TEST_OP",
      description: "Please try again",
      error: undefined,
    });

    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Something failed",
        description: "Please try again",
        variant: "destructive",
      }),
    );
  });

  it("includes context in error log", () => {
    reportUserError({
      operation: "TEST_OP",
      title: "Error",
      description: "Desc",
      context: { userId: 123, action: "save" },
    });

    expect(addErrorLog).toHaveBeenCalledWith(
      expect.stringContaining("TEST_OP"),
      expect.objectContaining({
        userId: 123,
        action: "save",
      }),
    );
  });

  describe("error object processing", () => {
    it("handles Error instances", () => {
      const error = new Error("System crash");
      error.stack = "Error: System crash\n    at test.ts:1:1";

      reportUserError({
        operation: "TEST_crash",
        title: "Crash",
        description: "Boom",
        error,
      });

      expect(addErrorLog).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          error: {
            name: "Error",
            message: "System crash",
            stack: "Error: System crash\n    at test.ts:1:1",
          },
        }),
      );
    });

    it("handles string errors", () => {
      reportUserError({
        operation: "TEST_string",
        title: "Str",
        description: "Desc",
        error: "Network timeout",
      });

      expect(addErrorLog).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          error: { message: "Network timeout" },
        }),
      );
    });

    it("handles object errors", () => {
      const customErr = { code: 500, detail: "Server error" };
      reportUserError({
        operation: "TEST_obj",
        title: "Obj",
        description: "Desc",
        error: customErr,
      });

      expect(addErrorLog).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          error: { code: 500, detail: "Server error" },
        }),
      );
    });

    it("handles unknown primitives", () => {
      reportUserError({
        operation: "TEST_prim",
        title: "Prim",
        description: "Desc",
        error: 42,
      });

      expect(addErrorLog).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          error: { message: "42" },
        }),
      );
    });
  });

  it("includes a Retry action in the toast when retry callback is provided", () => {
    const retry = vi.fn();
    reportUserError({
      operation: "HOME_SID_VOLUME",
      title: "Update failed",
      description: "Host unreachable",
      retry,
    });

    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        action: expect.objectContaining({ type: expect.anything() }),
      }),
    );
  });

  it("omits action from toast when no retry callback is provided", () => {
    reportUserError({
      operation: "HOME_SID_VOLUME",
      title: "Update failed",
      description: "Network error",
    });

    const toastCall = (toast as ReturnType<typeof vi.fn>).mock.calls[0][0] as Record<string, unknown>;
    expect(toastCall).not.toHaveProperty("action");
  });

  it("skips logging and toast when error has already been handled", () => {
    const handledError = Object.assign(new Error("handled"), { c64uHandled: true });
    reportUserError({
      operation: "TEST_OP",
      title: "Should not show",
      description: "Already handled",
      error: handledError,
    });

    expect(addErrorLog).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("uses error log with recoverableConnectivityIssue flag for connectivity errors", () => {
    reportUserError({
      operation: "HOME_CPU_SPEED",
      title: "Update failed",
      description: "Host unreachable",
      error: new Error("HTTP 503: Service Unavailable"),
    });

    expect(addErrorLog).toHaveBeenCalledWith(
      "HOME_CPU_SPEED: Update failed",
      expect.objectContaining({ recoverableConnectivityIssue: true }),
    );
    expect(addLog).not.toHaveBeenCalledWith("warn", expect.anything(), expect.anything());
  });

  it.each(["Device circuit open", "Device circuit probe already in flight", "Device not ready for requests"])(
    "classifies %s as a transient connectivity failure",
    (message) => {
      expect(isTransientConnectivityFailure(message)).toBe(true);
    },
  );

  it.each([
    "Host unreachable (DNS)",
    "DNS lookup failed",
    "DNS resolution error for c64u",
    "net::ERR_NAME_NOT_RESOLVED",
    "DNS_PROBE_FINISHED_NXDOMAIN",
    "DNS server failure",
    "DNS query failed",
    "getaddrinfo EAI_AGAIN c64u",
    "Temporary failure in name resolution",
  ])("classifies the name resolution failure %s as a transient connectivity failure", (message) => {
    expect(isTransientConnectivityFailure(message)).toBe(true);
  });

  it.each([
    "Name or service not known",
    "java.net.UnknownHostException: c64u",
    'Unable to resolve host "c64u": No address associated with hostname',
    "getaddrinfo ENOTFOUND c64u",
    "dial tcp: lookup c64u: no such host",
  ])(
    "treats the name failure %s as a connectivity failure, as a phone that lost its network gets the same wording",
    (message) => {
      expect(isTransientConnectivityFailure(message)).toBe(true);
    },
  );

  it.each([
    "We couldn’t reach “c64.ddns.net”. Make sure it’s powered on and on the same Wi‑Fi.",
    "We couldn’t reach “home.duckdns.org”. Make sure it’s powered on and on the same Wi‑Fi.",
    "We couldn’t reach “dns.example”. Make sure it’s powered on and on the same Wi‑Fi.",
  ])("does not mistake a host name inside the message for a connectivity failure: %s", (message) => {
    expect(isTransientConnectivityFailure(message)).toBe(false);
  });

  describe("ERROR_POLICY §3 — background operations are S0 (log only, never toast)", () => {
    it("suppresses toast when background is true and logs with suppressedReason", () => {
      reportUserError({
        operation: "HEALTH_PROBE",
        title: "Device offline",
        description: "Connection refused",
        background: true,
      });

      expect(toast).not.toHaveBeenCalled();
      expect(addErrorLog).toHaveBeenCalledWith(
        "HEALTH_PROBE: Device offline",
        expect.objectContaining({ suppressedReason: "background-operation" }),
      );
    });

    it("background health-check paths contain no reportUserError or toast calls (regression guard)", async () => {
      const [hcSource, hceSource] = await Promise.all([
        fs.readFile("src/hooks/useSavedDeviceHealthChecks.ts", "utf8"),
        fs.readFile("src/lib/diagnostics/healthCheckEngine.ts", "utf8"),
      ]);
      expect(hcSource, "useSavedDeviceHealthChecks must not call reportUserError").not.toMatch(/reportUserError/);
      expect(hcSource, "useSavedDeviceHealthChecks must not call toast directly").not.toMatch(/\btoast\s*\(/);
      expect(hceSource, "healthCheckEngine must not call reportUserError").not.toMatch(/reportUserError/);
      expect(hceSource, "healthCheckEngine must not call toast directly").not.toMatch(/\btoast\s*\(/);
    });
  });

  describe("ERROR_POLICY §5 — dedup: same key within 30 s produces one toast (H-04)", () => {
    it("deduplicates repeated errors with same operation and deviceHost within 30 seconds", () => {
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss: vi.fn(), update: vi.fn() });

      reportUserError({
        operation: "LOAD_FILE",
        title: "Error",
        description: "Host unreachable",
        deviceHost: "u64",
      });
      reportUserError({
        operation: "LOAD_FILE",
        title: "Error",
        description: "Host unreachable",
        deviceHost: "u64",
      });

      expect(toast).toHaveBeenCalledTimes(1);
    });

    it("allows retry feedback immediately after the user dismisses the previous toast", () => {
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss: vi.fn(), update: vi.fn() });

      reportUserError({
        operation: "LOAD_FILE",
        title: "Error",
        description: "Host unreachable",
        deviceHost: "u64",
      });
      const firstToast = vi.mocked(toast).mock.calls[0][0] as { onToastDismiss?: () => void };
      firstToast.onToastDismiss?.();
      reportUserError({
        operation: "LOAD_FILE",
        title: "Error",
        description: "Host unreachable",
        deviceHost: "u64",
      });

      expect(toast).toHaveBeenCalledTimes(2);
    });

    it("does not record a dedup entry when the toast layer suppresses the notice", () => {
      const suppressedDismiss = vi.fn();
      vi.mocked(toast).mockReturnValue({ id: "", dismiss: suppressedDismiss, update: vi.fn() });

      reportUserError({
        operation: "LOAD_FILE",
        title: "Notice",
        description: "Background notice",
        severity: "S2",
        deviceHost: "u64",
      });
      reportUserError({
        operation: "LOAD_FILE",
        title: "Notice",
        description: "Background notice",
        severity: "S2",
        deviceHost: "u64",
      });
      clearToastForSuccessfulOperation("LOAD_FILE", "u64");

      expect(toast).toHaveBeenCalledTimes(2);
      expect(suppressedDismiss).not.toHaveBeenCalled();
    });

    it("logs every occurrence even when toast is deduplicated", () => {
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss: vi.fn(), update: vi.fn() });

      reportUserError({ operation: "LOAD_FILE", title: "E", description: "Host unreachable", deviceHost: "u64" });
      reportUserError({ operation: "LOAD_FILE", title: "E", description: "Host unreachable", deviceHost: "u64" });

      expect(addErrorLog).toHaveBeenCalledTimes(2);
    });

    it("creates a new toast after the dedup window expires", () => {
      vi.useFakeTimers();
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss: vi.fn(), update: vi.fn() });

      reportUserError({ operation: "LOAD_FILE", title: "E", description: "Host unreachable", deviceHost: "u64" });
      vi.advanceTimersByTime(31_000);
      reportUserError({ operation: "LOAD_FILE", title: "E", description: "Host unreachable", deviceHost: "u64" });

      expect(toast).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
    });

    it("does not slide the dedup window forever: a persistently recurring error still re-toasts ~30s after it started (HARD9-055)", () => {
      vi.useFakeTimers();
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss: vi.fn(), update: vi.fn() });

      reportUserError({ operation: "LOAD_FILE", title: "E", description: "Host unreachable", deviceHost: "u64" });

      // The same error recurs every 5s, well inside the 30s window each time -
      // under the old sliding-window bug, this reset the window on every call
      // and the error would never re-toast.
      for (let i = 0; i < 5; i += 1) {
        vi.advanceTimersByTime(5_000);
        reportUserError({ operation: "LOAD_FILE", title: "E", description: "Host unreachable", deviceHost: "u64" });
      }
      expect(toast).toHaveBeenCalledTimes(1);

      // Total elapsed since the FIRST occurrence is now 25s + one more 6s tick
      // pushes past the 30s window anchored to that first occurrence.
      vi.advanceTimersByTime(6_000);
      reportUserError({ operation: "LOAD_FILE", title: "E", description: "Host unreachable", deviceHost: "u64" });

      expect(toast).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
    });
  });

  describe("S2 notices", () => {
    it("leaves the time of an S2 notice to the Toaster, so no timer here can cut a longer duration short", () => {
      vi.useFakeTimers();
      const dismiss = vi.fn();
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss, update: vi.fn() });

      reportUserError({ operation: "NOTICE_OP", title: "Notice", description: "Degraded", severity: "S2" });
      vi.advanceTimersByTime(60_000);

      expect(dismiss).not.toHaveBeenCalled();
      vi.useRealTimers();
    });
  });

  describe("ERROR_POLICY §6 — stale-clear: error toast dismissed on success (H-03)", () => {
    it("clearToastForSuccessfulOperation dismisses the matching live error toast", () => {
      const mockDismiss = vi.fn();
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss: mockDismiss, update: vi.fn() });

      reportUserError({ operation: "LOAD_FILE", title: "Error", description: "Network error", deviceHost: "u64" });
      clearToastForSuccessfulOperation("LOAD_FILE", "u64");

      expect(mockDismiss).toHaveBeenCalledTimes(1);
    });

    it("clearToastForSuccessfulOperation does nothing when no matching toast exists", () => {
      expect(() => clearToastForSuccessfulOperation("LOAD_FILE", "u64")).not.toThrow();
    });

    it("clearToastsOnDeviceSwitch dismisses all toasts attributed to the switching-away device", () => {
      const mockDismiss = vi.fn();
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss: mockDismiss, update: vi.fn() });

      reportUserError({ operation: "LOAD_FILE", title: "Error", description: "Network error", deviceHost: "u64" });
      clearToastsOnDeviceSwitch("u64");

      expect(mockDismiss).toHaveBeenCalledTimes(1);
    });

    it("clearToastsOnDeviceSwitch does not dismiss toasts from a different device", () => {
      const mockDismiss = vi.fn();
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss: mockDismiss, update: vi.fn() });

      reportUserError({ operation: "LOAD_FILE", title: "Error", description: "Network error", deviceHost: "u64" });
      clearToastsOnDeviceSwitch("c64u"); // different device

      expect(mockDismiss).not.toHaveBeenCalled();
    });

    it("normalizes host attribution (protocol/port/case) so clears match", () => {
      const mockDismiss = vi.fn();
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss: mockDismiss, update: vi.fn() });

      reportUserError({
        operation: "LOAD_FILE",
        title: "Error",
        description: "Network error",
        deviceHost: "http://U64:80",
      });
      clearToastsOnDeviceSwitch("u64");

      expect(mockDismiss).toHaveBeenCalledTimes(1);
    });

    it("clearConnectivityErrorToastsForHost dismisses only connectivity-class toasts for that host", () => {
      const connectivityDismiss = vi.fn();
      const otherDismiss = vi.fn();
      vi.mocked(toast).mockReturnValueOnce({ id: "1", dismiss: connectivityDismiss, update: vi.fn() });
      vi.mocked(toast).mockReturnValueOnce({ id: "2", dismiss: otherDismiss, update: vi.fn() });

      reportUserError({ operation: "LOAD_FILE", title: "E", description: "Host unreachable", deviceHost: "u64" });
      reportUserError({ operation: "SAVE_CONFIG", title: "E", description: "Invalid value", deviceHost: "u64" });

      clearConnectivityErrorToastsForHost("u64");

      expect(connectivityDismiss).toHaveBeenCalledTimes(1);
      expect(otherDismiss).not.toHaveBeenCalled();
    });

    it("clearConnectivityErrorToastsForHost dismisses circuit and state-gate toasts for that host", () => {
      const circuitDismiss = vi.fn();
      const stateDismiss = vi.fn();
      vi.mocked(toast).mockReturnValueOnce({ id: "1", dismiss: circuitDismiss, update: vi.fn() });
      vi.mocked(toast).mockReturnValueOnce({ id: "2", dismiss: stateDismiss, update: vi.fn() });

      reportUserError({
        operation: "RESET_MACHINE",
        title: "E",
        description: "Reset failed",
        error: new Error("Device circuit open"),
        deviceHost: "u64",
      });
      reportUserError({
        operation: "MOUNT_DISK",
        title: "E",
        description: "Mount failed",
        error: new Error("Device not ready for requests"),
        deviceHost: "u64",
      });

      clearConnectivityErrorToastsForHost("u64");

      expect(circuitDismiss).toHaveBeenCalledTimes(1);
      expect(stateDismiss).toHaveBeenCalledTimes(1);
    });
  });

  describe("ERROR_POLICY §3/§6 — default attribution to the active saved device", () => {
    it("attributes unhosted errors to the active device so device switch clears them", () => {
      vi.mocked(getSavedDevicesSnapshot).mockReturnValue({
        devices: [{ id: "dev-1", host: "U64" }],
        selectedDeviceId: "dev-1",
      } as never);
      const mockDismiss = vi.fn();
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss: mockDismiss, update: vi.fn() });

      reportUserError({ operation: "LOAD_FILE", title: "Error", description: "Network error" });
      clearToastsOnDeviceSwitch("u64");

      expect(mockDismiss).toHaveBeenCalledTimes(1);
    });

    it("leaves attribution empty when no device is selected", () => {
      vi.mocked(getSavedDevicesSnapshot).mockReturnValue({ devices: [], selectedDeviceId: null } as never);
      const mockDismiss = vi.fn();
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss: mockDismiss, update: vi.fn() });

      reportUserError({ operation: "LOAD_FILE", title: "Error", description: "Network error" });
      clearToastsOnDeviceSwitch("u64");

      expect(mockDismiss).not.toHaveBeenCalled();
    });
  });

  describe("ERROR_POLICY §5 — retry-storm escalation in diagnostics", () => {
    it("logs duplicate occurrences with suppressedReason and a growing occurrenceCount", () => {
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss: vi.fn(), update: vi.fn() });

      reportUserError({ operation: "LOAD_FILE", title: "E", description: "Host unreachable", deviceHost: "u64" });
      reportUserError({ operation: "LOAD_FILE", title: "E", description: "Host unreachable", deviceHost: "u64" });
      reportUserError({ operation: "LOAD_FILE", title: "E", description: "Host unreachable", deviceHost: "u64" });

      expect(toast).toHaveBeenCalledTimes(1);
      expect(addErrorLog).toHaveBeenNthCalledWith(
        2,
        expect.any(String),
        expect.objectContaining({ suppressedReason: "duplicate-toast-deduped", occurrenceCount: 2 }),
      );
      expect(addErrorLog).toHaveBeenNthCalledWith(
        3,
        expect.any(String),
        expect.objectContaining({ suppressedReason: "duplicate-toast-deduped", occurrenceCount: 3 }),
      );
    });
  });

  // Leaving home with a tune or a mount in flight produced red toasts and error log entries for a
  // device the badge already showed as offline. Those failures are logged at info, and one neutral
  // notice per offline spell says why an action had no effect, even with errors-only notifications.
  describe("a device the app already shows as out of reach", () => {
    const destructiveToasts = () =>
      vi.mocked(toast).mock.calls.filter(([props]) => (props as { variant?: string }).variant === "destructive");

    const goOffline = () => {
      recordNetworkStatus({ online: true, supported: true });
      recordNetworkStatus({ online: false, supported: true });
    };

    beforeEach(() => resetNetworkStatusWatchForTests());
    afterEach(() => {
      resetNetworkStatusWatchForTests();
      updateDeviceConnectionState("UNKNOWN");
    });

    it("logs a connectivity failure at info and shows no error toast while the network is known to be down", () => {
      goOffline();

      reportUserError({ operation: "PLAYBACK_NEXT", title: "Playback next failed", description: "Host unreachable" });

      expect(addErrorLog).not.toHaveBeenCalled();
      expect(addLog).toHaveBeenCalledWith(
        "info",
        "PLAYBACK_NEXT: Playback next failed",
        expect.objectContaining({ suppressedReason: "device-offline" }),
      );
      expect(destructiveToasts()).toHaveLength(0);
    });

    it("shows the reason of a failure the user caused, even while the device is shown offline", () => {
      updateDeviceConnectionState("OFFLINE_NO_DEMO");

      reportUserError({
        operation: "CONNECTION_SAVE",
        title: "Unable to save connection",
        description: "Host unreachable",
        userInitiated: true,
      });

      expect(destructiveToasts()).toHaveLength(1);
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: transportUserMessage("no-route") }));
      expect(addErrorLog).toHaveBeenCalledWith(
        "CONNECTION_SAVE: Unable to save connection",
        expect.objectContaining({ description: "Host unreachable" }),
      );
    });

    it("words a device failure for the user and keeps the raw text in the log", () => {
      const failure = Object.assign(new Error("readMemory failed: HTTP 404"), { c64uHttpStatus: 404 });
      reportUserError({
        operation: "MEMORY_READ",
        title: "Unable to read",
        description: failure.message,
        error: failure,
      });

      const shown = vi.mocked(toast).mock.calls.at(-1)?.[0]?.description as string;
      expect(shown).not.toMatch(/HTTP|404/);
      expect(addErrorLog).toHaveBeenCalledWith(
        "MEMORY_READ: Unable to read",
        expect.objectContaining({ description: "readMemory failed: HTTP 404" }),
      );
    });

    it("leaves a description that is not a device failure as written", () => {
      reportUserError({ operation: "PLAYLIST_SAVE", title: "Unable to save", description: "The playlist is empty." });
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "The playlist is empty." }));
    });

    it("treats a report titled Offline the same way when the connection is shown offline", () => {
      updateDeviceConnectionState("OFFLINE_NO_DEMO");

      reportUserError({ operation: "DISK_MOUNT", title: "Offline", description: "Connect to mount disks." });

      expect(addErrorLog).not.toHaveBeenCalled();
      expect(destructiveToasts()).toHaveLength(0);
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Offline", description: "Connect to mount disks.", alwaysVisible: true }),
      );
    });

    it("shows one neutral notice per offline spell, and again after the device has come back", () => {
      goOffline();

      reportUserError({
        operation: "PLAYBACK_CONNECT",
        title: "Connection failed",
        description: "Device not connected. Check connection settings.",
      });
      reportUserError({ operation: "PLAYBACK_NEXT", title: "Playback next failed", description: "Host unreachable" });

      expect(toast).toHaveBeenCalledTimes(1);
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ alwaysVisible: true }));
      expect(vi.mocked(toast).mock.calls[0][0]).not.toHaveProperty("variant", "destructive");

      clearConnectivityErrorToastsForHost("192.0.2.146");
      reportUserError({ operation: "PLAYBACK_NEXT", title: "Playback next failed", description: "Host unreachable" });

      expect(toast).toHaveBeenCalledTimes(2);
    });

    it("takes the offline notice away when the device has come back, because Show me how no longer applies", () => {
      const dismiss = vi.fn();
      vi.mocked(toast).mockReturnValue({ id: "1", dismiss, update: vi.fn() });
      goOffline();

      reportUserError({ operation: "PLAYBACK_NEXT", title: "Playback next failed", description: "Host unreachable" });
      expect(dismiss).not.toHaveBeenCalled();

      clearConnectivityErrorToastsForHost("192.0.2.146");

      expect(dismiss).toHaveBeenCalledTimes(1);
    });

    it("gives the offline notice a Show me how action that opens connection help", () => {
      resetConnectionHelpSheetForTests();
      goOffline();

      reportUserError({
        operation: "PLAYBACK_CONNECT",
        title: "Connection failed",
        description: "Device not connected. Check connection settings.",
      });

      const action = vi.mocked(toast).mock.calls[0][0].action as unknown as {
        props: { altText: string; onClick: () => void; children: string };
      };
      expect(action.props.altText).toBe("Show me how");
      expect(action.props.children).toBe("Show me how");
      expect(getConnectionHelpSheet().open).toBe(false);

      action.props.onClick();

      expect(getConnectionHelpSheet()).toEqual({ open: true, situation: null, fallback: "c64-not-answering" });
    });

    it("keeps reporting a failure that is not about reaching the device as an error", () => {
      goOffline();

      reportUserError({ operation: "FILE_READ", title: "Read failed", description: "The file is corrupt" });

      expect(addErrorLog).toHaveBeenCalled();
      expect(destructiveToasts()).toHaveLength(1);
    });

    it("still raises a connectivity failure as an error while the device is connected and the network is up", () => {
      reportUserError({ operation: "PLAYBACK_NEXT", title: "Playback next failed", description: "Host unreachable" });

      expect(addErrorLog).toHaveBeenCalled();
      expect(destructiveToasts()).toHaveLength(1);
    });
  });
});
