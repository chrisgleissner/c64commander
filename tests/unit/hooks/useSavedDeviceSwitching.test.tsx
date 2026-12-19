/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockVerifyCurrentConnectionTarget,
  mockSetStoredFtpPort,
  mockSetStoredTelnetPort,
  mockInvalidateForSavedDeviceSwitch,
  mockGetPasswordForDevice,
  mockResetInteractionState,
  mockResetMachineExecution,
  mockAddLog,
  mockClearToastsOnDeviceSwitch,
  mockSetSavedDeviceSwitchProbeWindow,
  mockIsBackgroundExecutionActive,
  mockStopBackgroundExecution,
  mockSetDueAtMs,
  mockToast,
} = vi.hoisted(() => ({
  mockVerifyCurrentConnectionTarget: vi.fn(),
  mockSetStoredFtpPort: vi.fn(),
  mockSetStoredTelnetPort: vi.fn(),
  mockInvalidateForSavedDeviceSwitch: vi.fn(),
  mockGetPasswordForDevice: vi.fn(),
  mockResetInteractionState: vi.fn(),
  mockResetMachineExecution: vi.fn(),
  mockAddLog: vi.fn(),
  mockClearToastsOnDeviceSwitch: vi.fn(),
  mockSetSavedDeviceSwitchProbeWindow: vi.fn(),
  mockIsBackgroundExecutionActive: vi.fn(() => false),
  mockStopBackgroundExecution: vi.fn().mockResolvedValue(undefined),
  mockSetDueAtMs: vi.fn().mockResolvedValue(undefined),
  mockToast: vi.fn(),
}));

vi.mock("@/lib/connection/connectionManager", () => ({
  getConnectionSnapshot: () => ({ deviceInfo: null }),
  verifyCurrentConnectionTarget: mockVerifyCurrentConnectionTarget,
  setSavedDeviceSwitchProbeWindow: mockSetSavedDeviceSwitchProbeWindow,
}));

vi.mock("@/lib/ftp/ftpConfig", () => ({
  setStoredFtpPort: mockSetStoredFtpPort,
}));

vi.mock("@/lib/telnet/telnetConfig", () => ({
  setStoredTelnetPort: mockSetStoredTelnetPort,
}));

vi.mock("@/lib/deviceInteraction/deviceInteractionManager", () => ({
  resetInteractionState: mockResetInteractionState,
}));

vi.mock("@/lib/deviceInteraction/machineExecutionStore", () => ({
  resetMachineExecution: mockResetMachineExecution,
}));

vi.mock("@/lib/logging", () => ({
  addLog: mockAddLog,
}));

const { mockAvMirror } = vi.hoisted(() => ({
  mockAvMirror: {
    videoLive: false,
    audioLive: false,
    anyFeedFailed: false,
    stopAll: vi.fn().mockResolvedValue(undefined),
    startVideo: vi.fn().mockResolvedValue(undefined),
    startAudio: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/lib/playback/activePlaybackSession", () => ({
  // The switch stops whatever is playing before retargeting; these tests are
  // about the switch ordering, not about playback.
  hasActivePlaybackToStop: vi.fn().mockReturnValue(false),
  stopActivePlaybackBeforeDeviceSwitch: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/streams/avMirrorSession", () => ({ avMirrorSession: mockAvMirror }));

vi.mock("@/lib/uiErrors", async () => {
  const actual = await vi.importActual<typeof import("@/lib/uiErrors")>("@/lib/uiErrors");
  return {
    ...actual,
    clearToastsOnDeviceSwitch: mockClearToastsOnDeviceSwitch,
  };
});

vi.mock("@/lib/query/c64QueryInvalidation", async () => {
  const actual = await vi.importActual<typeof import("@/lib/query/c64QueryInvalidation")>(
    "@/lib/query/c64QueryInvalidation",
  );
  return {
    ...actual,
    invalidateForSavedDeviceSwitch: mockInvalidateForSavedDeviceSwitch,
  };
});

vi.mock("@/lib/secureStorage", async () => {
  const actual = await vi.importActual<typeof import("@/lib/secureStorage")>("@/lib/secureStorage");
  return {
    ...actual,
    getPasswordForDevice: mockGetPasswordForDevice,
  };
});

vi.mock("@/lib/native/backgroundExecutionManager", () => ({
  isBackgroundExecutionActive: mockIsBackgroundExecutionActive,
  stopBackgroundExecution: mockStopBackgroundExecution,
}));

vi.mock("@/lib/native/backgroundExecution", () => ({
  BackgroundExecution: { setDueAtMs: mockSetDueAtMs },
}));

vi.mock("@/hooks/use-toast", () => ({
  toast: mockToast,
}));

const createDeferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const createWrapper = (initialPathname = "/play") => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[initialPathname]}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </MemoryRouter>
  );
};

const createWrapperWithQueryClient = (queryClient: QueryClient, initialPathname = "/play") => {
  return ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[initialPathname]}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </MemoryRouter>
  );
};

describe("useSavedDeviceSwitching", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    vi.clearAllMocks();
    mockAvMirror.videoLive = false;
    mockAvMirror.audioLive = false;
    mockAvMirror.anyFeedFailed = false;
  });

  it("updates local selection immediately, then persists verified identity and route invalidation on success", async () => {
    const store = await import("@/lib/savedDevices/store");
    const metrics = await import("@/lib/savedDevices/savedDeviceSwitchMetrics");
    const traceContext = await import("@/lib/tracing/traceContext");
    metrics.clearSavedDeviceSwitchMetrics();
    const c64api = await import("@/lib/c64api");
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office U64",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      lastKnownProduct: "U64E",
      lastKnownHostname: "backup-lab",
      lastKnownUniqueId: "UID-BACKUP",
      hasPassword: true,
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const verification = createDeferred<{
      ok: boolean;
      deviceInfo: { product: string; hostname: string; unique_id: string };
    }>();
    mockGetPasswordForDevice.mockResolvedValueOnce("super-secret");
    mockVerifyCurrentConnectionTarget.mockReturnValueOnce(verification.promise);
    traceContext.setTraceDeviceAttributionContext({
      savedDeviceId: initialDeviceId,
      savedDeviceNameSnapshot: "Office C64U",
      savedDeviceHostSnapshot: "c64u",
      verifiedUniqueId: "UID-C64U",
      verifiedHostname: "c64u",
      verifiedProduct: "C64U",
    });

    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/play"),
    });

    let switchPromise!: Promise<unknown>;
    await act(async () => {
      switchPromise = result.current("device-backup");
      // HARD12-003: selection now follows the password read (the only fallible
      // step before any mutation), so let that microtask settle before the
      // deferred verification blocks, making the post-selection state observable.
      await Promise.resolve();
    });

    expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe("device-backup");
    expect(traceContext.getTraceContextSnapshot().device).toMatchObject({
      savedDeviceId: "device-backup",
      savedDeviceNameSnapshot: "Backup Lab",
      savedDeviceHostSnapshot: "backup-c64",
      verifiedUniqueId: null,
      verifiedHostname: null,
      verifiedProduct: null,
    });
    expect(store.getSavedDeviceSwitchStatus("device-backup")).toBe("verifying");
    expect(mockSetStoredFtpPort).toHaveBeenCalledWith(2021);
    expect(mockSetStoredTelnetPort).toHaveBeenCalledWith(2323);
    expect(mockResetInteractionState).toHaveBeenCalledWith("saved-device-switch");
    // HARD12-020: the shared machine pause/resume state must not carry device
    // A's pause state onto device B — reset it on every switch regardless of
    // which page (Play or Home) happens to be mounted.
    expect(mockResetMachineExecution).toHaveBeenCalled();
    expect(mockGetPasswordForDevice).toHaveBeenCalledWith("device-backup");
    expect(c64api.getC64APIConfigSnapshot()).toMatchObject({
      baseUrl: "http://backup-c64:8080",
      deviceHost: "backup-c64:8080",
    });

    verification.resolve({
      ok: true,
      deviceInfo: {
        product: "U64E",
        hostname: "backup-lab",
        unique_id: "UID-BACKUP",
      },
    });

    await act(async () => {
      await switchPromise;
    });

    expect(store.getSavedDeviceSwitchStatus("device-backup")).toBe("connected");
    expect(store.getSavedDevicesSnapshot().verifiedByDeviceId["device-backup"]).toMatchObject({
      product: "U64E",
      hostname: "backup-lab",
      uniqueId: "UID-BACKUP",
    });
    expect(store.getSavedDevicesSnapshot().summaries["device-backup"]?.lastResolvedAddress).toBeNull();
    expect(mockInvalidateForSavedDeviceSwitch).toHaveBeenCalledWith(expect.any(QueryClient));

    expect(metrics.getSavedDeviceSwitchMetricsSnapshot().attempts[0]).toMatchObject({
      fromDeviceId: initialDeviceId,
      toDeviceId: "device-backup",
      routePath: "/play",
      outcome: "success",
      verificationOk: true,
    });
  });

  it("uses the password it was given instead of reading the stored one, so a failing secure store cannot stop it", async () => {
    const store = await import("@/lib/savedDevices/store");
    store.addSavedDevice({
      id: "device-new",
      name: "New",
      host: "192.0.2.61",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: true,
    });
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "C64 Ultimate", unique_id: "UID-NEW" },
    });
    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/play") });

    await act(async () => {
      await result.current("device-new", { password: "given" });
    });

    expect(mockGetPasswordForDevice).not.toHaveBeenCalled();
    expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledWith(expect.objectContaining({ password: "given" }));
  });

  it("gives up on a stored password that is never read, so the next switch is not stuck behind it", async () => {
    vi.useFakeTimers();
    try {
      const store = await import("@/lib/savedDevices/store");
      store.addSavedDevice({
        id: "device-stuck",
        name: "Stuck",
        host: "192.0.2.62",
        httpPort: 80,
        ftpPort: 21,
        telnetPort: 23,
        hasPassword: true,
      });
      mockGetPasswordForDevice.mockReturnValueOnce(new Promise<string>(() => undefined));
      const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
      const { result } = renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/play") });
      let failure: unknown = null;

      await act(async () => {
        const switching = result.current("device-stuck").catch((error: unknown) => (failure = error));
        await vi.advanceTimersByTimeAsync(8_001);
        await switching;
      });

      expect((failure as Error).message).toContain("Reading the saved password");
      expect(mockVerifyCurrentConnectionTarget).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects an unknown saved-device switch without mutating connection state", async () => {
    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/settings"),
    });

    await expect(result.current("missing-device")).rejects.toThrow("Unknown saved device: missing-device");
    expect(mockSetStoredFtpPort).not.toHaveBeenCalled();
    expect(mockVerifyCurrentConnectionTarget).not.toHaveBeenCalled();
  });

  it("aborts before mutating selection or API config when the password read rejects (HARD12-003)", async () => {
    const store = await import("@/lib/savedDevices/store");
    const c64api = await import("@/lib/c64api");
    const metrics = await import("@/lib/savedDevices/savedDeviceSwitchMetrics");
    metrics.clearSavedDeviceSwitchMetrics();
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office U64",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-protected",
      name: "Protected Lab",
      host: "protected-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: true,
    });

    mockGetPasswordForDevice.mockRejectedValueOnce(new Error("SecureStorage unavailable"));
    const before = c64api.getC64APIConfigSnapshot();

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/play"),
    });

    await expect(result.current("device-protected")).rejects.toThrow("SecureStorage unavailable");

    // Nothing half-applied: selection, ports, verification, and the runtime API
    // config all still describe the previous device — never "selected=new /
    // API=old".
    expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe(initialDeviceId);
    expect(store.getSavedDeviceSwitchStatus("device-protected")).not.toBe("verifying");
    expect(mockSetStoredFtpPort).not.toHaveBeenCalledWith(2021);
    expect(mockSetStoredTelnetPort).not.toHaveBeenCalledWith(2323);
    expect(mockVerifyCurrentConnectionTarget).not.toHaveBeenCalled();
    expect(c64api.getC64APIConfigSnapshot()).toMatchObject({
      baseUrl: before.baseUrl,
      deviceHost: before.deviceHost,
    });
    expect(mockClearToastsOnDeviceSwitch).not.toHaveBeenCalled();
    // The switch aborted before an attempt metric was opened.
    expect(metrics.getSavedDeviceSwitchMetricsSnapshot().attempts).toHaveLength(0);
  });

  it("awaits a registered active-input release before retargeting the API config (HARD13-001 residual E1)", async () => {
    const store = await import("@/lib/savedDevices/store");
    const c64api = await import("@/lib/c64api");
    const activeInputRelease = await import("@/lib/remoteInput/activeInputRelease");
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office U64",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "U64E", hostname: "backup-lab", unique_id: "UID-BACKUP" },
    });

    const before = c64api.getC64APIConfigSnapshot();
    const releaseDeferred = createDeferred<void>();
    const releaseSpy = vi.fn(() => releaseDeferred.promise);
    activeInputRelease.registerActiveInputRelease(releaseSpy);

    try {
      const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
      const { result } = renderHook(() => useSavedDeviceSwitching(), {
        wrapper: createWrapper("/play"),
      });

      let switchPromise!: Promise<unknown>;
      act(() => {
        switchPromise = result.current("device-backup");
      });

      expect(releaseSpy).toHaveBeenCalledTimes(1);
      // The API config must still target the OLD device while the release
      // to the old device is still in flight - the switch must not retarget
      // ahead of it.
      expect(c64api.getC64APIConfigSnapshot()).toMatchObject({ deviceHost: before.deviceHost });

      releaseDeferred.resolve();
      await act(async () => {
        await switchPromise;
      });

      expect(c64api.getC64APIConfigSnapshot()).toMatchObject({ deviceHost: "backup-c64:8080" });
    } finally {
      activeInputRelease.unregisterActiveInputRelease(releaseSpy);
    }
  });

  it("does not await anything when no Remote Input session is mounted (no unnecessary suspension)", async () => {
    const store = await import("@/lib/savedDevices/store");
    const activeInputRelease = await import("@/lib/remoteInput/activeInputRelease");
    expect(activeInputRelease.hasActiveInputRelease()).toBe(false);

    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office U64",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "U64E", hostname: "backup-lab", unique_id: "UID-BACKUP" },
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/play"),
    });

    // With nothing registered, verifyCurrentConnectionTarget is reached
    // synchronously within this act() - proves no unconditional suspension
    // was introduced for the common (no session mounted) case.
    act(() => {
      void result.current("device-backup");
    });
    expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledTimes(1);
  });

  it("invalidates C64 queries when saved-device verification reports offline", async () => {
    const store = await import("@/lib/savedDevices/store");
    store.addSavedDevice({
      id: "device-offline",
      name: "Offline Lab",
      host: "offline-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: false,
      deviceInfo: null,
      error: "Host unreachable",
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/play"),
    });

    await act(async () => {
      await result.current("device-offline");
    });

    expect(mockInvalidateForSavedDeviceSwitch).toHaveBeenCalledWith(expect.any(QueryClient));
    expect(store.getSavedDeviceSwitchStatus("device-offline")).toBe("offline");
  });

  it("invalidates C64 queries when saved-device verification throws", async () => {
    const store = await import("@/lib/savedDevices/store");
    store.addSavedDevice({
      id: "device-error",
      name: "Error Lab",
      host: "error-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockVerifyCurrentConnectionTarget.mockRejectedValueOnce(new Error("verification exploded"));

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/play"),
    });

    await expect(result.current("device-error")).rejects.toThrow("verification exploded");

    expect(mockInvalidateForSavedDeviceSwitch).toHaveBeenCalledWith(expect.any(QueryClient));
  });

  it("clears error toasts attributed to the previous device on switch (ERROR_POLICY §6)", async () => {
    const store = await import("@/lib/savedDevices/store");
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office C64U",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "U64E", hostname: "backup-lab", unique_id: "UID-BACKUP" },
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/play"),
    });

    await act(async () => {
      await result.current("device-backup");
    });

    expect(mockClearToastsOnDeviceSwitch).toHaveBeenCalledWith("c64u");
  });

  // HARD18-011: a saved-device switch while Play is unmounted (idle
  // placeholder) previously left no code path allowed to stop the
  // foreground-service wake lock or clear the native auto-advance watchdog
  // — orphaning both until process death. Fixed in the switch flow itself
  // (not in PlayFilesPage's hasObservedActivePlaybackRef guard), so this is
  // covered here rather than in the BUG-040/025 suites.
  it("HARD18-011: stops orphaned background execution and clears the native due-time on a genuine device switch", async () => {
    const store = await import("@/lib/savedDevices/store");
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office C64U",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockIsBackgroundExecutionActive.mockReturnValue(true);
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "U64E", hostname: "backup-lab", unique_id: "UID-BACKUP" },
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/play"),
    });

    await act(async () => {
      await result.current("device-backup");
    });

    expect(mockStopBackgroundExecution).toHaveBeenCalledWith(
      expect.objectContaining({ source: "saved-device-switch", reason: "saved-device-switch" }),
    );
    expect(mockSetDueAtMs).toHaveBeenCalledWith({ dueAtMs: null });
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: "Playback controls detached" }));
  });

  // One Ultimate saved under its Ethernet and its Wi-Fi address: the tune, the pause state and
  // background playback belong to the machine, which the switch does not leave.
  it("keeps playback, pause state and background playback when switching to the same device's other address", async () => {
    const store = await import("@/lib/savedDevices/store");
    const playback = await import("@/lib/playback/activePlaybackSession");
    vi.mocked(playback.hasActivePlaybackToStop).mockReturnValue(true);
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, { host: "198.51.100.20" });
    store.completeSavedDeviceVerification(initialDeviceId, {
      product: "Ultimate 64 Elite",
      hostname: "ultimate",
      unique_id: "DUAL01",
    });
    store.addSavedDevice({
      id: "device-ethernet",
      name: "Desk wired",
      host: "192.0.2.10",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      lastKnownProduct: "U64E",
      lastKnownHostname: "ultimate",
      lastKnownUniqueId: "DUAL01",
      hasPassword: false,
    });
    mockIsBackgroundExecutionActive.mockReturnValue(true);
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "Ultimate 64 Elite", hostname: "ultimate", unique_id: "DUAL01" },
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/play") });

    try {
      await act(async () => {
        await result.current("device-ethernet");
      });
    } finally {
      vi.mocked(playback.hasActivePlaybackToStop).mockReturnValue(false);
    }

    expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe("device-ethernet");
    expect(playback.stopActivePlaybackBeforeDeviceSwitch).not.toHaveBeenCalled();
    expect(mockResetMachineExecution).not.toHaveBeenCalled();
    expect(mockStopBackgroundExecution).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Playback controls detached" }));
  });

  // The unique id is user-configurable, so a different Ultimate can report the same one.
  it("stops playback and resets the machine when switching to a different device that shares the custom unique id but not the hostname", async () => {
    const store = await import("@/lib/savedDevices/store");
    const playback = await import("@/lib/playback/activePlaybackSession");
    vi.mocked(playback.hasActivePlaybackToStop).mockReturnValue(true);
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, { host: "198.51.100.20" });
    store.completeSavedDeviceVerification(initialDeviceId, {
      product: "Ultimate 64 Elite",
      hostname: "ultimate",
      unique_id: "DUAL01",
    });
    store.addSavedDevice({
      id: "device-attic",
      name: "Attic",
      host: "192.0.2.40",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      lastKnownProduct: "U64E",
      lastKnownHostname: "ultimate-attic",
      lastKnownUniqueId: "DUAL01",
      hasPassword: false,
    });
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "Ultimate 64 Elite", hostname: "ultimate-attic", unique_id: "DUAL01" },
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/play") });

    try {
      await act(async () => {
        await result.current("device-attic");
      });
    } finally {
      vi.mocked(playback.hasActivePlaybackToStop).mockReturnValue(false);
    }

    expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe("device-attic");
    expect(playback.stopActivePlaybackBeforeDeviceSwitch).toHaveBeenCalled();
    expect(mockResetMachineExecution).toHaveBeenCalled();
  });

  it("HARD18-011: does not touch background execution when none is active", async () => {
    const store = await import("@/lib/savedDevices/store");
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office C64U",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockIsBackgroundExecutionActive.mockReturnValue(false);
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "U64E", hostname: "backup-lab", unique_id: "UID-BACKUP" },
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/play"),
    });

    await act(async () => {
      await result.current("device-backup");
    });

    expect(mockStopBackgroundExecution).not.toHaveBeenCalled();
    expect(mockSetDueAtMs).not.toHaveBeenCalled();
  });

  it("HARD18-011: logs (not throws) when stopping orphaned background execution fails, and still clears the due-time and shows the toast", async () => {
    const store = await import("@/lib/savedDevices/store");
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office C64U",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockIsBackgroundExecutionActive.mockReturnValueOnce(true);
    mockStopBackgroundExecution.mockRejectedValueOnce(new Error("stop failed"));
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "U64E", hostname: "backup-lab", unique_id: "UID-BACKUP" },
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/play"),
    });

    await act(async () => {
      await result.current("device-backup");
    });

    expect(mockAddLog).toHaveBeenCalledWith(
      "warn",
      "Failed to stop orphaned background execution during saved-device switch",
      expect.objectContaining({ deviceId: "device-backup", error: "stop failed" }),
    );
    expect(mockSetDueAtMs).toHaveBeenCalledWith({ dueAtMs: null });
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: "Playback controls detached" }));
  });

  it("HARD18-011: logs (not throws) when clearing the native auto-skip due-time fails, and still shows the toast", async () => {
    const store = await import("@/lib/savedDevices/store");
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office C64U",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockIsBackgroundExecutionActive.mockReturnValueOnce(true);
    mockSetDueAtMs.mockRejectedValueOnce(new Error("clear due-time failed"));
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "U64E", hostname: "backup-lab", unique_id: "UID-BACKUP" },
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/play"),
    });

    await act(async () => {
      await result.current("device-backup");
    });

    expect(mockAddLog).toHaveBeenCalledWith(
      "warn",
      "Failed to clear native auto-skip due-time during saved-device switch",
      expect.objectContaining({ deviceId: "device-backup", error: "clear due-time failed" }),
    );
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: "Playback controls detached" }));
  });

  it("logs old-query cancellation failures while continuing the saved-device switch", async () => {
    const store = await import("@/lib/savedDevices/store");
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office U64",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    vi.spyOn(queryClient, "cancelQueries").mockRejectedValueOnce(new Error("cancel rejected"));
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: {
        product: "U64E",
        hostname: "backup-lab",
        unique_id: "UID-BACKUP",
      },
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapperWithQueryClient(queryClient, "/play"),
    });

    await act(async () => {
      await result.current("device-backup");
    });
    await waitFor(() => {
      expect(mockAddLog).toHaveBeenCalledWith(
        "warn",
        "Failed to cancel old-device C64 queries during saved-device switch",
        expect.objectContaining({
          deviceId: "device-backup",
          error: "cancel rejected",
        }),
      );
    });
  });

  it("uses route prefix membership when cancelling old-device queries during a switch", async () => {
    const store = await import("@/lib/savedDevices/store");
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office U64",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    vi.spyOn(queryClient, "cancelQueries").mockImplementationOnce((filters) => {
      expect(filters.predicate?.({ queryKey: ["c64-info"] } as never)).toBe(true);
      expect(filters.predicate?.({ queryKey: ["playlist-items"] } as never)).toBe(false);
      return Promise.resolve();
    });
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({ ok: false, deviceInfo: null, resolvedAddress: null });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapperWithQueryClient(queryClient, "/settings"),
    });

    await act(async () => {
      await result.current("device-backup");
    });

    expect(queryClient.cancelQueries).toHaveBeenCalled();
    expect(mockAddLog).not.toHaveBeenCalledWith(
      "warn",
      "Failed to cancel old-device C64 queries during saved-device switch",
      expect.anything(),
    );
  });

  it("verifies the raw bare hostname even when an earlier resolved address exists", async () => {
    const store = await import("@/lib/savedDevices/store");
    const c64api = await import("@/lib/c64api");
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office U64",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "u64",
      httpPort: 80,
      ftpPort: 2021,
      telnetPort: 2323,
      lastKnownProduct: "U64E",
      lastKnownHostname: "backup-lab",
      lastKnownUniqueId: "UID-BACKUP",
      hasPassword: false,
    });
    store.completeSavedDeviceVerification(
      "device-backup",
      {
        product: "U64E",
        hostname: "backup-lab",
        unique_id: "UID-BACKUP",
      },
      "192.0.2.13",
    );

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: {
        product: "U64E",
        hostname: "backup-lab",
        unique_id: "UID-BACKUP",
      },
      resolvedAddress: "192.0.2.13",
    });

    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/play"),
    });

    await act(async () => {
      await result.current("device-backup");
    });

    expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledWith({
      deviceHost: "u64",
      password: null,
    });
    expect(c64api.getC64APIConfigSnapshot()).toMatchObject({
      baseUrl: "http://u64",
      deviceHost: "u64",
    });
  });

  it("falls back to the raw bare hostname when no resolved address has been verified yet", async () => {
    const store = await import("@/lib/savedDevices/store");
    const c64api = await import("@/lib/c64api");
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office U64",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "u64",
      httpPort: 80,
      ftpPort: 2021,
      telnetPort: 2323,
      lastKnownProduct: "U64E",
      lastKnownHostname: null,
      lastKnownUniqueId: null,
      hasPassword: false,
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({ ok: false, deviceInfo: null, resolvedAddress: null });

    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/play"),
    });

    await act(async () => {
      await result.current("device-backup");
    });

    expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledWith({
      deviceHost: "u64",
      password: null,
    });
    expect(c64api.getC64APIConfigSnapshot()).toMatchObject({
      baseUrl: "http://u64",
      deviceHost: "u64",
    });
  });

  it("dispatches a saved-device-switch reason with runtime connection changes", async () => {
    const store = await import("@/lib/savedDevices/store");
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office U64",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      lastKnownProduct: "U64E",
      lastKnownHostname: "backup-lab",
      lastKnownUniqueId: "UID-BACKUP",
      hasPassword: false,
    });

    const detailSpy = vi.fn();
    const handler = (event: Event) => detailSpy((event as CustomEvent).detail);
    window.addEventListener("c64u-connection-change", handler as EventListener);

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({ ok: false, deviceInfo: null, resolvedAddress: null });

    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/play"),
    });

    await act(async () => {
      await result.current("device-backup");
    });

    expect(detailSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "saved-device-switch",
      }),
    );

    window.removeEventListener("c64u-connection-change", handler as EventListener);
  });

  it("coalesces repeated switch requests for the same requested device while verification is in flight", async () => {
    const store = await import("@/lib/savedDevices/store");
    const metrics = await import("@/lib/savedDevices/savedDeviceSwitchMetrics");
    metrics.clearSavedDeviceSwitchMetrics();
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office U64",
      host: "u64",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-c64u",
      name: "C64U",
      host: "192.0.2.167",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 64,
      lastKnownProduct: null,
      lastKnownHostname: null,
      lastKnownUniqueId: null,
      hasPassword: false,
    });

    const verification = createDeferred<{
      ok: boolean;
      deviceInfo: { product: string; hostname: string; unique_id: string };
      resolvedAddress: string | null;
    }>();
    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    mockVerifyCurrentConnectionTarget.mockReturnValueOnce(verification.promise);

    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/settings"),
    });

    let firstSwitch!: Promise<unknown>;
    let secondSwitch!: Promise<unknown>;
    act(() => {
      firstSwitch = result.current("device-c64u");
      secondSwitch = result.current("device-c64u");
    });

    verification.resolve({
      ok: true,
      deviceInfo: {
        product: "C64 Ultimate",
        hostname: "c64u",
        unique_id: "UID-C64U",
      },
      resolvedAddress: null,
    });

    await act(async () => {
      await Promise.all([firstSwitch, secondSwitch]);
    });

    expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledTimes(1);
    expect(store.getSavedDeviceSwitchStatus("device-c64u")).toBe("connected");
    expect(metrics.getSavedDeviceSwitchMetricsSnapshot().attempts).toHaveLength(1);
    expect(metrics.getSavedDeviceSwitchMetricsSnapshot().attempts[0]).toMatchObject({
      fromDeviceId: initialDeviceId,
      toDeviceId: "device-c64u",
      outcome: "success",
    });
  });

  it("queues a different in-flight saved-device switch request behind the active verification", async () => {
    const store = await import("@/lib/savedDevices/store");
    const metrics = await import("@/lib/savedDevices/savedDeviceSwitchMetrics");
    metrics.clearSavedDeviceSwitchMetrics();
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office U64",
      host: "u64",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-c64u",
      name: "C64U",
      host: "192.0.2.167",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 64,
      lastKnownProduct: null,
      lastKnownHostname: null,
      lastKnownUniqueId: null,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-c64u-backup",
      name: "Backup C64U",
      host: "198.51.100.12",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 64,
      lastKnownProduct: null,
      lastKnownHostname: null,
      lastKnownUniqueId: null,
      hasPassword: false,
    });

    const firstVerification = createDeferred<{
      ok: boolean;
      deviceInfo: { product: string; hostname: string; unique_id: string };
    }>();
    const secondVerification = createDeferred<{
      ok: boolean;
      deviceInfo: { product: string; hostname: string; unique_id: string };
    }>();

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    mockVerifyCurrentConnectionTarget
      .mockReturnValueOnce(firstVerification.promise)
      .mockReturnValueOnce(secondVerification.promise);

    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/settings"),
    });

    let primarySwitch!: Promise<unknown>;
    let queuedSwitch!: Promise<unknown>;
    act(() => {
      primarySwitch = result.current("device-c64u");
      queuedSwitch = result.current("device-c64u-backup");
    });

    expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledTimes(1);
    expect(primarySwitch).not.toBe(queuedSwitch);

    firstVerification.resolve({
      ok: true,
      deviceInfo: {
        product: "C64 Ultimate",
        hostname: "c64u",
        unique_id: "UID-C64U",
      },
    });

    await waitFor(() => {
      expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledTimes(2);
    });

    secondVerification.resolve({
      ok: true,
      deviceInfo: {
        product: "C64 Ultimate",
        hostname: "backup-c64u",
        unique_id: "UID-BACKUP",
      },
    });

    await act(async () => {
      await Promise.all([primarySwitch, queuedSwitch]);
    });

    expect(mockVerifyCurrentConnectionTarget).toHaveBeenNthCalledWith(1, {
      deviceHost: "192.0.2.167",
      password: null,
    });
    expect(mockVerifyCurrentConnectionTarget).toHaveBeenNthCalledWith(2, {
      deviceHost: "198.51.100.12",
      password: null,
    });
    expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe("device-c64u-backup");

    const attempts = metrics.getSavedDeviceSwitchMetricsSnapshot().attempts;
    expect(attempts).toHaveLength(2);
    expect(attempts.find((attempt) => attempt.toDeviceId === "device-c64u")).toMatchObject({
      fromDeviceId: initialDeviceId,
      toDeviceId: "device-c64u",
      outcome: "error",
      errorMessage: "The connection attempt was given up before its verification finished",
    });
    expect(attempts.find((attempt) => attempt.toDeviceId === "device-c64u-backup")).toMatchObject({
      fromDeviceId: "device-c64u",
      toDeviceId: "device-c64u-backup",
      outcome: "success",
    });
  });

  it("supersedes a queued switch with a newer request instead of running both after the active one", async () => {
    const store = await import("@/lib/savedDevices/store");
    for (const [id, host] of [
      ["device-first", "192.0.2.10"],
      ["device-skipped", "192.0.2.11"],
      ["device-last", "192.0.2.12"],
    ]) {
      store.addSavedDevice({ id, name: id, host, httpPort: 80, ftpPort: 21, telnetPort: 64, hasPassword: false });
    }
    const firstVerification = createDeferred<{ ok: boolean; deviceInfo: { product: string; unique_id: string } }>();
    mockVerifyCurrentConnectionTarget
      .mockReturnValueOnce(firstVerification.promise)
      .mockResolvedValue({ ok: true, deviceInfo: { product: "C64 Ultimate", unique_id: "UID-LAST" } });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/settings") });

    let switches!: Promise<unknown>[];
    act(() => {
      switches = [result.current("device-first"), result.current("device-skipped"), result.current("device-last")];
    });
    firstVerification.resolve({ ok: true, deviceInfo: { product: "C64 Ultimate", unique_id: "UID-FIRST" } });
    await act(async () => {
      await Promise.all(switches);
    });

    const verifiedHosts = mockVerifyCurrentConnectionTarget.mock.calls.map(([target]) => target.deviceHost);
    expect(verifiedHosts).toEqual(["192.0.2.10", "192.0.2.12"]);
    expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe("device-last");
  });

  describe("when the caller gives the switch up", () => {
    const addTarget = async (id = "device-target", host = "192.0.2.50") => {
      const store = await import("@/lib/savedDevices/store");
      store.addSavedDevice({ id, name: id, host, httpPort: 80, ftpPort: 21, telnetPort: 64, hasPassword: false });
      return store;
    };
    const switchHook = async () => {
      const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
      return renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/settings") }).result;
    };

    it("changes nothing when it is given up while playback is being stopped", async () => {
      const store = await addTarget();
      const playback = await import("@/lib/playback/activePlaybackSession");
      const { isCanceledSavedDeviceSwitch } = await import("@/lib/savedDevices/savedDeviceSwitchOutcome");
      const stopping = createDeferred<void>();
      vi.mocked(playback.hasActivePlaybackToStop).mockReturnValue(true);
      vi.mocked(playback.stopActivePlaybackBeforeDeviceSwitch).mockReturnValueOnce(stopping.promise);
      const originalId = store.getSavedDevicesSnapshot().selectedDeviceId;
      let current = true;
      const result = await switchHook();

      let outcome!: Promise<unknown>;
      act(() => {
        outcome = result.current("device-target", { isCurrent: () => current });
      });
      current = false;
      stopping.resolve();
      try {
        await act(async () => {
          await outcome;
        });
      } finally {
        vi.mocked(playback.hasActivePlaybackToStop).mockReturnValue(false);
      }

      expect(isCanceledSavedDeviceSwitch(await outcome)).toBe(true);
      expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe(originalId);
      expect(mockVerifyCurrentConnectionTarget).not.toHaveBeenCalled();
      expect(mockResetMachineExecution).not.toHaveBeenCalled();
    });

    it("changes nothing when a newer action on the connection was taken while playback was being stopped", async () => {
      const store = await addTarget();
      const playback = await import("@/lib/playback/activePlaybackSession");
      const { claimConnection } = await import("@/lib/connection/connectionClaim");
      const { isCanceledSavedDeviceSwitch } = await import("@/lib/savedDevices/savedDeviceSwitchOutcome");
      const stopping = createDeferred<void>();
      vi.mocked(playback.hasActivePlaybackToStop).mockReturnValue(true);
      vi.mocked(playback.stopActivePlaybackBeforeDeviceSwitch).mockReturnValueOnce(stopping.promise);
      const originalId = store.getSavedDevicesSnapshot().selectedDeviceId;
      const result = await switchHook();

      let outcome!: Promise<unknown>;
      act(() => {
        outcome = result.current("device-target");
      });
      claimConnection();
      stopping.resolve();
      try {
        await act(async () => {
          await outcome;
        });
      } finally {
        vi.mocked(playback.hasActivePlaybackToStop).mockReturnValue(false);
      }

      expect(isCanceledSavedDeviceSwitch(await outcome)).toBe(true);
      expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe(originalId);
      expect(mockVerifyCurrentConnectionTarget).not.toHaveBeenCalled();
    });

    it("starts Live View again on the previous device when it is given up after Live View was stopped for it", async () => {
      const store = await addTarget();
      const { isCanceledSavedDeviceSwitch } = await import("@/lib/savedDevices/savedDeviceSwitchOutcome");
      const stopping = createDeferred<void>();
      mockAvMirror.videoLive = true;
      mockAvMirror.stopAll.mockReturnValueOnce(stopping.promise);
      const originalId = store.getSavedDevicesSnapshot().selectedDeviceId;
      let current = true;
      const result = await switchHook();

      let outcome!: Promise<unknown>;
      act(() => {
        outcome = result.current("device-target", { isCurrent: () => current });
      });
      current = false;
      stopping.resolve();
      await act(async () => {
        await outcome;
      });

      expect(isCanceledSavedDeviceSwitch(await outcome)).toBe(true);
      expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe(originalId);
      expect(mockVerifyCurrentConnectionTarget).not.toHaveBeenCalled();
      expect(mockAvMirror.startVideo).toHaveBeenCalledTimes(1);
    });

    it("keeps the device selected and records what the verification found when it is given up during verification", async () => {
      const store = await addTarget();
      const c64api = await import("@/lib/c64api");
      const { isCanceledSavedDeviceSwitch } = await import("@/lib/savedDevices/savedDeviceSwitchOutcome");
      const verification = createDeferred<unknown>();
      mockVerifyCurrentConnectionTarget.mockReturnValueOnce(verification.promise);
      let current = true;
      const result = await switchHook();

      let outcome!: Promise<unknown>;
      act(() => {
        outcome = result.current("device-target", { isCurrent: () => current });
      });
      await waitFor(() => expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledTimes(1));
      expect(store.getSavedDevicesSnapshot().runtimeStatuses["device-target"]).toBe("verifying");
      current = false;
      verification.resolve({ ok: true, deviceInfo: { product: "C64 Ultimate", unique_id: "UID-TARGET" } });
      await act(async () => {
        await outcome;
      });

      expect(isCanceledSavedDeviceSwitch(await outcome)).toBe(true);
      const after = store.getSavedDevicesSnapshot();
      expect(after.selectedDeviceId).toBe("device-target");
      expect(after.runtimeStatuses["device-target"]).not.toBe("verifying");
      expect(c64api.getC64APIConfigSnapshot().deviceHost).toBe("192.0.2.50");
      expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledTimes(1);
    });

    it("starts Live View again on the device that answered when the switch is given up during its verification", async () => {
      await addTarget();
      const verification = createDeferred<unknown>();
      mockAvMirror.videoLive = true;
      mockVerifyCurrentConnectionTarget.mockReturnValueOnce(verification.promise);
      let current = true;
      const result = await switchHook();

      let outcome!: Promise<unknown>;
      act(() => {
        outcome = result.current("device-target", { isCurrent: () => current });
      });
      await waitFor(() => expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledTimes(1));
      expect(mockAvMirror.stopAll).toHaveBeenCalledTimes(1);
      current = false;
      verification.resolve({
        ok: true,
        deviceInfo: { product: "U64E", core_version: "1.4A", unique_id: "UID-TARGET" },
      });
      await act(async () => {
        await outcome;
      });

      await vi.waitFor(() => expect(mockAvMirror.startVideo).toHaveBeenCalledTimes(1));
    });

    it("leaves nothing verifying when the verification of a switch that was given up did not answer", async () => {
      const store = await addTarget();
      const verification = createDeferred<unknown>();
      mockVerifyCurrentConnectionTarget.mockReturnValueOnce(verification.promise);
      let current = true;
      const result = await switchHook();

      let outcome!: Promise<unknown>;
      act(() => {
        outcome = result.current("device-target", { isCurrent: () => current });
      });
      await waitFor(() => expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledTimes(1));
      current = false;
      verification.resolve({ ok: false, deviceInfo: null, error: "No answer" });
      await act(async () => {
        await outcome;
      });

      expect(store.getSavedDevicesSnapshot().runtimeStatuses["device-target"]).not.toBe("verifying");
    });

    it("reports a switch as superseded, and does not restart Live View, when another connection took over during its verification", async () => {
      const store = await addTarget();
      const { isSupersededSavedDeviceSwitch } = await import("@/lib/savedDevices/savedDeviceSwitchOutcome");
      mockAvMirror.videoLive = true;
      mockAvMirror.audioLive = true;
      mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
        ok: true,
        deviceInfo: { product: "C64 Ultimate", unique_id: "UID-TARGET" },
        superseded: true,
      });
      const result = await switchHook();

      let outcome: unknown;
      await act(async () => {
        outcome = await result.current("device-target");
      });

      expect(isSupersededSavedDeviceSwitch(outcome)).toBe(true);
      expect(store.getSavedDevicesSnapshot().runtimeStatuses["device-target"]).not.toBe("verifying");
      expect(mockAvMirror.startVideo).not.toHaveBeenCalled();
    });

    it("leaves a newer selection alone when it is given up after the user chose another device", async () => {
      const store = await addTarget();
      await addTarget("device-newer", "192.0.2.60");
      const verification = createDeferred<unknown>();
      mockVerifyCurrentConnectionTarget.mockReturnValueOnce(verification.promise);
      let current = true;
      const result = await switchHook();

      let outcome!: Promise<unknown>;
      act(() => {
        outcome = result.current("device-target", { isCurrent: () => current });
      });
      await waitFor(() => expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledTimes(1));
      current = false;
      store.selectSavedDevice("device-newer");
      verification.resolve({ ok: true, deviceInfo: { product: "C64 Ultimate", unique_id: "UID-TARGET" } });
      await act(async () => {
        await outcome;
      });

      expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe("device-newer");
      expect(store.getSavedDevicesSnapshot().runtimeStatuses["device-target"]).not.toBe("verifying");
      expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledTimes(1);
    });

    it("does not let a retry for the same device join the attempt that was given up", async () => {
      const store = await addTarget();
      const { isCanceledSavedDeviceSwitch } = await import("@/lib/savedDevices/savedDeviceSwitchOutcome");
      const first = createDeferred<unknown>();
      mockVerifyCurrentConnectionTarget
        .mockReturnValueOnce(first.promise)
        .mockResolvedValue({ ok: true, deviceInfo: { product: "C64 Ultimate", unique_id: "UID-TARGET" } });
      let firstIsCurrent = true;
      const result = await switchHook();

      let givenUp!: Promise<unknown>;
      let retry!: Promise<unknown>;
      act(() => {
        givenUp = result.current("device-target", { isCurrent: () => firstIsCurrent });
      });
      await waitFor(() => expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledTimes(1));
      firstIsCurrent = false;
      act(() => {
        retry = result.current("device-target", { isCurrent: () => true });
      });
      first.resolve({ ok: true, deviceInfo: { product: "C64 Ultimate", unique_id: "UID-TARGET" } });
      await act(async () => {
        await Promise.all([givenUp, retry]);
      });

      expect(isCanceledSavedDeviceSwitch(await givenUp)).toBe(true);
      expect(isCanceledSavedDeviceSwitch(await retry)).toBe(false);
      expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe("device-target");
      expect(store.getSavedDeviceById("device-target")?.lastSuccessfulConnectionAt).toEqual(expect.any(String));
    });

    it("resolves a queued switch as canceled when its entry was removed while it waited", async () => {
      const store = await addTarget("device-first", "192.0.2.10");
      await addTarget("device-removed", "192.0.2.11");
      const { isCanceledSavedDeviceSwitch } = await import("@/lib/savedDevices/savedDeviceSwitchOutcome");
      const first = createDeferred<unknown>();
      mockVerifyCurrentConnectionTarget.mockReturnValueOnce(first.promise);
      const result = await switchHook();

      let queued!: Promise<unknown>;
      act(() => {
        void result.current("device-first");
        queued = result.current("device-removed");
      });
      store.removeSavedDevice("device-removed");
      first.resolve({ ok: true, deviceInfo: { product: "C64 Ultimate", unique_id: "UID-FIRST" } });
      await act(async () => {
        await queued;
      });

      expect(isCanceledSavedDeviceSwitch(await queued)).toBe(true);
      expect(mockVerifyCurrentConnectionTarget).toHaveBeenCalledTimes(1);
    });
  });

  it("resolves a superseded queued caller with the superseded outcome, not the newer device's verification", async () => {
    const store = await import("@/lib/savedDevices/store");
    const { SAVED_DEVICE_SWITCH_SUPERSEDED } = await import("@/lib/savedDevices/savedDeviceSwitchOutcome");
    for (const [id, host] of [
      ["device-first", "192.0.2.10"],
      ["device-skipped", "192.0.2.11"],
      ["device-last", "192.0.2.12"],
    ]) {
      store.addSavedDevice({ id, name: id, host, httpPort: 80, ftpPort: 21, telnetPort: 64, hasPassword: false });
    }
    const firstVerification = createDeferred<{ ok: boolean; deviceInfo: { product: string; unique_id: string } }>();
    const lastVerification = { ok: false, error: "device-last did not answer" };
    mockVerifyCurrentConnectionTarget
      .mockReturnValueOnce(firstVerification.promise)
      .mockResolvedValueOnce(lastVerification);

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/settings") });

    let switches!: Promise<unknown>[];
    act(() => {
      switches = [
        result.current("device-first"),
        result.current("device-skipped"),
        result.current("device-last"),
        result.current("device-last"),
      ];
    });
    firstVerification.resolve({ ok: true, deviceInfo: { product: "C64 Ultimate", unique_id: "UID-FIRST" } });
    await act(async () => {
      await Promise.all(switches);
    });

    await expect(switches[1]).resolves.toBe(SAVED_DEVICE_SWITCH_SUPERSEDED);
    await expect(switches[2]).resolves.toEqual(lastVerification);
    await expect(switches[3]).resolves.toEqual(lastVerification);
  });

  it("keeps the selected device and records offline state when verification fails", async () => {
    const store = await import("@/lib/savedDevices/store");
    const metrics = await import("@/lib/savedDevices/savedDeviceSwitchMetrics");
    metrics.clearSavedDeviceSwitchMetrics();
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office U64",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      lastKnownProduct: "U64E",
      lastKnownHostname: "backup-lab",
      lastKnownUniqueId: "UID-BACKUP",
      hasPassword: false,
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({ ok: false, deviceInfo: null });

    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/config"),
    });

    await act(async () => {
      await result.current("device-backup");
    });

    expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe("device-backup");
    expect(store.getSavedDeviceSwitchStatus("device-backup")).toBe("offline");
    expect(mockInvalidateForSavedDeviceSwitch).toHaveBeenCalledWith(expect.any(QueryClient));

    expect(metrics.getSavedDeviceSwitchMetricsSnapshot().attempts[0]).toMatchObject({
      fromDeviceId: initialDeviceId,
      toDeviceId: "device-backup",
      routePath: "/config",
      outcome: "offline",
      verificationOk: false,
    });
  });

  it("stamps a never-connected device with a completed switch even when it reports an unrecognized product", async () => {
    const store = await import("@/lib/savedDevices/store");
    store.addSavedDevice({
      id: "found-device",
      name: "",
      host: "192.0.2.77",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      lastKnownProduct: null,
      lastKnownHostname: "future-ultimate",
      lastKnownUniqueId: "UID-FUTURE",
      hasPassword: false,
    });
    expect(store.getSavedDeviceById("found-device")?.lastSuccessfulConnectionAt).toBeNull();

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "Some Future Ultimate", hostname: "future-ultimate", unique_id: "UID-FUTURE" },
    });
    const { result } = renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/config") });

    await act(async () => {
      await result.current("found-device");
    });

    expect(store.getSavedDeviceById("found-device")?.lastSuccessfulConnectionAt).toEqual(expect.any(String));
  });

  it("leaves a found device marked as never connected when the switch is refused, as with a wrong password", async () => {
    const store = await import("@/lib/savedDevices/store");
    store.addSavedDevice({
      id: "found-device",
      name: "",
      host: "192.0.2.77",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      lastKnownProduct: "C64U",
      lastKnownHostname: "c64u",
      lastKnownUniqueId: "UID-FOUND",
      hasPassword: true,
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({ ok: false, deviceInfo: null, error: "401" });
    const { result } = renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/config") });

    await act(async () => {
      await result.current("found-device");
    });

    expect(store.getSavedDeviceById("found-device")?.lastSuccessfulConnectionAt).toBeNull();
  });

  it("closes the switch attempt as an error when retargeting throws before verification", async () => {
    const store = await import("@/lib/savedDevices/store");
    const metrics = await import("@/lib/savedDevices/savedDeviceSwitchMetrics");
    metrics.clearSavedDeviceSwitchMetrics();
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockSetStoredFtpPort.mockImplementationOnce(() => {
      throw new Error("QuotaExceededError");
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/settings"),
    });

    await expect(
      act(async () => {
        await result.current("device-backup");
      }),
    ).rejects.toThrow("QuotaExceededError");

    expect(mockVerifyCurrentConnectionTarget).not.toHaveBeenCalled();
    expect(metrics.getSavedDeviceSwitchMetricsSnapshot().activeAttemptId).toBeNull();
    expect(metrics.getSavedDeviceSwitchMetricsSnapshot().attempts[0]).toMatchObject({
      fromDeviceId: initialDeviceId,
      toDeviceId: "device-backup",
      outcome: "error",
      errorMessage: "QuotaExceededError",
    });
  });

  it("records a nullish throw before verification as an unknown switch failure", async () => {
    const store = await import("@/lib/savedDevices/store");
    const metrics = await import("@/lib/savedDevices/savedDeviceSwitchMetrics");
    metrics.clearSavedDeviceSwitchMetrics();
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockSetStoredFtpPort.mockImplementationOnce(() => {
      throw undefined;
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/settings"),
    });

    await expect(
      act(async () => {
        await result.current("device-backup");
      }),
    ).rejects.toBeUndefined();

    expect(mockAddLog).toHaveBeenCalledWith("warn", "Saved-device switch failed before verification", {
      deviceId: "device-backup",
      error: "Unknown switch failure",
    });
    expect(metrics.getSavedDeviceSwitchMetricsSnapshot().attempts[0]).toMatchObject({
      toDeviceId: "device-backup",
      outcome: "error",
      errorMessage: "Unknown switch failure",
    });
  });

  it("captures thrown verification failures as error attempts", async () => {
    const store = await import("@/lib/savedDevices/store");
    const metrics = await import("@/lib/savedDevices/savedDeviceSwitchMetrics");
    metrics.clearSavedDeviceSwitchMetrics();
    const initialDeviceId = store.getSavedDevicesSnapshot().selectedDeviceId;
    store.updateSavedDevice(initialDeviceId, {
      name: "Office U64",
      host: "c64u",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      lastKnownProduct: "U64E",
      lastKnownHostname: "backup-lab",
      lastKnownUniqueId: "UID-BACKUP",
      hasPassword: false,
    });

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    mockVerifyCurrentConnectionTarget.mockRejectedValueOnce(new Error("Verification exploded"));

    const { result } = renderHook(() => useSavedDeviceSwitching(), {
      wrapper: createWrapper("/settings"),
    });

    await expect(
      act(async () => {
        await result.current("device-backup");
      }),
    ).rejects.toThrow("Verification exploded");

    expect(mockInvalidateForSavedDeviceSwitch).toHaveBeenCalledWith(expect.any(QueryClient));

    expect(metrics.getSavedDeviceSwitchMetricsSnapshot().attempts[0]).toMatchObject({
      fromDeviceId: initialDeviceId,
      toDeviceId: "device-backup",
      routePath: "/settings",
      outcome: "error",
      verificationOk: false,
      errorMessage: "Verification exploded",
    });
  });

  it("stops the live A/V mirror on the old device and restarts it on the verified new device", async () => {
    const store = await import("@/lib/savedDevices/store");
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "U64E", core_version: "1.4A", hostname: "backup-lab", unique_id: "UID-BACKUP" },
    });
    // Live View is running when the user switches devices.
    mockAvMirror.videoLive = true;
    mockAvMirror.audioLive = true;

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/play") });

    await act(async () => {
      await result.current("device-backup");
    });

    // Stopped on the OLD device (before the API retarget), restarted on the NEW verified device —
    // so both devices never stream to the shared multicast group at once (clean transition).
    expect(mockAvMirror.stopAll).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(mockAvMirror.startVideo).toHaveBeenCalledTimes(1));
    expect(mockAvMirror.startAudio).toHaveBeenCalledTimes(1);
  });

  it("stops a failed Live View feed on the old device and does not restart it on the new one", async () => {
    const store = await import("@/lib/savedDevices/store");
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "U64E", core_version: "1.4A", hostname: "backup-lab", unique_id: "UID-BACKUP" },
    });
    mockAvMirror.anyFeedFailed = true;

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/play") });

    await act(async () => {
      await result.current("device-backup");
    });

    expect(mockAvMirror.stopAll).toHaveBeenCalledTimes(1);
    expect(mockAvMirror.startVideo).not.toHaveBeenCalled();
    expect(mockAvMirror.startAudio).not.toHaveBeenCalled();
  });

  it("does not follow Live View to a device that does not stream", async () => {
    const store = await import("@/lib/savedDevices/store");
    store.addSavedDevice({
      id: "device-cartridge",
      name: "Cartridge",
      host: "u2-lab",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "Ultimate II+L", firmware_version: "3.15", hostname: "u2-lab", unique_id: "UID-U2" },
    });
    mockAvMirror.videoLive = true;
    mockAvMirror.audioLive = true;

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/play") });

    await act(async () => {
      await result.current("device-cartridge");
    });
    await import("@/lib/deviceCapabilities");
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockAvMirror.stopAll).toHaveBeenCalledTimes(1);
    expect(mockAvMirror.startVideo).not.toHaveBeenCalled();
    expect(mockAvMirror.startAudio).not.toHaveBeenCalled();
  });

  it("does not restart the mirror when the new device fails to verify", async () => {
    const store = await import("@/lib/savedDevices/store");
    store.addSavedDevice({
      id: "device-offline",
      name: "Offline Lab",
      host: "offline-c64",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({ ok: false, error: "Host unreachable" });
    mockAvMirror.videoLive = true;
    mockAvMirror.audioLive = false;

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/play") });

    await act(async () => {
      await result.current("device-offline");
    });

    // Old device's stream is stopped, but we do NOT start streaming on an unreachable device.
    expect(mockAvMirror.stopAll).toHaveBeenCalledTimes(1);
    expect(mockAvMirror.startVideo).not.toHaveBeenCalled();
    expect(mockAvMirror.startAudio).not.toHaveBeenCalled();
  });

  it("leaves the mirror untouched when Live View is not active", async () => {
    const store = await import("@/lib/savedDevices/store");
    store.addSavedDevice({
      id: "device-backup",
      name: "Backup Lab",
      host: "backup-c64",
      httpPort: 8080,
      ftpPort: 2021,
      telnetPort: 2323,
      hasPassword: false,
    });
    mockVerifyCurrentConnectionTarget.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "U64E", hostname: "backup-lab", unique_id: "UID-BACKUP" },
    });
    // Live View off — nothing to stop or restart.
    mockAvMirror.videoLive = false;
    mockAvMirror.audioLive = false;

    const { useSavedDeviceSwitching } = await import("@/hooks/useSavedDeviceSwitching");
    const { result } = renderHook(() => useSavedDeviceSwitching(), { wrapper: createWrapper("/play") });

    await act(async () => {
      await result.current("device-backup");
    });

    expect(mockAvMirror.stopAll).not.toHaveBeenCalled();
    expect(mockAvMirror.startVideo).not.toHaveBeenCalled();
  });
});
