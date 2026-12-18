import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { NETWORK_TYPE_QUIET_MS } from "@/lib/connection/networkTypeRecovery";
import { resetNetworkSwitchScanLimitForTests } from "@/lib/connection/networkSwitchScanLimit";
import { recordNetworkStatus, resetNetworkStatusWatchForTests } from "@/lib/connection/networkStatusWatch";
import { ConnectionController } from "@/components/ConnectionController";
import { useDemoModeSearch } from "@/hooks/useDemoModeSearch";
import { closeWelcome, openWelcome, resetWelcomeSessionForTests } from "@/lib/welcome/welcomeSession";

const connectionState = {
  value: "UNKNOWN" as "UNKNOWN" | "DISCOVERING" | "REAL_CONNECTED" | "DEMO_ACTIVE" | "OFFLINE_NO_DEMO",
  lastProbeAtMs: null as number | null,
  lastProbeSucceededAtMs: null as number | null,
  lastProbeFailedAtMs: null as number | null,
};

const discoverConnectionMock = vi.fn();
const initializeConnectionManagerMock = vi.fn(async () => {});
const hasStoredPasswordFlagMock = vi.fn(() => false);
const getPasswordMock = vi.fn(async () => "");
const deviceDiscoveryState = {
  phase: "idle" as "idle" | "scanning" | "complete" | "error",
  trigger: null as "startup" | "resume" | "settings" | "manual" | null,
  candidates: [] as unknown[],
  acknowledged: false,
};

const discoverySubscribers = new Set<() => void>();
const emitDiscoveryChange = () => discoverySubscribers.forEach((listener) => listener());

const setDocumentVisibility = (hidden: boolean) => {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  });
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: hidden ? "hidden" : "visible",
  });
};

vi.mock("@/hooks/useDemoModeSearch", () => ({ useDemoModeSearch: vi.fn() }));

vi.mock("@/hooks/useConnectionState", () => ({
  useConnectionState: () => ({
    state: connectionState.value,
    lastDiscoveryTrigger: null,
    lastTransitionAtMs: 0,
    lastProbeAtMs: connectionState.lastProbeAtMs,
    lastProbeSucceededAtMs: connectionState.lastProbeSucceededAtMs,
    lastProbeFailedAtMs: connectionState.lastProbeFailedAtMs,
    lastProbeError: null,
    demoInterstitialVisible: false,
  }),
}));

vi.mock("@/lib/connection/connectionManager", () => ({
  discoverConnection: (...args: unknown[]) => discoverConnectionMock(...args),
  initializeConnectionManager: () => initializeConnectionManagerMock(),
  subscribeConnection: () => () => undefined,
  getConnectionSnapshot: () => ({
    state: connectionState.value,
    lastDiscoveryTrigger: null,
    lastTransitionAtMs: 0,
    lastProbeAtMs: connectionState.lastProbeAtMs,
    lastProbeSucceededAtMs: connectionState.lastProbeSucceededAtMs,
    lastProbeFailedAtMs: connectionState.lastProbeFailedAtMs,
    lastProbeError: null,
    demoInterstitialVisible: false,
  }),
}));

// Following the phone's network runs against the real manager in networkTransitions.test.ts.
vi.mock("@/lib/connection/networkTransitions", () => ({
  installNetworkTransitions: () => () => undefined,
}));
// Carrying a tune on to the phone is covered in remoteTuneHandover.test.ts.
const handover = vi.hoisted(() => ({ uninstall: vi.fn(), install: vi.fn() }));
vi.mock("@/lib/playback/remoteTuneHandover", () => ({
  installRemoteTuneHandover: () => {
    handover.install();
    return handover.uninstall;
  },
}));
vi.mock("@/lib/connection/simulatedDeviceContent", () => ({
  installSimulatedDeviceContentCleanup: () => () => undefined,
}));

vi.mock("@/lib/c64api", () => ({
  buildBaseUrlFromDeviceHost: (host?: string) => `http://${host ?? "c64u"}`,
  resolveDeviceHostFromStorage: () => "c64u",
}));

vi.mock("@/lib/config/appSettings", () => ({
  APP_SETTINGS_KEYS: {
    BACKGROUND_REDISCOVERY_INTERVAL_MS_KEY: "c64commander:background_rediscovery_interval_ms",
  },
  loadBackgroundRediscoveryIntervalMs: () => 60_000,
}));

vi.mock("@/lib/secureStorage", () => ({
  getPassword: () => getPasswordMock(),
  hasStoredPasswordFlag: () => hasStoredPasswordFlagMock(),
}));

vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  getDeviceDiscoveryState: () => deviceDiscoveryState,
  subscribeDeviceDiscovery: (listener: () => void) => {
    discoverySubscribers.add(listener);
    return () => discoverySubscribers.delete(listener);
  },
}));

describe("ConnectionController", () => {
  beforeEach(() => {
    resetNetworkStatusWatchForTests();
    resetNetworkSwitchScanLimitForTests();
    connectionState.value = "UNKNOWN";
    connectionState.lastProbeAtMs = null;
    connectionState.lastProbeSucceededAtMs = null;
    connectionState.lastProbeFailedAtMs = null;
    discoverConnectionMock.mockReset();
    discoverConnectionMock.mockResolvedValue(undefined);
    initializeConnectionManagerMock.mockReset();
    initializeConnectionManagerMock.mockResolvedValue(undefined);
    hasStoredPasswordFlagMock.mockReset();
    hasStoredPasswordFlagMock.mockReturnValue(false);
    getPasswordMock.mockReset();
    getPasswordMock.mockResolvedValue("");
    deviceDiscoveryState.phase = "idle";
    deviceDiscoveryState.trigger = null;
    deviceDiscoveryState.candidates = [];
    deviceDiscoveryState.acknowledged = false;
    discoverySubscribers.clear();
    setDocumentVisibility(false);
  });

  it("does not let the Demo Mode search run while the wizard is open", () => {
    connectionState.value = "DEMO_ACTIVE";
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ConnectionController />
      </QueryClientProvider>,
    );
    const { mayRun } = vi.mocked(useDemoModeSearch).mock.lastCall![1];

    expect(mayRun()).toBe(true);
    openWelcome({ mode: "manual" });
    expect(mayRun()).toBe(false);
    closeWelcome();
    expect(mayRun()).toBe(true);
    resetWelcomeSessionForTests();
  });

  it("installs the handover to the phone once its module has loaded, and removes it on unmount", async () => {
    handover.install.mockClear();
    handover.uninstall.mockClear();
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <ConnectionController />
      </QueryClientProvider>,
    );

    await vi.waitFor(() => expect(handover.install).toHaveBeenCalledTimes(1));
    view.unmount();

    expect(handover.uninstall).toHaveBeenCalledTimes(1);
  });

  it("invalidates only on meaningful connection transitions", async () => {
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const view = render(
      <QueryClientProvider client={queryClient}>
        <ConnectionController />
      </QueryClientProvider>,
    );

    expect(invalidateSpy).not.toHaveBeenCalled();

    connectionState.value = "REAL_CONNECTED";
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <ConnectionController />
      </QueryClientProvider>,
    );

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["c64-info"] });

    const callCountAfterConnect = invalidateSpy.mock.calls.length;

    connectionState.value = "REAL_CONNECTED";
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <ConnectionController />
      </QueryClientProvider>,
    );
    expect(invalidateSpy.mock.calls.length).toBe(callCountAfterConnect);

    connectionState.value = "DISCOVERING";
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <ConnectionController />
      </QueryClientProvider>,
    );

    expect(invalidateSpy.mock.calls.length).toBe(callCountAfterConnect + 1);
    expect(invalidateSpy).toHaveBeenLastCalledWith({ queryKey: ["c64-info"] });
  });

  it("stops background rediscovery scheduling after leaving demo state", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "DEMO_ACTIVE";
      const queryClient = new QueryClient();

      const view = render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      await vi.advanceTimersByTimeAsync(60_000);

      connectionState.value = "REAL_CONNECTED";
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      discoverConnectionMock.mockClear();

      await vi.advanceTimersByTimeAsync(180_000);

      expect(discoverConnectionMock).not.toHaveBeenCalledWith("background");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not schedule background rediscovery while automatic discovery results await user selection", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "OFFLINE_NO_DEMO";
      deviceDiscoveryState.phase = "complete";
      deviceDiscoveryState.trigger = "startup";
      deviceDiscoveryState.candidates = [{ id: "id:38c1ba" }];
      const queryClient = new QueryClient();

      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      discoverConnectionMock.mockClear();
      await vi.advanceTimersByTimeAsync(120_000);

      expect(discoverConnectionMock).not.toHaveBeenCalledWith("background");
    } finally {
      vi.useRealTimers();
    }
  });

  it("resumes background rediscovery once the awaiting-selection results are acknowledged (HARD19-028)", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "OFFLINE_NO_DEMO";
      deviceDiscoveryState.phase = "complete";
      deviceDiscoveryState.trigger = "startup";
      deviceDiscoveryState.candidates = [{ id: "id:38c1ba" }];
      deviceDiscoveryState.acknowledged = false;
      const queryClient = new QueryClient();

      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      // While results await selection the background probe stays suspended.
      discoverConnectionMock.mockClear();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(discoverConnectionMock).not.toHaveBeenCalledWith("background");

      // User dismisses the picker: the shared store acknowledges the results and
      // notifies subscribers. Background rediscovery must resume without any
      // further user action.
      discoverConnectionMock.mockClear();
      await act(async () => {
        deviceDiscoveryState.acknowledged = true;
        emitDiscoveryChange();
      });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(discoverConnectionMock).toHaveBeenCalledWith("background");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not bump the background schedule on unrelated discovery store emits (HARD19-028 value-equality bail)", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "OFFLINE_NO_DEMO";
      deviceDiscoveryState.phase = "complete";
      deviceDiscoveryState.trigger = "startup";
      deviceDiscoveryState.candidates = [{ id: "id:38c1ba" }];
      deviceDiscoveryState.acknowledged = false;
      const queryClient = new QueryClient();

      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      discoverConnectionMock.mockClear();
      // An emit that does NOT open the gate (still awaiting selection) must not
      // re-arm the probe — guards against a setState-per-emit loop.
      await act(async () => {
        emitDiscoveryChange();
      });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(discoverConnectionMock).not.toHaveBeenCalledWith("background");
    } finally {
      vi.useRealTimers();
    }
  });

  it("triggers settings rediscovery only when connection settings actually change", async () => {
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <ConnectionController />
      </QueryClientProvider>,
    );

    discoverConnectionMock.mockClear();

    window.dispatchEvent(
      new CustomEvent("c64u-connection-change", {
        detail: { baseUrl: "http://c64u", password: "", deviceHost: "c64u" },
      }),
    );
    expect(discoverConnectionMock).not.toHaveBeenCalledWith("settings");

    window.dispatchEvent(
      new CustomEvent("c64u-connection-change", {
        detail: {
          baseUrl: "http://new-host",
          password: "pw",
          deviceHost: "new-host",
        },
      }),
    );

    expect(discoverConnectionMock).toHaveBeenCalledWith("settings");
  });

  it("ignores a runtime re-route, which is the app moving its own target rather than a settings edit", async () => {
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <ConnectionController />
      </QueryClientProvider>,
    );

    discoverConnectionMock.mockClear();

    // Entering Demo Mode re-routes the API to the loopback mock. Treating that as a settings edit
    // rediscovered against the still-stored real host, cleared the user's Demo Mode pin and
    // connected straight back to the device they had just chosen to step away from.
    window.dispatchEvent(
      new CustomEvent("c64u-connection-change", {
        detail: {
          baseUrl: "http://127.0.0.1:41234",
          password: "",
          deviceHost: "127.0.0.1:41234",
          mode: "runtime",
        },
      }),
    );

    expect(discoverConnectionMock).not.toHaveBeenCalledWith("settings");
  });

  it("reschedules background probes when app setting update event is emitted", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "DEMO_ACTIVE";
      const queryClient = new QueryClient();

      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      discoverConnectionMock.mockClear();
      window.dispatchEvent(
        new CustomEvent("c64u-app-settings-updated", {
          detail: { key: "c64commander:background_rediscovery_interval_ms" },
        }),
      );

      await vi.advanceTimersByTimeAsync(60_000);
      expect(discoverConnectionMock).toHaveBeenCalledWith("background");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not schedule background rediscovery while the app is hidden", async () => {
    vi.useFakeTimers();
    try {
      setDocumentVisibility(true);
      connectionState.value = "DEMO_ACTIVE";
      const queryClient = new QueryClient();

      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      discoverConnectionMock.mockClear();
      await vi.advanceTimersByTimeAsync(120_000);

      expect(discoverConnectionMock).not.toHaveBeenCalledWith("background");
    } finally {
      vi.useRealTimers();
      setDocumentVisibility(false);
    }
  });

  it("cancels a scheduled background rediscovery timer when the app becomes hidden", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "DEMO_ACTIVE";
      const queryClient = new QueryClient();

      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      discoverConnectionMock.mockClear();
      setDocumentVisibility(true);
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(120_000);

      expect(discoverConnectionMock).not.toHaveBeenCalledWith("background");
    } finally {
      vi.useRealTimers();
      setDocumentVisibility(false);
    }
  });

  it("re-arms one rate-limited background rediscovery probe when the app becomes visible", async () => {
    vi.useFakeTimers();
    try {
      setDocumentVisibility(true);
      connectionState.value = "DEMO_ACTIVE";
      const queryClient = new QueryClient();

      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      await Promise.resolve();
      await Promise.resolve();
      discoverConnectionMock.mockClear();
      setDocumentVisibility(false);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });

      await vi.advanceTimersByTimeAsync(59_999);
      expect(discoverConnectionMock).not.toHaveBeenCalledWith("background");

      await vi.advanceTimersByTimeAsync(1);
      expect(discoverConnectionMock.mock.calls.filter((call) => call[0] === "background")).toHaveLength(1);
      expect(discoverConnectionMock).toHaveBeenCalledWith("background");
    } finally {
      vi.useRealTimers();
      setDocumentVisibility(false);
    }
  });

  it("primes settings baseline with stored password and avoids false-positive rediscovery", async () => {
    hasStoredPasswordFlagMock.mockReturnValue(true);
    getPasswordMock.mockResolvedValue("pw");
    const queryClient = new QueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <ConnectionController />
      </QueryClientProvider>,
    );

    await Promise.resolve();
    await Promise.resolve();
    discoverConnectionMock.mockClear();

    window.dispatchEvent(
      new CustomEvent("c64u-connection-change", {
        detail: { baseUrl: "http://c64u", password: "pw", deviceHost: "c64u" },
      }),
    );

    expect(discoverConnectionMock).not.toHaveBeenCalledWith("settings");
  });

  it("skips background scheduling when test probes disable rediscovery", async () => {
    vi.useFakeTimers();
    const windowWithProbeGate = window as Window & {
      __c64uAllowBackgroundRediscovery?: boolean;
    };
    const previousAllow = windowWithProbeGate.__c64uAllowBackgroundRediscovery;
    vi.stubEnv("VITE_ENABLE_TEST_PROBES", "1");

    try {
      windowWithProbeGate.__c64uAllowBackgroundRediscovery = false;
      connectionState.value = "DEMO_ACTIVE";

      const queryClient = new QueryClient();
      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      discoverConnectionMock.mockClear();
      await vi.advanceTimersByTimeAsync(120_000);

      const triggers = discoverConnectionMock.mock.calls.map((call) => call[0]);
      expect(triggers).not.toContain("background");
    } finally {
      vi.unstubAllEnvs();
      windowWithProbeGate.__c64uAllowBackgroundRediscovery = previousAllow;
      vi.useRealTimers();
    }
  });

  it("preserves the last known state on visibility resume without immediate rediscovery", async () => {
    const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => false,
    });

    try {
      connectionState.value = "REAL_CONNECTED";
      connectionState.lastProbeAtMs = Date.now() - 120_000;
      connectionState.lastProbeSucceededAtMs = connectionState.lastProbeAtMs;

      const queryClient = new QueryClient();
      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      discoverConnectionMock.mockClear();
      document.dispatchEvent(new Event("visibilitychange"));

      expect(discoverConnectionMock).not.toHaveBeenCalledWith("resume");
      expect(connectionState.value).toBe("REAL_CONNECTED");
    } finally {
      if (originalHidden) {
        Object.defineProperty(document, "hidden", originalHidden);
      }
    }
  });

  it("aborts scheduled timer callback when rediscovery gate closes before callback executes", async () => {
    vi.useFakeTimers();
    const windowWithProbeGate = window as Window & {
      __c64uAllowBackgroundRediscovery?: boolean;
    };
    const previousAllow = windowWithProbeGate.__c64uAllowBackgroundRediscovery;
    vi.stubEnv("VITE_ENABLE_TEST_PROBES", "1");

    const callbacks: Array<() => void> = [];
    const setTimeoutSpy = vi.spyOn(window, "setTimeout").mockImplementation(((cb: TimerHandler) => {
      callbacks.push(cb as () => void);
      return callbacks.length as unknown as number;
    }) as typeof window.setTimeout);
    const clearTimeoutSpy = vi.spyOn(window, "clearTimeout").mockImplementation(() => undefined);

    try {
      windowWithProbeGate.__c64uAllowBackgroundRediscovery = true;
      connectionState.value = "DEMO_ACTIVE";
      const queryClient = new QueryClient();

      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      discoverConnectionMock.mockClear();
      expect(callbacks.length).toBeGreaterThan(0);

      windowWithProbeGate.__c64uAllowBackgroundRediscovery = false;
      callbacks[0]();

      expect(discoverConnectionMock).not.toHaveBeenCalledWith("background");
      expect(clearTimeoutSpy).toHaveBeenCalled();
    } finally {
      setTimeoutSpy.mockRestore();
      clearTimeoutSpy.mockRestore();
      vi.unstubAllEnvs();
      windowWithProbeGate.__c64uAllowBackgroundRediscovery = previousAllow;
      vi.useRealTimers();
    }
  });

  it("aborts scheduled timer callback when the app becomes hidden before callback executes", async () => {
    vi.useFakeTimers();
    const callbacks: Array<() => void> = [];
    const setTimeoutSpy = vi.spyOn(window, "setTimeout").mockImplementation(((cb: TimerHandler) => {
      callbacks.push(cb as () => void);
      return callbacks.length as unknown as number;
    }) as typeof window.setTimeout);
    const clearTimeoutSpy = vi.spyOn(window, "clearTimeout").mockImplementation(() => undefined);

    try {
      connectionState.value = "DEMO_ACTIVE";
      const queryClient = new QueryClient();
      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      discoverConnectionMock.mockClear();
      expect(callbacks.length).toBeGreaterThan(0);

      setDocumentVisibility(true);
      callbacks[0]();

      expect(discoverConnectionMock).not.toHaveBeenCalledWith("background");
      expect(clearTimeoutSpy).toHaveBeenCalled();
    } finally {
      setTimeoutSpy.mockRestore();
      clearTimeoutSpy.mockRestore();
      setDocumentVisibility(false);
      vi.useRealTimers();
    }
  });

  it("runs resume recovery when a long-hidden offline app returns to the foreground (HARD16-002)", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "OFFLINE_NO_DEMO";
      const queryClient = new QueryClient();
      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      setDocumentVisibility(true);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await vi.advanceTimersByTimeAsync(31_000);
      discoverConnectionMock.mockClear();

      setDocumentVisibility(false);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });

      expect(discoverConnectionMock).toHaveBeenCalledWith("resume");
      expect(discoverConnectionMock).not.toHaveBeenCalledWith("background");
    } finally {
      vi.useRealTimers();
      setDocumentVisibility(false);
    }
  });

  it("does not run resume recovery for a short blur/focus flip (HARD16-002)", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "OFFLINE_NO_DEMO";
      const queryClient = new QueryClient();
      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      setDocumentVisibility(true);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await vi.advanceTimersByTimeAsync(5_000);
      discoverConnectionMock.mockClear();

      setDocumentVisibility(false);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });

      expect(discoverConnectionMock).not.toHaveBeenCalledWith("resume");
    } finally {
      vi.useRealTimers();
      setDocumentVisibility(false);
    }
  });

  it("does not run resume recovery when a long-hidden app is connected (HARD16-002)", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "REAL_CONNECTED";
      const queryClient = new QueryClient();
      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      setDocumentVisibility(true);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await vi.advanceTimersByTimeAsync(120_000);
      discoverConnectionMock.mockClear();

      setDocumentVisibility(false);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });

      expect(discoverConnectionMock).not.toHaveBeenCalledWith("resume");
    } finally {
      vi.useRealTimers();
      setDocumentVisibility(false);
    }
  });

  // HARD18-007: a plain background probe only ever re-checks the same
  // stored host, so a device that changed IP (e.g. DHCP re-assignment after
  // the firmware-wedge power-cycle) stranded the app offline forever. After
  // enough consecutive background failures, escalate once to the "resume"
  // trigger's saved-device sweep + LAN scan instead of looping the same
  // doomed probe indefinitely.
  it("HARD18-007: escalates to resume-triggered discovery after enough consecutive background failures", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "OFFLINE_NO_DEMO";
      let failedAtMs = 1_000;
      discoverConnectionMock.mockImplementation(async (trigger: string) => {
        if (trigger === "background") {
          failedAtMs += 1;
          connectionState.lastProbeFailedAtMs = failedAtMs;
        }
      });
      const queryClient = new QueryClient();
      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      discoverConnectionMock.mockClear();

      // Three consecutive background failures (60s, then 120s, then 240s
      // backoff between them) crosses the escalation threshold.
      await vi.advanceTimersByTimeAsync(60_000 + 120_000 + 240_000);

      const triggers = discoverConnectionMock.mock.calls.map((call) => call[0]);
      expect(triggers.filter((trigger) => trigger === "background").length).toBeGreaterThanOrEqual(3);
      expect(triggers).toContain("resume");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not re-escalate on every subsequent background failure once already escalated this streak", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "OFFLINE_NO_DEMO";
      let failedAtMs = 1_000;
      discoverConnectionMock.mockImplementation(async (trigger: string) => {
        if (trigger === "background") {
          failedAtMs += 1;
          connectionState.lastProbeFailedAtMs = failedAtMs;
        }
      });
      const queryClient = new QueryClient();
      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      // Drain past the escalation point (3 failures), then clear: the failures in the next four minutes stay
      // inside the first five-minute gap between sweeps, so none of them escalates again. The probe delay is
      // capped at 60 s, so the third failure and the escalation land at three minutes.
      await vi.advanceTimersByTimeAsync(3 * 60_000);
      expect(discoverConnectionMock.mock.calls.map((call) => call[0])).toContain("resume");
      discoverConnectionMock.mockClear();

      await vi.advanceTimersByTimeAsync(4 * 60_000);

      const triggers = discoverConnectionMock.mock.calls.map((call) => call[0]);
      expect(triggers).toContain("background");
      expect(triggers).not.toContain("resume");
    } finally {
      vi.useRealTimers();
    }
  });

  // R4-4: the sweep itself moves the state OFFLINE_NO_DEMO -> DISCOVERING -> OFFLINE_NO_DEMO. That re-ran the
  // scheduling effect, which reset the escalation guard, so a 516-host scan ran about once a minute while offline.
  const renderWithSweepStateChanges = () => {
    const queryClient = new QueryClient();
    const tree = () => (
      <QueryClientProvider client={queryClient}>
        <ConnectionController />
      </QueryClientProvider>
    );
    const view = render(tree());
    let failedAtMs = 1_000;
    discoverConnectionMock.mockImplementation(async (trigger: string) => {
      if (trigger === "background") {
        failedAtMs += 1;
        connectionState.lastProbeFailedAtMs = failedAtMs;
      }
      if (trigger === "resume") {
        connectionState.value = "DISCOVERING";
        view.rerender(tree());
        await Promise.resolve();
        connectionState.value = "OFFLINE_NO_DEMO";
        view.rerender(tree());
      }
    });
    return { rerender: () => view.rerender(tree()) };
  };

  it("R4-4: spaces repeated offline sweeps further apart instead of restarting them after each sweep", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "OFFLINE_NO_DEMO";
      const sweepsAtMs: number[] = [];
      const startMs = Date.now();
      renderWithSweepStateChanges();
      const scheduled = discoverConnectionMock.getMockImplementation()!;
      discoverConnectionMock.mockImplementation(async (trigger: string) => {
        if (trigger === "resume") sweepsAtMs.push(Date.now() - startMs);
        return scheduled(trigger);
      });

      await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);

      expect(sweepsAtMs.length).toBeGreaterThanOrEqual(2);
      expect(sweepsAtMs.length).toBeLessThanOrEqual(7);
      const gapsMs = sweepsAtMs.slice(1).map((at, index) => at - sweepsAtMs[index]!);
      expect(gapsMs[0]).toBeGreaterThanOrEqual(5 * 60_000);
      gapsMs.slice(1).forEach((gap, index) => expect(gap).toBeGreaterThanOrEqual(gapsMs[index]!));
      expect(gapsMs.every((gap) => gap <= 31 * 60_000)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts the offline sweeps over when the phone switches from mobile data to Wi-Fi", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "OFFLINE_NO_DEMO";
      recordNetworkStatus({ online: true, supported: true, transport: "cellular" });
      renderWithSweepStateChanges();
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      const resumeCalls = () => discoverConnectionMock.mock.calls.filter(([trigger]) => trigger === "resume").length;
      expect(resumeCalls()).toBe(1);

      recordNetworkStatus({ online: true, supported: true, transport: "wifi" });
      await vi.advanceTimersByTimeAsync(NETWORK_TYPE_QUIET_MS + 10);
      expect(resumeCalls()).toBe(2);
      await vi.advanceTimersByTimeAsync(3.5 * 60_000);
      expect(resumeCalls()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles a network switch that arrived while the wizard was open once the wizard closes", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "OFFLINE_NO_DEMO";
      recordNetworkStatus({ online: true, supported: true, transport: "cellular" });
      renderWithSweepStateChanges();
      await vi.advanceTimersByTimeAsync(10);
      const resumeCalls = () => discoverConnectionMock.mock.calls.filter(([trigger]) => trigger === "resume").length;
      const before = resumeCalls();

      openWelcome({ mode: "manual" });
      recordNetworkStatus({ online: true, supported: true, transport: "wifi" });
      await vi.advanceTimersByTimeAsync(NETWORK_TYPE_QUIET_MS + 10);
      expect(resumeCalls()).toBe(before);

      closeWelcome();
      await vi.advanceTimersByTimeAsync(NETWORK_TYPE_QUIET_MS + 10);
      expect(resumeCalls()).toBe(before + 1);
    } finally {
      resetWelcomeSessionForTests();
      vi.useRealTimers();
    }
  });

  it("leaves a picker that is open alone on a network switch and searches once the results are dealt with", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "OFFLINE_NO_DEMO";
      recordNetworkStatus({ online: true, supported: true, transport: "cellular" });
      deviceDiscoveryState.phase = "complete";
      deviceDiscoveryState.trigger = "startup";
      deviceDiscoveryState.candidates = [{ id: "found" }];
      renderWithSweepStateChanges();
      await vi.advanceTimersByTimeAsync(10);
      const resumeCalls = () => discoverConnectionMock.mock.calls.filter(([trigger]) => trigger === "resume").length;
      const before = resumeCalls();

      recordNetworkStatus({ online: true, supported: true, transport: "wifi" });
      await vi.advanceTimersByTimeAsync(NETWORK_TYPE_QUIET_MS + 10);
      expect(resumeCalls()).toBe(before);

      deviceDiscoveryState.acknowledged = true;
      act(() => emitDiscoveryChange());
      await vi.advanceTimersByTimeAsync(NETWORK_TYPE_QUIET_MS + 10);
      expect(resumeCalls()).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("R4-4: starts the sweep backoff over once the device has been reached", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "OFFLINE_NO_DEMO";
      const view = renderWithSweepStateChanges();
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(discoverConnectionMock.mock.calls.filter(([trigger]) => trigger === "resume")).toHaveLength(1);

      connectionState.value = "REAL_CONNECTED";
      view.rerender();
      connectionState.value = "OFFLINE_NO_DEMO";
      view.rerender();
      discoverConnectionMock.mockClear();
      await vi.advanceTimersByTimeAsync(4 * 60_000);

      expect(discoverConnectionMock.mock.calls.filter(([trigger]) => trigger === "resume")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not reschedule after background rediscovery when the app becomes hidden during the probe", async () => {
    vi.useFakeTimers();
    try {
      connectionState.value = "DEMO_ACTIVE";
      discoverConnectionMock.mockImplementation(async (trigger: string) => {
        if (trigger === "background") {
          setDocumentVisibility(true);
        }
      });
      const queryClient = new QueryClient();
      render(
        <QueryClientProvider client={queryClient}>
          <ConnectionController />
        </QueryClientProvider>,
      );

      discoverConnectionMock.mockClear();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(discoverConnectionMock).toHaveBeenCalledWith("background");
      discoverConnectionMock.mockClear();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(discoverConnectionMock).not.toHaveBeenCalledWith("background");
    } finally {
      setDocumentVisibility(false);
      vi.useRealTimers();
    }
  });
});
