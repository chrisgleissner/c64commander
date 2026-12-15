/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Hoisted mocks (accessible in vi.mock factories) ─────────────────────────

const {
  mockGetInfo,
  mockReadMemory,
  mockGetConfigItem,
  mockSetConfigValue,
  mockLoadConfig,
  mockListsCategory,
  mockPingFtp,
  mockCreateTelnetClient,
  mockTelnetConnect,
  mockTelnetRead,
  mockTelnetSend,
  mockTelnetDisconnect,
  mockWithTelnetInteraction,
} = vi.hoisted(() => ({
  mockGetInfo: vi.fn(),
  mockReadMemory: vi.fn(),
  mockGetConfigItem: vi.fn(),
  mockSetConfigValue: vi.fn(),
  mockLoadConfig: vi.fn(),
  mockListsCategory: vi.fn((): boolean | null => null),
  mockPingFtp: vi.fn(() => Promise.resolve({ ok: true })),
  mockCreateTelnetClient: vi.fn(),
  mockTelnetConnect: vi.fn(),
  mockTelnetRead: vi.fn(),
  mockTelnetSend: vi.fn(),
  mockTelnetDisconnect: vi.fn(),
  mockWithTelnetInteraction: vi.fn(),
}));

// ─── Module mocks ─────────────────────────────────────────────────────────────

vi.mock("@/lib/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logging")>()),
  addLog: vi.fn(),
}));

vi.mock("@/lib/diagnostics/configPulseRevert", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/diagnostics/configPulseRevert")>();
  return {
    ...actual,
    watchForReturnedPulseValue: (...args: Parameters<typeof actual.watchForReturnedPulseValue>) =>
      actual.watchForReturnedPulseValue(args[0], args[1], args[2], { durationMs: 40, intervalMs: 10 }),
  };
});

vi.mock("@/lib/diagnostics/latencyTracker", () => ({
  computeLatencyPercentiles: vi.fn(() => ({ p50: 10, p90: 20, p99: 30 })),
  recordLatencySample: vi.fn(),
}));

vi.mock("@/lib/diagnostics/healthHistory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/diagnostics/healthHistory")>();
  return { ...actual, pushHealthHistoryEntry: vi.fn() };
});

vi.mock("@/lib/diagnostics/healthModel", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/diagnostics/healthModel")>();
  return {
    ...mod,
    deriveConnectivityState: vi.fn(() => "Online"),
  };
});

vi.mock("@/lib/c64api", () => ({
  // Vitest 4 only lets a mock be called with `new` when its implementation is a `function` or `class`.
  C64API: vi.fn().mockImplementation(function () {
    return {
      getInfo: mockGetInfo,
      readMemory: mockReadMemory,
      getConfigItem: mockGetConfigItem,
      setConfigValue: mockSetConfigValue,
      loadConfig: mockLoadConfig,
      listsCategory: mockListsCategory,
    };
  }),
  getC64API: vi.fn(() => ({
    getInfo: mockGetInfo,
    readMemory: mockReadMemory,
    getConfigItem: mockGetConfigItem,
    setConfigValue: mockSetConfigValue,
    loadConfig: mockLoadConfig,
    listsCategory: mockListsCategory,
  })),
  getC64APIConfigSnapshot: vi.fn(() => ({ deviceHost: "c64u.local" })),
}));

vi.mock("@/lib/ftp/ftpClient", () => ({
  pingFtp: mockPingFtp,
}));

vi.mock("@/lib/telnet/telnetClient", () => ({
  createTelnetClient: mockCreateTelnetClient.mockImplementation(() => ({
    connect: mockTelnetConnect,
    read: mockTelnetRead,
    send: mockTelnetSend,
    disconnect: mockTelnetDisconnect,
    isConnected: vi.fn(() => true),
  })),
}));

vi.mock("@/lib/sourceNavigation/ftpSourceAdapter", () => ({
  normalizeFtpHost: vi.fn((host: string) => {
    if (!host) return host;
    if (host.startsWith("[")) {
      const end = host.indexOf("]");
      if (end !== -1) return host.slice(0, end + 1);
    }
    return host.split(":")[0] ?? host;
  }),
}));

vi.mock("@/lib/ftp/ftpConfig", () => ({
  getStoredFtpPort: vi.fn(() => 21),
}));

vi.mock("@/lib/telnet/telnetConfig", () => ({
  getStoredTelnetPort: vi.fn(() => 23),
}));

vi.mock("@/lib/connection/connectionManager", () => ({
  getConnectionSnapshot: vi.fn(() => ({ state: "REAL_CONNECTED" })),
  isRealDeviceStickyLockEnabled: vi.fn(() => false),
}));

vi.mock("@/lib/deviceInteraction/deviceInteractionManager", () => ({
  withTelnetInteraction: mockWithTelnetInteraction,
}));

// ─── Imports (after mocks) ────────────────────────────────────────────────────

import { getC64APIConfigSnapshot } from "@/lib/c64api";
import { getConnectionSnapshot } from "@/lib/connection/connectionManager";
import { setConnectedDeviceIdentity } from "@/lib/connection/connectedDeviceIdentity";
import { setRepairConsent } from "@/lib/connection/repairConsent";
import { addLog } from "@/lib/logging";
import {
  cancelHealthCheck,
  isHealthCheckRunning,
  recoverStaleHealthCheckRun,
  runHealthCheck,
  runHealthCheckForTarget,
  HEALTH_CHECK_CONTEXTS,
} from "@/lib/diagnostics/healthCheckEngine";
import { clearHealthHistory } from "@/lib/diagnostics/healthHistory";
import { getHealthCheckStateSnapshot, resetHealthCheckStateSnapshot } from "@/lib/diagnostics/healthCheckState";
import { getTraceEvents, resetTraceSession } from "@/lib/tracing/traceSession";
import { TelnetError } from "@/lib/telnet/telnetTypes";
import { explainSkippedProbe } from "@/lib/diagnostics/skippedProbeExplanation";

// ─── Helpers ──────────────────────────────────────────────────────────────────

const successfulInfo = {
  product: "Ultimate 64 Elite",
  firmware_version: "3.11",
  fpga_version: "1.42",
  core_version: "C64",
  errors: [],
};

// A valid 3-byte JIFFY response: jiffy = 0 | (0x3C << 8) | 0 = 15360 → floor(15360/60) = 256 s
const jiffyBytes = new Uint8Array([0x00, 0x3c, 0x00]);

const ledResp = { "LED Strip Settings": { "Strip Intensity": { selected: 5 } } };
const ledReadbackResp = { "LED Strip Settings": { "Strip Intensity": { selected: 21 } } };
const encodeTelnetText = (value: string) => new TextEncoder().encode(value);

const queueTelnetReads = (...chunks: Array<string | Uint8Array>) => {
  mockTelnetRead.mockReset();
  chunks.forEach((chunk) => {
    mockTelnetRead.mockResolvedValueOnce(typeof chunk === "string" ? encodeTelnetText(chunk) : chunk);
  });
  mockTelnetRead.mockResolvedValue(new Uint8Array(0));
};

const telnetBanner = "Ultimate-II+ V3.11 - C64 Ultimate";

const setupAllProbesSuccess = () => {
  mockGetInfo.mockResolvedValue(successfulInfo);
  mockReadMemory.mockImplementation((addr: string) => {
    if (addr === "00A2") return Promise.resolve(jiffyBytes);
    if (addr === "D012") return Promise.resolve(new Uint8Array([0x42]));
    return Promise.resolve(new Uint8Array(0));
  });
  mockGetConfigItem
    .mockResolvedValueOnce(ledResp) // initial read: value=5
    .mockResolvedValueOnce(ledReadbackResp) // readback: value=21
    // HARD18-021: pre-revert re-read - still 21, no external write to protect
    .mockResolvedValueOnce(ledReadbackResp)
    .mockResolvedValueOnce(ledResp); // verify revert: value=5
  mockSetConfigValue.mockResolvedValue(undefined);
  mockPingFtp.mockResolvedValue({ ok: true });
  mockTelnetConnect.mockResolvedValue(undefined);
  mockTelnetSend.mockResolvedValue(undefined);
  queueTelnetReads(telnetBanner, new Uint8Array(0));
  mockTelnetDisconnect.mockResolvedValue(undefined);
};

beforeEach(() => {
  mockGetInfo.mockReset();
  mockReadMemory.mockReset();
  mockGetConfigItem.mockReset();
  mockSetConfigValue.mockReset();
  mockLoadConfig.mockReset();
  mockPingFtp.mockReset();
  mockCreateTelnetClient.mockReset();
  mockTelnetConnect.mockReset();
  mockTelnetRead.mockReset();
  mockTelnetSend.mockReset();
  mockTelnetDisconnect.mockReset();
  mockWithTelnetInteraction.mockReset();
  mockWithTelnetInteraction.mockImplementation((_meta: unknown, handler: () => Promise<unknown>) => handler());
  mockCreateTelnetClient.mockImplementation(() => ({
    connect: mockTelnetConnect,
    read: mockTelnetRead,
    send: mockTelnetSend,
    disconnect: mockTelnetDisconnect,
    isConnected: vi.fn(() => true),
  }));
  vi.clearAllMocks();
  clearHealthHistory();
  resetHealthCheckStateSnapshot();
  resetTraceSession();
  vi.mocked(getC64APIConfigSnapshot).mockReturnValue({ deviceHost: "c64u.local" });
});

afterEach(() => {
  cancelHealthCheck("Test cleanup");
  resetHealthCheckStateSnapshot();
  resetTraceSession();
  vi.clearAllMocks();
});

// ─── isHealthCheckRunning ─────────────────────────────────────────────────────

describe("isHealthCheckRunning", () => {
  it("returns false when no run is in progress", () => {
    expect(isHealthCheckRunning()).toBe(false);
  });
});

describe("health-check lifecycle helpers", () => {
  it("returns false when attempting to recover a run that is not stale", () => {
    expect(recoverStaleHealthCheckRun()).toBe(false);
  });

  it("returns false when cancelling without an active run", () => {
    expect(cancelHealthCheck()).toBe(false);
  });
});

// ─── runHealthCheck — all-success path ───────────────────────────────────────

describe("runHealthCheck — all-success path", () => {
  it("returns a run result with all probes succeeded", async () => {
    setupAllProbesSuccess();
    const result = await runHealthCheck();
    expect(result).not.toBeNull();
    expect(result!.probes.REST.outcome).toBe("Success");
    expect(result!.probes.JIFFY.outcome).toBe("Success");
    expect(result!.probes.CONFIG.outcome).toBe("Success");
    expect(result!.probes.FTP.outcome).toBe("Success");
    expect(result!.probes.TELNET.outcome).toBe("Success");
  });

  it("skips CONFIG instead of failing it on a cartridge that has none of the round-trip categories", async () => {
    setupAllProbesSuccess();
    mockGetConfigItem.mockReset();
    mockGetConfigItem.mockRejectedValue(new Error("HTTP 404"));

    const result = await runHealthCheck();

    expect(result!.probes.CONFIG.outcome).toBe("Skipped");
    expect(mockGetConfigItem).toHaveBeenCalledTimes(4);
    // A target this device lacks is not logged as an error on every health check.
    expect(mockGetConfigItem).toHaveBeenCalledWith(
      "LED Strip Settings",
      "Strip Intensity",
      expect.objectContaining({ __c64uExpectedMissing: true }),
    );
    expect(mockSetConfigValue).not.toHaveBeenCalled();
  });

  it("fails CONFIG when a category the device lists answers 404", async () => {
    setupAllProbesSuccess();
    mockGetConfigItem.mockReset();
    mockGetConfigItem.mockRejectedValue(new Error("HTTP 404"));
    mockListsCategory.mockReturnValue(true);
    try {
      const result = await runHealthCheck();
      expect(result!.probes.CONFIG.outcome).toBe("Fail");
    } finally {
      mockListsCategory.mockReturnValue(null);
    }
  });

  describe("an FTP service the user declined to repair", () => {
    afterEach(() => {
      setConnectedDeviceIdentity(null);
      localStorage.removeItem("c64u_repair_consent");
    });

    it("leaves the overall health Healthy for the device that declined", async () => {
      setupAllProbesSuccess();
      mockPingFtp.mockRejectedValue(new Error("FTP connection refused"));
      setConnectedDeviceIdentity({ unique_id: "U-DECLINED" });
      setRepairConsent("U-DECLINED", "declined");

      const result = await runHealthCheck();

      expect(result!.probes.FTP.outcome).toBe("Fail");
      expect(result!.overallHealth).toBe("Healthy");
    });

    it("still reports Degraded for a device that did not decline", async () => {
      setupAllProbesSuccess();
      mockPingFtp.mockRejectedValue(new Error("FTP connection refused"));
      setConnectedDeviceIdentity({ unique_id: "U-OTHER" });
      setRepairConsent("U-DECLINED", "declined");

      const result = await runHealthCheck();

      expect(result!.overallHealth).toBe("Degraded");
    });
  });

  it("returns overallHealth Healthy when all probes pass", async () => {
    setupAllProbesSuccess();
    const result = await runHealthCheck();
    expect(result!.overallHealth).toBe("Healthy");
  });

  it("extracts deviceInfo from REST probe", async () => {
    setupAllProbesSuccess();
    const result = await runHealthCheck();
    expect(result!.deviceInfo?.product).toBe("Ultimate 64 Elite");
    expect(result!.deviceInfo?.firmware).toBe("3.11");
  });

  it("forces the manual diagnostic REST probe past the governors so it always hits the wire", async () => {
    setupAllProbesSuccess();

    await runHealthCheck();

    // An explicit user health check must ALWAYS reach the device, never be
    // suppressed by a stale circuit/backoff/cooldown/ERROR state. __c64uForceProbe
    // implies every bypass and overrides the state gate (see c64api / manager).
    expect(mockGetInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        __c64uIntent: "user",
        __c64uAllowDuringError: true,
        __c64uForceProbe: true,
      }),
    );
  });

  it("makes the REST reachability probe bypass the circuit and never feed it (self-healing observer)", async () => {
    setupAllProbesSuccess();

    await runHealthCheck();

    // The reachability read must always hit the wire (so a healthy device is
    // observed and its success closes the circuit) and must never contribute to
    // the breaker (so a couple of blips can't escalate the device to offline).
    expect(mockGetInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        __c64uRecoveryProbe: true,
        __c64uSuppressCircuitContribution: true,
      }),
    );
  });

  it("does NOT force background-maintenance REST probes past the governors (they stay polite)", async () => {
    setupAllProbesSuccess();

    await runHealthCheckForTarget(
      { deviceHost: "backup-u64:8080", ftpPort: 2021, telnetPort: 2323, password: "secret" },
      { context: HEALTH_CHECK_CONTEXTS.backgroundMaintenance },
    );

    expect(mockGetInfo).toHaveBeenCalledWith(
      expect.objectContaining({ __c64uIntent: "background", __c64uForceProbe: false }),
    );
  });

  it("derives uptime from JIFFY bytes", async () => {
    setupAllProbesSuccess();
    const result = await runHealthCheck();
    // jiffy = 0x00 | (0x3C << 8) | (0x00 << 16) = 15360 → floor(15360/60) = 256
    expect(result!.deviceInfo?.uptimeSeconds).toBe(256);
  });

  it("returns runId, startTimestamp, endTimestamp fields", async () => {
    setupAllProbesSuccess();
    const result = await runHealthCheck();
    expect(result!.runId).toMatch(/^hcr-/);
    expect(result!.startTimestamp).toBeTruthy();
    expect(result!.endTimestamp).toBeTruthy();
  });

  it("returns latency data from computeLatencyPercentiles", async () => {
    setupAllProbesSuccess();
    const result = await runHealthCheck();
    expect(result!.latency).toEqual({ p50: 10, p90: 20, p99: 30 });
  });

  it("restarts an in-flight run and records cancellation for the superseded run", async () => {
    let rejectFirstGetInfo: ((reason?: unknown) => void) | null = null;
    const firstGetInfo = new Promise<typeof successfulInfo>((_resolve, reject) => {
      rejectFirstGetInfo = reject;
    });
    mockGetInfo.mockImplementationOnce(({ signal }: { signal?: AbortSignal }) => {
      signal?.addEventListener("abort", () => rejectFirstGetInfo?.(new DOMException("Aborted", "AbortError")), {
        once: true,
      });
      return firstGetInfo;
    });
    setupAllProbesSuccess();

    const firstRun = runHealthCheck();
    expect(isHealthCheckRunning()).toBe(true);

    const secondRun = await runHealthCheck();
    const firstResult = await firstRun;
    const snapshot = getHealthCheckStateSnapshot();

    expect(firstResult).toBeNull();
    expect(secondRun).not.toBeNull();
    expect(snapshot.currentRunId).toBe(secondRun?.runId ?? null);
    expect(snapshot.runState).not.toBe("CANCELLED");
    expect(
      snapshot.transitions.some(
        (entry) => entry.to === "CANCELLED" && entry.reason === "Superseded by a new health check run",
      ),
    ).toBe(true);
  });

  it("marks a stale run as timed out and clears the running flag", async () => {
    const dateNowSpy = vi.spyOn(Date, "now");
    const startNow = 1_000_000;
    dateNowSpy.mockReturnValue(startNow);

    let rejectPendingGetInfo: ((reason?: unknown) => void) | null = null;
    const pendingGetInfo = new Promise<typeof successfulInfo>((_resolve, reject) => {
      rejectPendingGetInfo = reject;
    });
    mockGetInfo.mockImplementation(({ signal }: { signal?: AbortSignal }) => {
      signal?.addEventListener("abort", () => rejectPendingGetInfo?.(new DOMException("Aborted", "AbortError")), {
        once: true,
      });
      return pendingGetInfo;
    });

    void pendingGetInfo;
    const runPromise = runHealthCheck();
    expect(getHealthCheckStateSnapshot().runState).toBe("RUNNING");

    const staleAfter = getHealthCheckStateSnapshot().staleAfterMs;
    expect(staleAfter).not.toBeNull();
    dateNowSpy.mockReturnValue((staleAfter ?? startNow) + 1);

    expect(recoverStaleHealthCheckRun()).toBe(true);
    expect(getHealthCheckStateSnapshot().runState).toBe("TIMEOUT");
    expect(getHealthCheckStateSnapshot().running).toBe(false);

    await expect(runPromise).resolves.toBeNull();
    dateNowSpy.mockRestore();
  });

  it("cancels an active run and marks the lifecycle as CANCELLED", async () => {
    let rejectPendingGetInfo: ((reason?: unknown) => void) | null = null;
    const pendingGetInfo = new Promise<typeof successfulInfo>((_resolve, reject) => {
      rejectPendingGetInfo = reject;
    });
    mockGetInfo.mockImplementation(({ signal }: { signal?: AbortSignal }) => {
      signal?.addEventListener("abort", () => rejectPendingGetInfo?.(new DOMException("Aborted", "AbortError")), {
        once: true,
      });
      return pendingGetInfo;
    });

    const runPromise = runHealthCheck();
    expect(isHealthCheckRunning()).toBe(true);

    expect(cancelHealthCheck("Stopped by user")).toBe(true);
    expect(getHealthCheckStateSnapshot().runState).toBe("CANCELLED");
    expect(getHealthCheckStateSnapshot().running).toBe(false);

    await expect(runPromise).resolves.toBeNull();
  });
});

describe("runHealthCheckForTarget", () => {
  // HARD18-008: the switcher shows reachability/latency for every saved
  // device's row, not a config write round-trip. It must use the read-only
  // probe set so opening/closing the picker never pulses LED/volume on
  // devices the user did not select.
  //
  // It must ALSO skip the Telnet probe: every telnet connect opens a full
  // firmware UI session on the device, and the c64u/u64 telnet listener caps
  // concurrent sessions at 4 with no idle timeout to reap a client that drops
  // off the network. Probing telnet per-device every ~10s while the picker is
  // open is the app's largest source of automatic telnet-session churn and
  // half-open-leak exposure. REST/FTP still give the switcher its reachability
  // signal; telnet is only verified on an explicit manual diagnostics run.
  it("keeps the switch-device dialog read-only and skips the Telnet probe while still using target ports and password", async () => {
    setupAllProbesSuccess();

    const result = await runHealthCheckForTarget(
      {
        deviceHost: "backup-u64:8080",
        ftpPort: 2021,
        telnetPort: 2323,
        password: "secret",
      },
      { context: HEALTH_CHECK_CONTEXTS.switchDeviceDialog },
    );

    expect(result.connectivity).toBe("Online");
    expect(result.probes.CONFIG.outcome).toBe("Skipped");
    expect(mockSetConfigValue).not.toHaveBeenCalled();
    expect(mockPingFtp).toHaveBeenCalledWith(
      expect.objectContaining({ host: "backup-u64", port: 2021, password: "secret" }),
    );
    // Telnet is NOT probed in the switcher — no firmware session is opened.
    expect(result.probes.TELNET.outcome).toBe("Skipped");
    expect(result.probes.TELNET.reason).toContain("does not probe Telnet");
    expect(mockTelnetConnect).not.toHaveBeenCalled();
  });

  it("still probes Telnet on an explicit manual diagnostics target run", async () => {
    setupAllProbesSuccess();

    const result = await runHealthCheckForTarget(
      {
        deviceHost: "backup-u64:8080",
        ftpPort: 2021,
        telnetPort: 2323,
        password: "secret",
      },
      { context: HEALTH_CHECK_CONTEXTS.manualDiagnostics },
    );

    expect(result.probes.TELNET.outcome).toBe("Success");
    expect(mockTelnetConnect).toHaveBeenCalledWith("backup-u64", 2323);
  });

  it("keeps background-maintenance checks read-only by skipping the config pulse", async () => {
    setupAllProbesSuccess();

    const result = await runHealthCheckForTarget(
      {
        deviceHost: "backup-u64:8080",
        ftpPort: 2021,
        telnetPort: 2323,
        password: "secret",
      },
      { context: HEALTH_CHECK_CONTEXTS.backgroundMaintenance },
    );

    expect(result.probes.CONFIG.outcome).toBe("Skipped");
    expect(result.probes.CONFIG.reason).toContain("background-maintenance");
    expect(mockSetConfigValue).not.toHaveBeenCalled();
  });

  it("keeps passive mode backward compatible with the read-only background context", async () => {
    setupAllProbesSuccess();

    const result = await runHealthCheckForTarget(
      {
        deviceHost: "backup-u64:8080",
        ftpPort: 2021,
        telnetPort: 2323,
        password: "secret",
      },
      { mode: "passive" },
    );

    expect(result.probes.CONFIG.outcome).toBe("Skipped");
    expect(mockSetConfigValue).not.toHaveBeenCalled();
  });

  it.each([
    ["switch-device dialog", HEALTH_CHECK_CONTEXTS.switchDeviceDialog, false],
    ["background maintenance", HEALTH_CHECK_CONTEXTS.backgroundMaintenance, false],
    ["unreachable device", HEALTH_CHECK_CONTEXTS.switchDeviceDialog, true],
  ])("records skip reasons that have a plain-language explanation (%s)", async (_, context, unreachable) => {
    setupAllProbesSuccess();
    if (unreachable) mockGetInfo.mockRejectedValue(new Error("Connection refused"));

    const result = await runHealthCheckForTarget(
      { deviceHost: "c64u", ftpPort: 21, telnetPort: 23, password: null },
      { context },
    );

    const skipped = Object.values(result.probes).filter((probe) => probe.outcome === "Skipped");
    expect(skipped.length).toBeGreaterThan(0);
    skipped.forEach((probe) => {
      const explanation = explainSkippedProbe(probe.reason);
      expect(explanation, probe.reason ?? "").not.toBe(probe.reason);
      expect(explanation, probe.reason ?? "").toMatch(/^Not (checked|finished)/);
    });
  });

  describe("probe timeouts measure the device, not the app's queue", () => {
    type ReadMemoryOptions = { __c64uOnDispatch?: () => void };
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const target = { deviceHost: "c64u", ftpPort: 21, telnetPort: 23, password: null };

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("passes RASTER and JIFFY that wait 2.5 s in the queue and then answer in 20 ms", async () => {
      setupAllProbesSuccess();
      mockReadMemory.mockImplementation(async (addr: string, _length: number, options: ReadMemoryOptions) => {
        await sleep(2500);
        options.__c64uOnDispatch?.();
        await sleep(20);
        return addr === "00A2" ? jiffyBytes : new Uint8Array([0x42]);
      });

      const run = runHealthCheckForTarget(target, { context: HEALTH_CHECK_CONTEXTS.switchDeviceDialog });
      await vi.advanceTimersByTimeAsync(6000);
      const result = await run;

      expect(result.probes.RASTER).toMatchObject({ outcome: "Success", reason: null });
      expect(result.probes.JIFFY).toMatchObject({ outcome: "Success", reason: null });
    });

    it("passes RASTER in a manual health check that waits 2.5 s in the queue", async () => {
      setupAllProbesSuccess();
      mockReadMemory.mockImplementation(async (addr: string, _length: number, options: ReadMemoryOptions) => {
        await sleep(2500);
        options.__c64uOnDispatch?.();
        return addr === "00A2" ? jiffyBytes : new Uint8Array([0x42]);
      });

      const run = runHealthCheck();
      await vi.advanceTimersByTimeAsync(8000);
      const result = await run;

      expect(result!.probes.RASTER.outcome).toBe("Success");
      expect(result!.probes.JIFFY.outcome).toBe("Success");
    });

    it("still fails RASTER when the device does not answer within 1500 ms of the request being sent", async () => {
      setupAllProbesSuccess();
      mockReadMemory.mockImplementation(async (addr: string, _length: number, options: ReadMemoryOptions) => {
        if (addr === "00A2") return jiffyBytes;
        await sleep(1000);
        options.__c64uOnDispatch?.();
        return new Promise<Uint8Array>(() => {});
      });

      const run = runHealthCheckForTarget(target, { context: HEALTH_CHECK_CONTEXTS.switchDeviceDialog });
      await vi.advanceTimersByTimeAsync(2499);
      expect(mockReadMemory).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(4000);
      const result = await run;

      expect(result.probes.RASTER).toMatchObject({ outcome: "Fail", reason: "RASTER timed out after 1500ms" });
      expect(result.probes.JIFFY.outcome).toBe("Success");
    });
  });

  it("reports the explicit target as offline when the device is unreachable even if the current runtime is in demo mode", async () => {
    vi.mocked(getConnectionSnapshot).mockReturnValue({ state: "DEMO_ACTIVE" });
    vi.mocked(getC64APIConfigSnapshot).mockReturnValue({
      deviceHost: "demo.invalid",
      password: "demo-secret",
    });
    mockGetInfo.mockRejectedValue(new Error("Connection refused"));

    const result = await runHealthCheckForTarget(
      {
        deviceHost: "offline-u64.local:8080",
        ftpPort: 2021,
        telnetPort: 2323,
        password: "target-secret",
      },
      { context: HEALTH_CHECK_CONTEXTS.switchDeviceDialog },
    );

    expect(result.connectivity).toBe("Offline");
    expect(result.overallHealth).toBe("Unavailable");
    expect(result.probes.REST.outcome).toBe("Fail");
    expect(result.probes.REST.reason).toContain("Connection refused");
    expect(result.probes.FTP.outcome).toBe("Skipped");
    expect(result.probes.TELNET.outcome).toBe("Skipped");
    expect(result.probes.CONFIG.outcome).toBe("Skipped");
  });
});

// ─── runHealthCheck — REST probe failure ─────────────────────────────────────

describe("runHealthCheck — REST probe failure", () => {
  it("replaces a prior successful result when a later run targets a changed host that is unreachable", async () => {
    setupAllProbesSuccess();

    vi.mocked(getC64APIConfigSnapshot).mockReturnValue({ deviceHost: "c64u.local" });
    const firstResult = await runHealthCheck();

    mockGetInfo.mockReset();
    mockGetInfo.mockRejectedValue(new Error("Host unreachable"));
    mockPingFtp.mockReset();
    mockTelnetConnect.mockReset();
    mockTelnetRead.mockReset();
    mockTelnetSend.mockReset();
    mockTelnetDisconnect.mockReset();
    vi.mocked(getC64APIConfigSnapshot).mockReturnValue({ deviceHost: "backup-u64.local" });

    const secondResult = await runHealthCheck();
    const snapshot = getHealthCheckStateSnapshot();

    expect(firstResult).not.toBeNull();
    expect(firstResult!.probes.REST.outcome).toBe("Success");
    expect(secondResult).not.toBeNull();
    expect(secondResult!.runId).not.toBe(firstResult!.runId);
    expect(secondResult!.probes.REST.outcome).toBe("Fail");
    expect(secondResult!.probes.REST.reason).toContain("Host unreachable");
    expect(secondResult!.overallHealth).toBe("Unhealthy");
    expect(snapshot.latestResult?.runId).toBe(secondResult!.runId);
    expect(snapshot.latestResult?.probes.REST.outcome).toBe("Fail");
  });

  // With three saved devices, the switcher's startup checks reached the active device before the app had
  // connected; the held-back request was logged as a warning.
  it("does not warn about a REST probe held back because the app has not connected yet", async () => {
    mockGetInfo.mockRejectedValue(new Error("Device not ready for requests"));
    mockPingFtp.mockResolvedValue({ ok: true });

    await runHealthCheck();

    expect(addLog).toHaveBeenCalledWith("info", "Health check REST probe failed", {
      error: "Device not ready for requests",
    });
    expect(addLog).not.toHaveBeenCalledWith("warn", "Health check REST probe failed", expect.anything());
  });

  // Tapping a device in the switcher sends the app back to discovering while the other devices' checks are running.
  it("does not warn about the probes after REST held back because the app is reconnecting", async () => {
    setupAllProbesSuccess();
    const notReady = new Error("Device not ready for requests");
    mockReadMemory.mockRejectedValue(notReady);
    mockGetConfigItem.mockReset();
    mockGetConfigItem.mockRejectedValue(notReady);
    mockPingFtp.mockReset();
    mockPingFtp.mockRejectedValue(new Error("Device not ready for FTP"));
    mockTelnetConnect.mockRejectedValue(new Error("Device not ready for Telnet"));

    const result = await runHealthCheck();

    for (const probe of ["JIFFY", "CONFIG", "FTP", "TELNET"] as const) {
      expect(addLog).toHaveBeenCalledWith("info", `Health check ${probe} probe failed`, expect.anything());
      expect(result!.probes[probe].outcome).toBe("Skipped");
    }
    expect(addLog).not.toHaveBeenCalledWith("warn", expect.stringMatching(/probe failed/), expect.anything());
  });

  // Switching devices drops the requests still queued for the old one; the switcher's checks logged each as a warning.
  it("does not report a REST probe cancelled by a device switch as a failure", async () => {
    const cancelled = Object.assign(new Error("rest queued task cancelled: saved-device-switch"), {
      name: "InteractionCancelledError",
      isCancellation: true,
    });
    mockGetInfo.mockRejectedValue(cancelled);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();

    expect(addLog).not.toHaveBeenCalledWith("warn", "Health check REST probe failed", expect.anything());
    expect(result!.probes.REST.outcome).toBe("Skipped");
  });

  it("does not report an FTP probe cancelled by a device switch as a failure", async () => {
    setupAllProbesSuccess();
    mockPingFtp.mockReset();
    mockPingFtp.mockRejectedValue(
      Object.assign(new Error("ftp queued task cancelled: saved-device-switch"), {
        name: "InteractionCancelledError",
        isCancellation: true,
      }),
    );

    const result = await runHealthCheck();

    expect(addLog).not.toHaveBeenCalledWith("warn", "Health check FTP probe failed", expect.anything());
    expect(result!.probes.FTP.outcome).not.toBe("Fail");
  });

  it("skips JIFFY, RASTER, CONFIG when REST fails", async () => {
    mockGetInfo.mockRejectedValue(new Error("Network error"));
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.REST.outcome).toBe("Fail");
    expect(result!.probes.JIFFY.outcome).toBe("Skipped");
    expect(result!.probes.RASTER.outcome).toBe("Skipped");
    expect(result!.probes.CONFIG.outcome).toBe("Skipped");
  });

  it("skips FTP when REST fails (FTP now depends on REST)", async () => {
    mockGetInfo.mockRejectedValue(new Error("Network error"));
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.FTP.outcome).toBe("Skipped");
  });

  it("skips TELNET when REST fails", async () => {
    mockGetInfo.mockRejectedValue(new Error("Connection refused"));

    const result = await runHealthCheck();
    expect(result!.probes.TELNET.outcome).toBe("Skipped");
  });

  it("sets REST Fail reason from error message", async () => {
    mockGetInfo.mockRejectedValue(new Error("Connection refused"));
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.REST.reason).toContain("Connection refused");
  });

  it("sets Unhealthy overallHealth when REST fails", async () => {
    mockGetInfo.mockRejectedValue(new Error("timeout"));
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.overallHealth).toBe("Unhealthy");
  });
});

// ─── runHealthCheck — JIFFY probe ────────────────────────────────────────────

describe("runHealthCheck — JIFFY probe", () => {
  it("fails JIFFY when fewer than 3 bytes returned", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(new Uint8Array([0x01]));
      if (addr === "D012") return Promise.resolve(new Uint8Array([0x42]));
      return Promise.resolve(new Uint8Array(0));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(ledReadbackResp)
      .mockResolvedValueOnce(ledResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.JIFFY.outcome).toBe("Fail");
    expect(result!.probes.JIFFY.reason).toContain("Expected 3 bytes");
  });

  it("fails JIFFY when readMemory throws", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.reject(new Error("Read failed"));
      return Promise.resolve(new Uint8Array([0x42]));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(ledReadbackResp)
      .mockResolvedValueOnce(ledResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.JIFFY.outcome).toBe("Fail");
  });

  it("retries a transient JIFFY readMemory failure before marking the probe failed", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    let jiffyAttempts = 0;
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") {
        jiffyAttempts += 1;
        if (jiffyAttempts === 1) {
          return Promise.reject(new Error("Host unreachable"));
        }
        return Promise.resolve(jiffyBytes);
      }
      if (addr === "D012") return Promise.resolve(new Uint8Array([0x42]));
      return Promise.resolve(new Uint8Array(0));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(ledReadbackResp)
      .mockResolvedValueOnce(ledResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();

    expect(result!.probes.JIFFY.outcome).toBe("Success");
    expect(jiffyAttempts).toBe(2);
  });
});

// ─── runHealthCheck — RASTER probe (optional) ────────────────────────────────

describe("runHealthCheck — RASTER probe", () => {
  it("skips RASTER when readMemory returns empty bytes", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      if (addr === "D012") return Promise.resolve(new Uint8Array(0));
      return Promise.resolve(new Uint8Array(0));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(ledReadbackResp)
      .mockResolvedValueOnce(ledResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.RASTER.outcome).toBe("Skipped");
  });

  it("skips RASTER when readMemory throws (unsupported)", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.reject(new Error("Unsupported register"));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(ledReadbackResp)
      .mockResolvedValueOnce(ledResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.RASTER.outcome).toBe("Skipped");
  });

  it("retries a transient RASTER readMemory failure before skipping the probe", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    let rasterAttempts = 0;
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      if (addr === "D012") {
        rasterAttempts += 1;
        if (rasterAttempts === 1) {
          return Promise.reject(new Error("Host unreachable"));
        }
        return Promise.resolve(new Uint8Array([0x42]));
      }
      return Promise.resolve(new Uint8Array(0));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(ledReadbackResp)
      .mockResolvedValueOnce(ledResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();

    expect(result!.probes.RASTER.outcome).toBe("Success");
    expect(rasterAttempts).toBe(2);
  });
});

// ─── runHealthCheck — CONFIG probe ───────────────────────────────────────────

describe("runHealthCheck — CONFIG probe", () => {
  it("fails CONFIG when readback value does not match written value", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    // Initial read=5, writeTemp=21, but readback returns 5 → mismatch
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp) // initial: 5
      .mockResolvedValueOnce(ledResp) // readback: still 5, expected 21
      .mockResolvedValue(ledResp); // pre-revert, overlap watch and verify: still 5, so nothing is reverted
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.CONFIG.outcome).toBe("Fail");
    expect(result!.probes.CONFIG.reason).toContain("Readback mismatch");
  });

  it("fails CONFIG when post-revert verify mismatches", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    // Initial=5, readback=21 ok, pre-revert re-read=21 (no external write), verify=21 ≠ 5 → fail
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp) // initial: 5
      .mockResolvedValueOnce(ledReadbackResp) // readback: 21 ok
      .mockResolvedValueOnce(ledReadbackResp) // HARD18-021: pre-revert re-read, still 21
      .mockResolvedValueOnce(ledReadbackResp); // verify: 21 ≠ 5
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.CONFIG.outcome).toBe("Fail");
    expect(result!.probes.CONFIG.reason).toContain("Post-revert mismatch");
  });

  // HARD18-003 (M1): the revert must reach the wire on a detached, live
  // signal even when the run itself aborts mid-probe (global deadline,
  // superseding run, or the user leaving diagnostics) - reusing the run's
  // own signal pre-aborted the revert request entirely, leaving the user's
  // LED/volume setting durably changed with no failure recorded.
  it("HARD18-003: still dispatches the revert on a live signal when the run aborts mid-probe", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp) // initial read: 5 (readback is never reached)
      .mockResolvedValueOnce(ledReadbackResp); // pre-revert read: still the pulse value 21

    let cancelled = false;
    mockSetConfigValue.mockImplementationOnce(() =>
      // Pulse write succeeds, then the run's own signal aborts before control
      // returns to the caller - simulating a global-deadline/cancellation
      // landing right after the write, before the readback/CONFIG_PULSE_DELAY
      // wait. waitMs rejects immediately on an already-aborted signal, so the
      // revert dispatches from the `finally` block on a run that is already
      // aborted end-to-end.
      Promise.resolve().then(() => {
        cancelled = cancelHealthCheck("Test abort mid-CONFIG-probe");
      }),
    );
    mockSetConfigValue.mockImplementation((..._args: unknown[]) => {
      const options = _args[3] as { signal?: AbortSignal } | undefined;
      if (options?.signal?.aborted) {
        return Promise.reject(new Error("revert must not be dispatched with an aborted signal"));
      }
      return Promise.resolve(undefined);
    });
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(cancelled).toBe(true);
    expect(result).toBeNull();

    expect(mockSetConfigValue).toHaveBeenCalledTimes(2);
    const [, , revertValue, revertOptions] = mockSetConfigValue.mock.calls[1] as [
      string,
      string,
      number,
      { signal?: AbortSignal },
    ];
    expect(revertValue).toBe(5);
    expect(revertOptions.signal?.aborted).not.toBe(true);
  });

  it("skips CONFIG when no suitable target available", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    mockGetConfigItem.mockResolvedValue({}); // both targets return empty → continue loop → Skipped
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.CONFIG.outcome).toBe("Skipped");
  });

  it("falls back to Keyboard Lighting when LED Strip Settings is unavailable", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    const keyboardResp = { "Keyboard Lighting": { "Strip Intensity": { selected: 8 } } };
    const keyboardReadback = { "Keyboard Lighting": { "Strip Intensity": { selected: 24 } } };
    mockGetConfigItem.mockImplementation((category: string) => {
      if (category === "LED Strip Settings") return Promise.resolve({});
      if (category === "Keyboard Lighting") return Promise.resolve(keyboardResp);
      return Promise.resolve({});
    });
    mockGetConfigItem
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(keyboardResp)
      .mockResolvedValueOnce(keyboardReadback)
      // HARD18-021: pre-revert re-read, still 24 (no external write)
      .mockResolvedValueOnce(keyboardReadback)
      .mockResolvedValueOnce(keyboardResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();

    expect(result!.probes.CONFIG.outcome).toBe("Success");
    expect(mockSetConfigValue).toHaveBeenNthCalledWith(
      1,
      "Keyboard Lighting",
      "Strip Intensity",
      24,
      expect.objectContaining({ timeoutMs: 4000 }),
    );
  });

  it("round-trips config items that expose current/min/max fields from the real device schema", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    const currentResp = {
      "LED Strip Settings": {
        "Strip Intensity": {
          current: 13,
          min: 0,
          max: 31,
          format: "%d",
        },
      },
    };
    const currentReadbackResp = {
      "LED Strip Settings": {
        "Strip Intensity": {
          current: 29,
          min: 0,
          max: 31,
          format: "%d",
        },
      },
    };
    mockGetConfigItem
      .mockResolvedValueOnce(currentResp)
      .mockResolvedValueOnce(currentReadbackResp)
      // HARD18-021: pre-revert re-read, still 29 (no external write)
      .mockResolvedValueOnce(currentReadbackResp)
      .mockResolvedValueOnce(currentResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();

    expect(result!.probes.CONFIG.outcome).toBe("Success");
    expect(mockSetConfigValue).toHaveBeenNthCalledWith(
      1,
      "LED Strip Settings",
      "Strip Intensity",
      29,
      expect.objectContaining({ timeoutMs: 4000 }),
    );
  });

  // HARD18-021: a pause-mute/resume-unmute/volume commit landing inside the
  // pulse's read-write-delay-revert window was previously clobbered by an
  // unconditional revert to the pre-pulse value. probeConfig now re-reads
  // immediately before reverting and skips the revert entirely when someone
  // else's write is discovered there.
  it("HARD18-021: skips the revert when an external write lands inside the pulse window, preserving it", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    const initialResp = { "LED Strip Settings": { "Strip Intensity": { selected: 5 } } };
    const pulseReadbackResp = { "LED Strip Settings": { "Strip Intensity": { selected: 21 } } };
    // Simulates a concurrent user mixer write landing after our own pulse
    // write was confirmed present but before the revert would have fired.
    const externalWriteResp = { "LED Strip Settings": { "Strip Intensity": { selected: 9 } } };
    let ledReads = 0;
    mockGetConfigItem.mockImplementation((category: string) => {
      if (category !== "LED Strip Settings") return Promise.resolve({});
      ledReads += 1;
      if (ledReads === 1) return Promise.resolve(initialResp);
      if (ledReads === 2) return Promise.resolve(pulseReadbackResp);
      return Promise.resolve(externalWriteResp);
    });
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();

    expect(result!.probes.CONFIG.outcome).toBe("Skipped");
    expect(result!.probes.CONFIG.reason).toContain("concurrent write");
    // Only the original pulse write happens - the revert must never fire,
    // so the external writer's value (9) survives untouched.
    expect(mockSetConfigValue).toHaveBeenCalledTimes(1);
    expect(mockSetConfigValue).toHaveBeenCalledWith(
      "LED Strip Settings",
      "Strip Intensity",
      21,
      expect.objectContaining({ timeoutMs: 4000 }),
    );
  });

  describe("another app's probe overlapping this one", () => {
    // A stateful LED Strip intensity. `otherApp` runs another app's probe steps against the same value, keyed to
    // this probe's LED reads, the way two phones pressing Run health check at once interleave on one Ultimate.
    const shareLedWithOtherApp = (initial: number, otherApp: Record<number, (value: number) => number>) => {
      const device = { value: initial };
      let ledReads = 0;
      mockGetConfigItem.mockImplementation((category: string) => {
        if (category !== "LED Strip Settings") return Promise.resolve({});
        ledReads += 1;
        device.value = otherApp[ledReads]?.(device.value) ?? device.value;
        return Promise.resolve({ "LED Strip Settings": { "Strip Intensity": { selected: device.value } } });
      });
      mockSetConfigValue.mockImplementation((_category: string, _item: string, value: number) => {
        device.value = value;
        return Promise.resolve(undefined);
      });
      mockGetInfo.mockResolvedValue(successfulInfo);
      mockReadMemory.mockImplementation((addr: string) =>
        Promise.resolve(addr === "00A2" ? jiffyBytes : new Uint8Array([0x42])),
      );
      return device;
    };

    it("restores the original after the other app took the pulse value as its own original and wrote it back", async () => {
      // This probe reads 8 and pulses to 24. The other app reads 24, pulses to 8, and later reverts to 24.
      const device = shareLedWithOtherApp(8, { 2: () => 8, 5: () => 24 });

      const result = await runHealthCheck();

      expect(device.value).toBe(8);
      expect(mockSetConfigValue.mock.calls.map((call) => call[2])).toEqual([24, 8]);
      expect(result!.probes.CONFIG.outcome).toBe("Skipped");
      expect(result!.probes.CONFIG.reason).toContain("overlapped");
    });

    it("restores the original when the other app's pulse lands after this probe's readback", async () => {
      const device = shareLedWithOtherApp(8, { 3: () => 8, 6: () => 24 });

      const result = await runHealthCheck();

      expect(device.value).toBe(8);
      expect(mockSetConfigValue.mock.calls.map((call) => call[2])).toEqual([24, 8]);
      expect(result!.probes.CONFIG.outcome).toBe("Skipped");
    });

    it("leaves a different value from another writer in place for the whole watch", async () => {
      const device = shareLedWithOtherApp(8, { 3: () => 13 });

      const result = await runHealthCheck();

      expect(device.value).toBe(13);
      expect(mockSetConfigValue.mock.calls.map((call) => call[2])).toEqual([24]);
      expect(result!.probes.CONFIG.reason).toContain("concurrent write");
    });
  });

  it("HARD18-021: skips Audio Mixer targets entirely while a playback write burst is active", async () => {
    const { beginPlaybackWriteBurst } = await import("@/lib/deviceInteraction/deviceActivityGate");
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    // LED/Keyboard targets are unavailable so the loop would otherwise fall
    // through to the Audio Mixer targets - which must never be read at all
    // while a write burst is active.
    mockGetConfigItem.mockImplementation((category: string) => {
      if (category === "Audio Mixer") {
        return Promise.reject(new Error("Audio Mixer must not be read while a playback write burst is active"));
      }
      return Promise.resolve({});
    });
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const endBurst = beginPlaybackWriteBurst();
    try {
      const result = await runHealthCheck();
      expect(result!.probes.CONFIG.outcome).toBe("Skipped");
      expect(result!.probes.CONFIG.reason).toContain("No suitable config roundtrip target available");
      expect(mockSetConfigValue).not.toHaveBeenCalled();
    } finally {
      endBurst();
    }
  });
});

// ─── runHealthCheck — REST probe with device errors ──────────────────────────

describe("runHealthCheck — REST probe device errors", () => {
  it("fails REST when info.errors array is non-empty", async () => {
    mockGetInfo.mockResolvedValue({
      ...successfulInfo,
      errors: ["Drive error", "Timeout"],
    });
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.REST.outcome).toBe("Fail");
    expect(result!.probes.REST.reason).toContain("Device errors");
  });

  it("fails REST when product field is missing", async () => {
    mockGetInfo.mockResolvedValue({ ...successfulInfo, product: "" });
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.REST.outcome).toBe("Fail");
    expect(result!.probes.REST.reason).toContain("No product info");
  });
});

// ─── runHealthCheck — CONFIG with numeric value ───────────────────────────────

describe("runHealthCheck — CONFIG probe numeric item format", () => {
  it("succeeds CONFIG when item data is a direct number (not { selected })", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    // itemData is a number directly (not { selected })
    const directNumResp = { "LED Strip Settings": { "Strip Intensity": 5 } };
    const directNumReadbackResp = { "LED Strip Settings": { "Strip Intensity": 21 } };
    mockGetConfigItem
      .mockResolvedValueOnce(directNumResp)
      .mockResolvedValueOnce(directNumReadbackResp)
      .mockResolvedValueOnce(directNumReadbackResp) // HARD18-021: pre-revert re-read
      .mockResolvedValueOnce(directNumResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.CONFIG.outcome).toBe("Success");
  });

  it("succeeds CONFIG when selected value is a string (parseFloat path)", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    // selected is a string
    const strResp = { "LED Strip Settings": { "Strip Intensity": { selected: "5" } } };
    const strReadbackResp = { "LED Strip Settings": { "Strip Intensity": { selected: "21" } } };
    mockGetConfigItem
      .mockResolvedValueOnce(strResp)
      .mockResolvedValueOnce(strReadbackResp)
      .mockResolvedValueOnce(strReadbackResp) // HARD18-021: pre-revert re-read
      .mockResolvedValueOnce(strResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.CONFIG.outcome).toBe("Success");
  });

  it("falls back to numeric parsing when string selections are not present in options", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    const numericWithMismatchedOptions = {
      "LED Strip Settings": {
        "Strip Intensity": {
          selected: "5",
          options: ["OFF", "DIM", "BRIGHT"],
        },
      },
    };
    const numericReadback = {
      "LED Strip Settings": {
        "Strip Intensity": {
          selected: "21",
          options: ["OFF", "DIM", "BRIGHT"],
        },
      },
    };
    mockGetConfigItem
      .mockResolvedValueOnce(numericWithMismatchedOptions)
      .mockResolvedValueOnce(numericReadback)
      .mockResolvedValueOnce(numericReadback) // HARD18-021: pre-revert re-read
      .mockResolvedValueOnce(numericWithMismatchedOptions);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();

    expect(result!.probes.CONFIG.outcome).toBe("Success");
    expect(mockSetConfigValue).toHaveBeenNthCalledWith(
      1,
      "LED Strip Settings",
      "Strip Intensity",
      21,
      expect.objectContaining({ timeoutMs: 4000 }),
    );
  });

  it("applies bounded subtraction when currentValue is at max (31)", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    // currentValue = 31 = max → tempValue = 31 - 16 = 15
    const maxResp = { "LED Strip Settings": { "Strip Intensity": { selected: 31 } } };
    const maxReadbackResp = { "LED Strip Settings": { "Strip Intensity": { selected: 15 } } };
    mockGetConfigItem
      .mockResolvedValueOnce(maxResp)
      .mockResolvedValueOnce(maxReadbackResp)
      .mockResolvedValueOnce(maxReadbackResp) // HARD18-021: pre-revert re-read
      .mockResolvedValueOnce(maxResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.CONFIG.outcome).toBe("Success");
  });

  it("fails CONFIG when reverting the pulse throws", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(ledReadbackResp)
      .mockResolvedValueOnce(ledReadbackResp) // HARD18-021: pre-revert re-read, confirms revert should proceed
      .mockResolvedValueOnce(ledResp);
    mockSetConfigValue.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Revert failed"));
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();

    expect(result!.probes.CONFIG.outcome).toBe("Fail");
    expect(result!.probes.CONFIG.reason).toContain("Failed to restore original value");
  });

  it("reverts to the original when the pre-revert re-read throws, rather than leave the pulse value", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(ledReadbackResp)
      .mockRejectedValueOnce(new Error("re-read failed"))
      .mockResolvedValueOnce(ledResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();

    expect(mockSetConfigValue.mock.calls.map((call) => call[2])).toEqual([21, 5]);
    expect(result!.probes.CONFIG.outcome).toBe("Success");
    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "Health check CONFIG probe: pre-revert re-read failed, reverting to the original value anyway",
      expect.objectContaining({ category: "LED Strip Settings", item: "Strip Intensity", tempValue: 21 }),
    );
  });

  it("does not revert when another client's value replaced the pulse before the readback", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    const otherClientResp = { "LED Strip Settings": { "Strip Intensity": { selected: 9 } } };
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(otherClientResp)
      .mockResolvedValueOnce(otherClientResp)
      .mockResolvedValueOnce(otherClientResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();

    expect(result!.probes.CONFIG.outcome).toBe("Skipped");
    expect(result!.probes.CONFIG.reason).toContain("concurrent write");
    expect(mockSetConfigValue).toHaveBeenCalledTimes(1);
    expect(mockSetConfigValue).toHaveBeenCalledWith(
      "LED Strip Settings",
      "Strip Intensity",
      21,
      expect.objectContaining({ timeoutMs: 4000 }),
    );
  });
});

// ─── runHealthCheck — FTP probe ───────────────────────────────────────────────

describe("runHealthCheck — FTP probe", () => {
  it("fails FTP when pingFtp throws", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(ledReadbackResp)
      .mockResolvedValueOnce(ledResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockRejectedValue(new Error("FTP connection refused"));

    const result = await runHealthCheck();
    expect(result!.probes.FTP.outcome).toBe("Fail");
    expect(result!.probes.FTP.reason).toContain("FTP connection refused");
  });

  it("marks the run TIMEOUT when the FTP probe times out", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(ledReadbackResp)
      .mockResolvedValueOnce(ledResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockRejectedValue(new Error("FTP timed out after 3000ms"));

    const result = await runHealthCheck();

    expect(result!.probes.FTP.outcome).toBe("Fail");
    expect(result!.probes.FTP.durationMs).toBe(3000);
    expect(getHealthCheckStateSnapshot().runState).toBe("TIMEOUT");
  });

  it("lets an FTP login that takes 1.5 s on a slow link succeed, as REST and Telnet would", async () => {
    setupAllProbesSuccess();
    mockPingFtp.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 1500)) as Promise<{ ok: boolean }>,
    );

    const result = await runHealthCheck();

    expect(result!.probes.FTP.outcome).toBe("Success");
    expect(mockPingFtp).toHaveBeenCalledWith(expect.objectContaining({ connectTimeoutMs: 3000 }));
  });

  it("normalizes an HTTP device host with a port before probing FTP", async () => {
    const { getC64APIConfigSnapshot } = await import("@/lib/c64api");
    vi.mocked(getC64APIConfigSnapshot).mockReturnValue({ deviceHost: "127.0.0.1:8080" });

    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(ledReadbackResp)
      .mockResolvedValueOnce(ledResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();

    expect(result!.probes.FTP.outcome).toBe("Success");
    expect(mockPingFtp).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "127.0.0.1",
        port: 21,
      }),
    );
  });
});

describe("runHealthCheck — TELNET probe", () => {
  it("accepts TELNET when the probe reads visible text even without an Ultimate banner", async () => {
    setupAllProbesSuccess();
    queueTelnetReads("Storage Browser", new Uint8Array(0));

    const result = await runHealthCheck();

    expect(result!.probes.TELNET.outcome).toBe("Success");
  });

  // The firmware telnet listener (socket_gui.cc) caps concurrent sessions at 4
  // and, once full, answers "Too many connections, try again later." then closes.
  // That is a device-BUSY signal (telnet reachable, no slot), not a failure — it
  // must never flip the badge to Degraded or raise a diagnostics problem.
  it("treats a 'Too many connections' busy notice as a benign Skip and keeps the run Healthy", async () => {
    setupAllProbesSuccess();
    queueTelnetReads("Too many connections, try again later.\r\n", new Uint8Array(0));

    const result = await runHealthCheck();

    expect(result!.probes.TELNET.outcome).toBe("Skipped");
    expect(result!.probes.TELNET.reason).toContain("too many connections");
    expect(result!.overallHealth).toBe("Healthy");
    // A benign busy Skip is recorded as a reachable success in the trace, so the
    // TELNET contributor is never degraded and no telnet "failure" event is logged.
    const telnetTrace = getTraceEvents().find((event) => event.type === "telnet-operation");
    expect(telnetTrace?.data.result).toBe("success");
    expect(telnetTrace?.data.error).toBeNull();
  });

  // The c64u sends its banner and immediately closes the socket; the follow-up
  // read then rejects with CONNECTION_CLOSED. The banner we already read must be
  // preserved and classified, not thrown away as a probe failure.
  it("preserves the banner and succeeds when the peer closes the socket right after sending it", async () => {
    setupAllProbesSuccess();
    mockTelnetRead.mockReset();
    mockTelnetRead
      .mockResolvedValueOnce(encodeTelnetText("Ultimate-II+ V3.11 - C64 Ultimate"))
      .mockRejectedValue(new TelnetError("Read failed: Connection closed", "CONNECTION_CLOSED"));

    const result = await runHealthCheck();

    expect(result!.probes.TELNET.outcome).toBe("Success");
  });

  // After the transport observes the close it rejects the NEXT read with a
  // "Not connected" (DISCONNECTED) error; a busy notice already in hand must
  // still classify as a benign Skip rather than a failure.
  it("classifies a busy notice as a Skip even when the follow-up read rejects with 'Not connected'", async () => {
    setupAllProbesSuccess();
    mockTelnetRead.mockReset();
    mockTelnetRead
      .mockResolvedValueOnce(encodeTelnetText("Too many connections, try again later.\r\n"))
      .mockRejectedValue(new TelnetError("Not connected", "DISCONNECTED"));

    const result = await runHealthCheck();

    expect(result!.probes.TELNET.outcome).toBe("Skipped");
    expect(result!.overallHealth).toBe("Healthy");
  });

  it("still fails TELNET when the banner carries a genuine failure marker", async () => {
    setupAllProbesSuccess();
    queueTelnetReads("Login incorrect", new Uint8Array(0));

    const result = await runHealthCheck();

    expect(result!.probes.TELNET.outcome).toBe("Fail");
  });

  it("fails TELNET when the probe returns no visible output", async () => {
    setupAllProbesSuccess();
    queueTelnetReads(new Uint8Array(0));

    const result = await runHealthCheck();

    expect(result!.probes.TELNET.outcome).toBe("Fail");
    expect(result!.probes.TELNET.reason).toBe("No telnet response");
    expect(mockTelnetRead).toHaveBeenCalledTimes(2);
  });

  it("accepts TELNET when the probe receives visible text after telnet negotiation bytes", async () => {
    setupAllProbesSuccess();
    queueTelnetReads(Uint8Array.from([255, 251, 1]), "Directory /USB1", new Uint8Array(0));

    const result = await runHealthCheck();

    expect(result!.probes.TELNET.outcome).toBe("Success");
    expect(mockTelnetSend).toHaveBeenCalledWith(Uint8Array.from([255, 254, 1]));
  });

  it("authenticates only when a password prompt is observed", async () => {
    setupAllProbesSuccess();
    vi.mocked(getC64APIConfigSnapshot).mockReturnValue({
      deviceHost: "198.51.100.2:6400",
      password: "secret",
    });
    queueTelnetReads("Password:", new Uint8Array(0), new Uint8Array(0), "Storage Browser", new Uint8Array(0));

    const result = await runHealthCheck();

    expect(result!.probes.TELNET.outcome).toBe("Success");
    expect(mockTelnetSend).toHaveBeenNthCalledWith(1, encodeTelnetText("secret\r\n"));
    expect(mockTelnetSend).toHaveBeenNthCalledWith(2, encodeTelnetText("\r\n"));
  });

  it("does not send prompt-discovery CRLF when no password prompt is observed", async () => {
    setupAllProbesSuccess();
    vi.mocked(getC64APIConfigSnapshot).mockReturnValue({
      deviceHost: "198.51.100.2:6400",
      password: "secret",
    });
    queueTelnetReads(
      "Storage Browser",
      new Uint8Array(0),
      new Uint8Array(0),
      new Uint8Array(0),
      new Uint8Array(0),
      "Storage Browser",
      new Uint8Array(0),
    );

    const result = await runHealthCheck();

    expect(result!.probes.TELNET.outcome).toBe("Success");
    expect(mockTelnetSend).not.toHaveBeenCalled();
  });

  it("runs TELNET through the shared Telnet interaction scheduler", async () => {
    setupAllProbesSuccess();

    await runHealthCheck();

    expect(mockWithTelnetInteraction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionId: "health-check",
        intent: "user",
      }),
      expect.any(Function),
    );
  });

  it("fails TELNET when the transport connect step throws", async () => {
    setupAllProbesSuccess();
    mockTelnetConnect.mockRejectedValue(new Error("Telnet connection refused"));

    const result = await runHealthCheck();

    expect(result!.probes.TELNET.outcome).toBe("Fail");
    expect(result!.probes.TELNET.reason).toContain("Telnet connection refused");
    expect(mockTelnetDisconnect).toHaveBeenCalled();
  });

  it("gives the TELNET probe a longer connect timeout (5000ms) when the device requires auth", async () => {
    setupAllProbesSuccess();
    vi.mocked(getC64APIConfigSnapshot).mockReturnValue({
      deviceHost: "198.51.100.2:6400",
      password: "secret",
    });

    await runHealthCheck();

    // The login handshake adds a round-trip, pushing an auth device past the
    // base 3s ceiling; give it 5s headroom so it does not spuriously time out.
    expect(mockCreateTelnetClient).toHaveBeenCalledWith({ connectTimeoutMs: 5000 });
    expect(mockTelnetConnect).toHaveBeenCalledWith("198.51.100.2", 23);
  });

  it("keeps the base TELNET connect timeout (3000ms) when the device has no auth", async () => {
    setupAllProbesSuccess();
    vi.mocked(getC64APIConfigSnapshot).mockReturnValue({
      deviceHost: "198.51.100.2:6400",
      password: undefined,
    });

    await runHealthCheck();

    expect(mockCreateTelnetClient).toHaveBeenCalledWith({ connectTimeoutMs: 3000 });
  });

  it("records the TELNET health probe as TELNET diagnostics trace evidence", async () => {
    setupAllProbesSuccess();

    await runHealthCheck();

    expect(getTraceEvents()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "telnet-operation",
          data: expect.objectContaining({
            actionId: "health-check",
            actionLabel: "Health check TELNET probe",
            hostname: "c64u.local",
            port: 23,
            requestPayload: expect.objectContaining({
              steps: expect.arrayContaining([
                expect.objectContaining({ type: "connect", host: "c64u.local", port: 23 }),
              ]),
            }),
            responsePayload: expect.objectContaining({
              steps: expect.arrayContaining([
                expect.objectContaining({ type: "visible-text", text: expect.stringContaining("Ultimate-II+") }),
              ]),
            }),
          }),
        }),
      ]),
    );
  });

  it("does NOT send CRLF to Telnet when no password is configured", async () => {
    setupAllProbesSuccess();

    await runHealthCheck();

    // Sending bare CRLF to c64u before banner exchange crashes the c64u REST listener (P0 fix).
    expect(mockTelnetSend).not.toHaveBeenCalledWith(encodeTelnetText("\r\n"));
  });

  it("sends CRLF only when password was successfully sent (passwordSent=true)", async () => {
    setupAllProbesSuccess();
    vi.mocked(getC64APIConfigSnapshot).mockReturnValue({
      deviceHost: "c64u.local",
      password: "secret",
    });
    // Banner triggers password prompt, auth succeeds, then CRLF is safe to send
    queueTelnetReads("Password:", new Uint8Array(0), new Uint8Array(0), "Storage Browser", new Uint8Array(0));

    await runHealthCheck();

    expect(mockTelnetSend).toHaveBeenCalledWith(encodeTelnetText("secret\r\n"));
    expect(mockTelnetSend).toHaveBeenCalledWith(encodeTelnetText("\r\n"));
  });
});

// ─── runHealthCheck — REST probe with undefined optional fields ───────────────

describe("runHealthCheck — REST probe optional fields", () => {
  it("uses null for firmware/fpga/core/product when info fields are undefined", async () => {
    mockGetInfo.mockResolvedValue({
      product: "Ultimate 64 Elite",
      errors: [],
      // firmware_version, fpga_version, core_version intentionally omitted
    });
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(ledReadbackResp)
      .mockResolvedValueOnce(ledResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.REST.outcome).toBe("Success");
    expect(result!.deviceInfo?.firmware).toBeNull();
    expect(result!.deviceInfo?.fpga).toBeNull();
    expect(result!.deviceInfo?.core).toBeNull();
  });

  it("sets product to null when info.product is undefined", async () => {
    mockGetInfo.mockResolvedValue({
      product: undefined,
      errors: [],
    });
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.REST.outcome).toBe("Fail");
    expect(result!.probes.REST.reason).toContain("No product info");
    expect(result!.deviceInfo?.product).toBeNull();
  });
});

// ─── runHealthCheck — JIFFY probe with null bytes ────────────────────────────

describe("runHealthCheck — JIFFY probe null bytes", () => {
  it("fails JIFFY and uses 0 byte count when readMemory resolves with null", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(null);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    mockGetConfigItem
      .mockResolvedValueOnce(ledResp)
      .mockResolvedValueOnce(ledReadbackResp)
      .mockResolvedValueOnce(ledResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.JIFFY.outcome).toBe("Fail");
    expect(result!.probes.JIFFY.reason).toContain("Expected 3 bytes, got 0");
  });
});

// ─── runHealthCheck — CONFIG probe catch block ────────────────────────────────

// Regression: CONFIG probe navigates the `items` intermediate key in real API responses.
// Before the fix, extractConfigItemData looked for the item directly under the category,
// skipping the `items` wrapper and always seeing undefined → "No suitable target".
describe("runHealthCheck — CONFIG probe with items-wrapper format", () => {
  it("succeeds CONFIG when API response uses { items: { [item]: { selected } } } format", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    const itemsResp = { "LED Strip Settings": { items: { "Strip Intensity": { selected: 5, options: [] } } } };
    const itemsReadback = { "LED Strip Settings": { items: { "Strip Intensity": { selected: 21, options: [] } } } };
    mockGetConfigItem
      .mockResolvedValueOnce(itemsResp)
      .mockResolvedValueOnce(itemsReadback)
      .mockResolvedValueOnce(itemsReadback) // HARD18-021: pre-revert re-read
      .mockResolvedValueOnce(itemsResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.CONFIG.outcome).toBe("Success");
  });

  it("resolves option-list index for non-numeric string selected values", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    // Audio Mixer returns selected="OFF" with options=["OFF","-50 dB",...] → index 0
    const audioResp = {
      "LED Strip Settings": {
        items: {
          "Strip Intensity": {
            selected: "OFF",
            options: ["OFF", "+1 dB", "+2 dB"],
          },
        },
      },
    };
    // Delta exceeds the option range, so the pulse chooses the bound with more room.
    const audioReadback = {
      "LED Strip Settings": {
        items: {
          "Strip Intensity": {
            selected: "+2 dB",
            options: ["OFF", "+1 dB", "+2 dB"],
          },
        },
      },
    };
    mockGetConfigItem
      .mockResolvedValueOnce(audioResp)
      .mockResolvedValueOnce(audioReadback)
      .mockResolvedValueOnce(audioReadback) // HARD18-021: pre-revert re-read
      .mockResolvedValueOnce(audioResp);
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.CONFIG.outcome).toBe("Success");
  });

  it("round-trips Audio Mixer selections that expose positive dB options", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });

    const audioResp = {
      "LED Strip Settings": {},
      "Audio Mixer": {
        items: {
          "Vol UltiSid 1": {
            selected: "+6 dB",
            options: ["OFF", "+6 dB", "+5 dB", "+4 dB"],
          },
        },
      },
    };
    const audioReadback = {
      "LED Strip Settings": {},
      "Audio Mixer": {
        items: {
          "Vol UltiSid 1": {
            selected: "+4 dB",
            options: ["OFF", "+6 dB", "+5 dB", "+4 dB"],
          },
        },
      },
    };

    let audioMixerReads = 0;
    mockGetConfigItem.mockImplementation((category: string, item: string) => {
      if (category === "LED Strip Settings") return Promise.resolve({ "LED Strip Settings": {} });
      if (category === "Keyboard Lighting") return Promise.resolve({});
      if (category === "Audio Mixer" && item === "Vol UltiSid 1") {
        audioMixerReads += 1;
        if (audioMixerReads === 1) return Promise.resolve(audioResp);
        if (audioMixerReads === 2) return Promise.resolve(audioReadback);
        // HARD18-021: pre-revert re-read (call 3) - still at the pulsed
        // value, confirming no external write to protect.
        if (audioMixerReads === 3) return Promise.resolve(audioReadback);
        return Promise.resolve(audioResp);
      }
      return Promise.resolve({});
    });
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();

    expect(result!.probes.CONFIG.outcome).toBe("Success");
    expect(mockSetConfigValue).toHaveBeenNthCalledWith(
      1,
      "Audio Mixer",
      "Vol UltiSid 1",
      3,
      expect.objectContaining({ timeoutMs: 4000 }),
    );
    expect(mockSetConfigValue).toHaveBeenNthCalledWith(
      2,
      "Audio Mixer",
      "Vol UltiSid 1",
      1,
      expect.objectContaining({ timeoutMs: 4000 }),
    );
  });

  it("steps backward within option bounds when the selected Audio Mixer option is already last", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });

    const audioResp = {
      "LED Strip Settings": {},
      "Audio Mixer": {
        items: {
          "Vol UltiSid 1": {
            selected: "+4 dB",
            options: ["OFF", "+6 dB", "+5 dB", "+4 dB"],
          },
        },
      },
    };
    const audioReadback = {
      "LED Strip Settings": {},
      "Audio Mixer": {
        items: {
          "Vol UltiSid 1": {
            selected: "OFF",
            options: ["OFF", "+6 dB", "+5 dB", "+4 dB"],
          },
        },
      },
    };

    let audioMixerReads = 0;
    mockGetConfigItem.mockImplementation((category: string, item: string) => {
      if (category === "LED Strip Settings") return Promise.resolve({ "LED Strip Settings": {} });
      if (category === "Keyboard Lighting") return Promise.resolve({});
      if (category === "Audio Mixer" && item === "Vol UltiSid 1") {
        audioMixerReads += 1;
        if (audioMixerReads === 1) return Promise.resolve(audioResp);
        if (audioMixerReads === 2) return Promise.resolve(audioReadback);
        // HARD18-021: pre-revert re-read (call 3) - still at the pulsed
        // value, confirming no external write to protect.
        if (audioMixerReads === 3) return Promise.resolve(audioReadback);
        return Promise.resolve(audioResp);
      }
      return Promise.resolve({});
    });
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();

    expect(result!.probes.CONFIG.outcome).toBe("Success");
    expect(mockSetConfigValue).toHaveBeenNthCalledWith(
      1,
      "Audio Mixer",
      "Vol UltiSid 1",
      0,
      expect.objectContaining({ timeoutMs: 4000 }),
    );
    expect(mockSetConfigValue).toHaveBeenNthCalledWith(
      2,
      "Audio Mixer",
      "Vol UltiSid 1",
      3,
      expect.objectContaining({ timeoutMs: 4000 }),
    );
  });
});

describe("runHealthCheck — CONFIG probe exception", () => {
  it("fails CONFIG when getConfigItem throws during the probe", async () => {
    mockGetInfo.mockResolvedValue(successfulInfo);
    mockReadMemory.mockImplementation((addr: string) => {
      if (addr === "00A2") return Promise.resolve(jiffyBytes);
      return Promise.resolve(new Uint8Array([0x42]));
    });
    mockGetConfigItem.mockRejectedValue(new Error("Config API unavailable"));
    mockSetConfigValue.mockResolvedValue(undefined);
    mockPingFtp.mockResolvedValue({ ok: true });

    const result = await runHealthCheck();
    expect(result!.probes.CONFIG.outcome).toBe("Fail");
    expect(result!.probes.CONFIG.reason).toContain("Config API unavailable");
  });
});

// ─── runHealthCheck — outer catch block ──────────────────────────────────────

describe("runHealthCheck — outer catch block", () => {
  it("rethrows when pushHealthHistoryEntry throws unexpectedly", async () => {
    const { pushHealthHistoryEntry } = await import("@/lib/diagnostics/healthHistory");
    vi.mocked(pushHealthHistoryEntry).mockImplementationOnce(() => {
      throw new Error("ring buffer exploded");
    });
    setupAllProbesSuccess();

    await expect(runHealthCheck()).rejects.toThrow("ring buffer exploded");
  });

  it("logs and ignores stale outer failures after the active run is cancelled", async () => {
    const { pushHealthHistoryEntry } = await import("@/lib/diagnostics/healthHistory");
    vi.mocked(pushHealthHistoryEntry).mockImplementationOnce(() => {
      cancelHealthCheck("superseded");
      throw new Error("late stale failure");
    });
    setupAllProbesSuccess();

    await expect(runHealthCheck()).resolves.toBeNull();

    expect(addLog).toHaveBeenCalledWith(
      "debug",
      "Ignored stale health check failure after a newer run became active",
      expect.objectContaining({ error: "late stale failure" }),
    );
  });
});

// ─── runHealthCheck — onProbeProgress callback ────────────────────────────────

describe("runHealthCheck — onProbeProgress callback", () => {
  it("invokes callback after each probe in REST→FTP→TELNET→CONFIG→RASTER→JIFFY order", async () => {
    setupAllProbesSuccess();
    const calls: string[][] = [];
    await runHealthCheck((partial) => calls.push(Object.keys(partial)));
    // Each call adds one more probe key in execution order
    expect(calls[0]).toEqual(["REST"]);
    expect(calls[1]).toEqual(["REST", "FTP"]);
    expect(calls[2]).toEqual(["REST", "FTP", "TELNET"]);
    expect(calls[3]).toEqual(["REST", "FTP", "TELNET", "CONFIG"]);
    expect(calls[4]).toEqual(["REST", "FTP", "TELNET", "CONFIG", "RASTER"]);
    expect(calls[5]).toEqual(["REST", "FTP", "TELNET", "CONFIG", "RASTER", "JIFFY"]);
    expect(calls).toHaveLength(6);
  });

  it("callback receives all probes as Skipped after REST failure", async () => {
    mockGetInfo.mockRejectedValue(new Error("Network error"));
    mockPingFtp.mockResolvedValue({ ok: true });
    const lastPartial: Record<string, string> = {};
    await runHealthCheck((partial) => {
      for (const [k, v] of Object.entries(partial)) lastPartial[k] = v!.outcome;
    });
    expect(lastPartial["REST"]).toBe("Fail");
    expect(lastPartial["FTP"]).toBe("Skipped");
    expect(lastPartial["TELNET"]).toBe("Skipped");
    expect(lastPartial["CONFIG"]).toBe("Skipped");
    expect(lastPartial["RASTER"]).toBe("Skipped");
    expect(lastPartial["JIFFY"]).toBe("Skipped");
  });

  it("does not throw when no callback is passed", async () => {
    setupAllProbesSuccess();
    await expect(runHealthCheck()).resolves.not.toBeNull();
  });
});
