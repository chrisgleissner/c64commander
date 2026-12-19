import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GlobalDiagnosticsOverlay } from "@/components/diagnostics/GlobalDiagnosticsOverlay";
import { InterstitialStateProvider } from "@/components/ui/interstitial-state";
import { C64API } from "@/lib/c64api";
import type { ConnectionActionsCallbacks } from "@/components/diagnostics/ConnectionActionsRegion";

// HARD18-027: handleRetryConnectionAsync (the real async retry callback with
// inline success/failure feedback, host:port resolution, and REST trace
// recording) is passed to DiagnosticsDialog via the `connectionCallbacks`
// prop, but DiagnosticsDialog currently never renders a component that
// reads that prop (ConnectionActionsRegion is not mounted anywhere in the
// real render tree - only in its own isolated component test). There is
// therefore no reachable button in the live app that invokes this callback
// today. To still exercise the real implementation (not a copy of its
// logic), mock DiagnosticsDialog to capture the connectionCallbacks prop
// and invoke onRetryConnection directly, rather than driving a UI element
// that does not exist.
const capturedConnectionCallbacks = vi.hoisted(() => ({
  current: null as ConnectionActionsCallbacks | null,
}));

vi.mock("@/hooks/useFeatureFlags", () => ({
  useFeatureFlagValue: () => false,
  useFeatureFlags: () => ({ flags: { keypad_input_enabled: false } }),
}));

vi.mock("@capacitor/app", () => ({
  App: { addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }) },
}));

vi.mock("@/hooks/use-toast", () => ({
  toast: vi.fn(),
}));

vi.mock("@/hooks/useActionTrace", () => ({
  useActionTrace: () =>
    Object.assign(<T extends (...args: any[]) => any>(fn: T) => fn, {
      scope: async () => undefined,
    }),
}));

vi.mock("@/lib/uiErrors", () => ({
  reportUserError: vi.fn(),
}));

const { addErrorLogMock } = vi.hoisted(() => ({ addErrorLogMock: vi.fn() }));
vi.mock("@/lib/logging", async () => {
  const actual = await vi.importActual<typeof import("@/lib/logging")>("@/lib/logging");
  return {
    ...actual,
    addErrorLog: addErrorLogMock,
  };
});

vi.mock("@/lib/diagnostics/actionSummaries", () => ({
  buildActionSummaries: vi.fn(() => []),
}));

vi.mock("@/lib/diagnostics/diagnosticsExport", () => ({
  shareAllDiagnosticsZip: vi.fn(),
  shareDiagnosticsZip: vi.fn(),
}));

vi.mock("@/lib/hvsc/hvscPerformance", () => ({
  collectHvscPerfTimings: vi.fn(() => []),
}));

vi.mock("@/lib/diagnostics/diagnosticsReconciler", () => ({
  runDiagnosticsReconciler: vi.fn(async () => ({ driftDetected: false, actionsTaken: [], detail: null })),
  runPlaybackReconciler: vi.fn(async () => ({ driftDetected: false, actionsTaken: [], detail: null })),
  runRepair: vi.fn(async () => undefined),
}));

vi.mock("@/lib/diagnostics/diagnosticsActivity", () => ({
  resetDiagnosticsActivity: vi.fn(),
}));

vi.mock("@/lib/diagnostics/diagnosticsOverlay", () => ({
  clearDiagnosticsOpenRequest: vi.fn(),
  consumeDiagnosticsOpenRequest: () => ({ preset: null, panel: null }),
}));

vi.mock("@/hooks/useHealthState", () => ({
  useHealthState: () => ({
    state: "Idle",
    connectivity: "Offline",
    connectedDeviceLabel: null,
    problemCount: 0,
    host: null,
    contributors: {
      App: { state: "Idle", problemCount: 0, totalOperations: 0, failedOperations: 0 },
      REST: { state: "Idle", problemCount: 0, totalOperations: 0, failedOperations: 0 },
      FTP: { state: "Idle", problemCount: 0, totalOperations: 0, failedOperations: 0 },
    },
    lastRestActivity: null,
    lastFtpActivity: null,
    primaryProblem: null,
  }),
}));

vi.mock("@/lib/diagnostics/diagnosticsOverlayState", () => ({
  setDiagnosticsOverlayActive: vi.fn(),
  withDiagnosticsTraceOverride: (fn: () => unknown) => fn(),
  subscribeDiagnosticsSuppression: () => () => {},
  isDiagnosticsOverlaySuppressionArmed: () => false,
  shouldSuppressDiagnosticsSideEffects: () => false,
}));

const { discoverConnectionMock } = vi.hoisted(() => ({ discoverConnectionMock: vi.fn() }));
vi.mock("@/lib/connection/connectionManager", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/connection/connectionManager")>();
  return {
    ...actual,
    discoverConnection: discoverConnectionMock,
  };
});

const { getConfiguredHostMock } = vi.hoisted(() => ({
  getConfiguredHostMock: vi.fn(() => "office-u64"),
}));
vi.mock("@/lib/connection/hostEdit", () => ({
  getConfiguredHost: getConfiguredHostMock,
}));

const { saveAnsweredHostMock } = vi.hoisted(() => ({ saveAnsweredHostMock: vi.fn() }));
vi.mock("@/lib/connection/checkedHostSave", () => ({ saveAnsweredHost: saveAnsweredHostMock }));

const { switchAfterHostSaveMock } = vi.hoisted(() => ({ switchAfterHostSaveMock: vi.fn(async () => true) }));
vi.mock("@/hooks/useCheckedHostSave", () => ({ useSwitchAfterHostSave: () => switchAfterHostSaveMock }));

const { runHealthCheckMock } = vi.hoisted(() => ({ runHealthCheckMock: vi.fn(async () => null) }));
vi.mock("@/lib/diagnostics/healthCheckEngine", () => ({
  runHealthCheck: runHealthCheckMock,
}));

vi.mock("@/components/diagnostics/DiagnosticsDialog", () => ({
  DiagnosticsDialog: (props: {
    connectionCallbacks?: ConnectionActionsCallbacks;
    onOpenChange?: (open: boolean) => void;
  }) => {
    capturedConnectionCallbacks.current = props.connectionCallbacks ?? null;
    capturedOnOpenChange.current = props.onOpenChange ?? null;
    return null;
  },
}));

const capturedOnOpenChange = { current: null as ((open: boolean) => void) | null };

const renderOverlay = async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/"]}>
        <InterstitialStateProvider>
          <Routes>
            <Route path="*" element={<GlobalDiagnosticsOverlay />} />
          </Routes>
        </InterstitialStateProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  // The dialog's code loads when it first opens, so the callbacks it receives arrive a moment later.
  await waitFor(() => expect(capturedConnectionCallbacks.current).not.toBeNull());
  return rendered;
};

describe("GlobalDiagnosticsOverlay handleRetryConnectionAsync (HARD18-027)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedConnectionCallbacks.current = null;
    getConfiguredHostMock.mockReturnValue("office-u64");
    runHealthCheckMock.mockResolvedValue(null);
  });

  it("resolves success, records success recovery evidence, and triggers rediscovery + health check", async () => {
    const getInfoSpy = vi.spyOn(C64API.prototype, "getInfo").mockResolvedValue({ model: "u64" } as never);

    await renderOverlay();
    const callbacks = capturedConnectionCallbacks.current;
    expect(callbacks).not.toBeNull();

    const result = await callbacks!.onRetryConnection();

    expect(result).toEqual({ success: true, message: "Connected to office-u64" });
    expect(discoverConnectionMock).toHaveBeenCalledWith("manual");
    expect(runHealthCheckMock).toHaveBeenCalled();
    expect(addErrorLogMock).not.toHaveBeenCalled();

    getInfoSpy.mockRestore();
  });

  it("resolves failure and logs the REST contributor error when the probe fails", async () => {
    const getInfoSpy = vi.spyOn(C64API.prototype, "getInfo").mockRejectedValue(new Error("HTTP 503"));

    await renderOverlay();
    const callbacks = capturedConnectionCallbacks.current;
    expect(callbacks).not.toBeNull();

    const result = await callbacks!.onRetryConnection();

    expect(result.success).toBe(false);
    expect(result.message).toContain("Connection failed to office-u64");
    expect(addErrorLogMock).toHaveBeenCalledWith(
      expect.stringContaining("Connection failed to office-u64"),
      expect.objectContaining({
        contributor: "REST",
        endpoint: "/v1/info",
        probe: "REST",
      }),
    );
    expect(discoverConnectionMock).not.toHaveBeenCalled();

    getInfoSpy.mockRestore();
  });

  it("switches to a device that answered by saving its address with its port, without asking it again", async () => {
    const info = { product: "C64 Ultimate", hostname: "c64u-5d4e12", unique_id: "5D4E12" };
    const getInfoSpy = vi.spyOn(C64API.prototype, "getInfo").mockResolvedValue(info as never);

    await renderOverlay();
    const result = await capturedConnectionCallbacks.current!.onSwitchDevice("192.0.2.9", 8080);

    expect(result).toEqual({ success: true, message: "Switched to 192.0.2.9" });
    expect(getInfoSpy).toHaveBeenCalledTimes(1);
    expect(saveAnsweredHostMock).toHaveBeenCalledWith("192.0.2.9:8080", info, { trigger: "settings" });

    getInfoSpy.mockRestore();
  });

  it("switches to the device the save left the selected one for, when another machine answered", async () => {
    const info = { product: "C64 Ultimate", hostname: "c64u-bbbbbb", unique_id: "BBBBBB" };
    const outcome = { status: "saved", host: "192.0.2.9", deviceId: "second", switchRequired: true };
    saveAnsweredHostMock.mockReturnValue(outcome);
    const getInfoSpy = vi.spyOn(C64API.prototype, "getInfo").mockResolvedValue(info as never);

    await renderOverlay();
    const result = await capturedConnectionCallbacks.current!.onSwitchDevice("192.0.2.9", 80);

    expect(result.success).toBe(true);
    expect(switchAfterHostSaveMock).toHaveBeenCalledWith(outcome, { trigger: "settings" });

    getInfoSpy.mockRestore();
  });

  it("does not report a switch as done when another connection took it over", async () => {
    const info = { product: "C64 Ultimate", hostname: "c64u-bbbbbb", unique_id: "BBBBBB" };
    saveAnsweredHostMock.mockReturnValue({
      status: "saved",
      host: "192.0.2.9",
      deviceId: "second",
      switchRequired: true,
    });
    switchAfterHostSaveMock.mockResolvedValueOnce(false);
    const getInfoSpy = vi.spyOn(C64API.prototype, "getInfo").mockResolvedValue(info as never);

    await renderOverlay();
    const result = await capturedConnectionCallbacks.current!.onSwitchDevice("192.0.2.9", 80);

    expect(result).toEqual({
      success: false,
      message: "The switch to 192.0.2.9 was replaced by another connection.",
    });

    getInfoSpy.mockRestore();
  });

  it("does not save the address of a device that did not answer", async () => {
    const getInfoSpy = vi.spyOn(C64API.prototype, "getInfo").mockRejectedValue(new Error("HTTP 503"));

    await renderOverlay();
    const result = await capturedConnectionCallbacks.current!.onSwitchDevice("192.0.2.9", 80);

    expect(result.success).toBe(false);
    expect(saveAnsweredHostMock).not.toHaveBeenCalled();

    getInfoSpy.mockRestore();
  });

  it("does not save or switch to the address when Diagnostics was closed while it was being checked", async () => {
    const info = { product: "C64 Ultimate", hostname: "c64u-5d4e12", unique_id: "5D4E12" };
    let answer: (value: unknown) => void = () => undefined;
    const getInfoSpy = vi
      .spyOn(C64API.prototype, "getInfo")
      .mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);

    await renderOverlay();
    const switching = capturedConnectionCallbacks.current!.onSwitchDevice("192.0.2.9", 80);
    act(() => capturedOnOpenChange.current!(false));
    answer(info);
    const result = await switching;

    expect(result.success).toBe(false);
    expect(saveAnsweredHostMock).not.toHaveBeenCalled();
    expect(switchAfterHostSaveMock).not.toHaveBeenCalled();

    getInfoSpy.mockRestore();
  });
});
