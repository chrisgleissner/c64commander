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
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

vi.mock("@/lib/config/appSettings", () => ({
  loadAutomaticDemoModeEnabled: vi.fn(() => false),
  loadDebugLoggingEnabled: vi.fn(() => false),
  loadDiscoveryProbeTimeoutMs: vi.fn(() => 2500),
  loadStartupDiscoveryWindowMs: vi.fn(() => 600),
}));
vi.mock("@/lib/config/featureFlags", () => ({
  featureFlagManager: {
    load: vi.fn(async () => undefined),
    getSnapshot: () => ({ flags: { demo_mode_enabled: false } }),
  },
}));
vi.mock("@/lib/fuzz/fuzzMode", () => ({
  applyFuzzModeDefaults: vi.fn(),
  isFuzzModeEnabled: vi.fn(() => false),
  getFuzzMockBaseUrl: vi.fn(() => null),
}));
vi.mock("@/lib/smoke/smokeMode", () => ({
  initializeSmokeMode: vi.fn(async () => null),
  getSmokeConfig: vi.fn(() => null),
  isSmokeModeEnabled: vi.fn(() => false),
  isSmokeReadOnlyEnabled: vi.fn(() => true),
  recordSmokeStatus: vi.fn(async () => undefined),
}));
vi.mock("@/lib/mock/mockServer", () => ({
  startMockServer: vi.fn(async () => {
    throw new Error("The simulated device is not part of this test.");
  }),
  stopMockServer: vi.fn(async () => undefined),
  isSimulatedDeviceAvailable: vi.fn(() => false),
  getActiveMockBaseUrl: vi.fn(() => null),
  getActiveMockFtpPort: vi.fn(() => null),
  getActiveMockToken: vi.fn(() => null),
}));
const secure = vi.hoisted(() => ({
  setPasswordForDevice: vi.fn(async () => undefined),
  clearPasswordForDevice: vi.fn(async () => undefined),
}));

vi.mock("@/lib/secureStorage", () => ({
  getPassword: vi.fn(async () => null),
  getPasswordForDevice: vi.fn(async () => null),
  setPasswordForDevice: secure.setPasswordForDevice,
  clearPasswordForDevice: secure.clearPasswordForDevice,
  setPassword: vi.fn(async () => undefined),
  clearPassword: vi.fn(async () => undefined),
  hasStoredPasswordFlag: vi.fn(() => false),
  getCachedPassword: vi.fn(() => null),
}));
vi.mock("@/lib/playback/activePlaybackSession", () => ({
  hasActivePlaybackToStop: () => false,
  stopActivePlaybackBeforeDeviceSwitch: vi.fn(),
}));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));
vi.mock("@/lib/uiErrors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/uiErrors")>()),
  reportUserError: vi.fn(),
}));

const found = {
  id: "id:AAAAAA",
  address: "192.0.2.10",
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  hostname: "c64u-aaaaaa",
  uniqueId: "AAAAAA",
  requiresPassword: false,
} as unknown as DeviceDiscoveryCandidate;

const FOUND_HOST = "192.0.2.10";
const answer = { product: "C64 Ultimate", hostname: "c64u-aaaaaa", unique_id: "AAAAAA", errors: [] };

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter>
    <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
  </MemoryRouter>
);

describe("connecting to a found C64 with the real saved-device switch and connection manager", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    secure.setPasswordForDevice.mockClear();
    secure.clearPasswordForDevice.mockClear();
  });

  const respondWith = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const startConnection = async (
    isCurrent: () => boolean,
    options: { password?: string; foundHostAnswers?: boolean; holdFirstAnswer?: boolean } = {},
  ) => {
    const { foundHostAnswers = true, holdFirstAnswer = false } = options;
    let releaseFirstAnswer: (() => void) | null = null;
    let held = holdFirstAnswer;
    const probedHosts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const host = new URL(String(input)).host;
        probedHosts.push(host);
        if (host !== FOUND_HOST || !foundHostAnswers) throw new TypeError("Failed to fetch");
        if (held) {
          held = false;
          await new Promise<void>((resolve) => {
            releaseFirstAnswer = resolve;
          });
        }
        return respondWith(200, answer);
      }),
    );
    const manager = await import("@/lib/connection/connectionManager");
    const store = await import("@/lib/savedDevices/store");
    const api = await import("@/lib/c64api");
    await manager.initializeConnectionManager();
    const before = {
      ids: store.getSavedDevicesSnapshot().devices.map((device) => device.id),
      selectedId: store.getSelectedSavedDevice()!.id,
      host: api.getC64APIConfigSnapshot().deviceHost,
      state: manager.getConnectionSnapshot().state,
    };
    const { useConnectDiscoveredDevice } = await import("@/hooks/useConnectDiscoveredDevice");
    const onConnected = vi.fn();
    const { result } = renderHook(() => useConnectDiscoveredDevice(onConnected), { wrapper });
    let outcome: Promise<string>;
    await act(async () => {
      outcome = result.current.connectCandidate(found, options.password, { isCurrent });
    });
    return {
      manager,
      store,
      api,
      before,
      onConnected,
      probedHosts,
      releaseFirstAnswer: () => releaseFirstAnswer?.(),
      outcome: outcome!,
    };
  };

  it("records the identity and the time of the connection when the attempt is still wanted", async () => {
    const { manager, store, api, onConnected, outcome } = await startConnection(() => true);

    await expect(outcome).resolves.toBe("connected");
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(store.getSelectedSavedDevice()).toMatchObject({ lastKnownUniqueId: "AAAAAA" });
    expect(store.getSelectedSavedDevice()?.lastSuccessfulConnectionAt).not.toBeNull();
    expect(api.getC64APIConfigSnapshot().deviceHost).toBe(FOUND_HOST);
    expect(manager.getConnectionSnapshot().state).toBe("REAL_CONNECTED");
  });

  it("changes nothing when the attempt was given up while the C64 was still being asked", async () => {
    let current = true;
    const { manager, store, api, before, onConnected, probedHosts, releaseFirstAnswer, outcome } =
      await startConnection(() => current, { holdFirstAnswer: true });
    await waitFor(() => expect(probedHosts).toContain(FOUND_HOST));
    const publishedStates: string[] = [];
    manager.subscribeConnection(() => publishedStates.push(manager.getConnectionSnapshot().state));
    current = false;

    await act(async () => {
      releaseFirstAnswer();
      await outcome;
    });

    await expect(outcome).resolves.toBe("canceled");
    expect(onConnected).not.toHaveBeenCalled();
    const after = store.getSavedDevicesSnapshot();
    expect(after.devices.map((device) => device.id)).toEqual(before.ids);
    expect(after.selectedDeviceId).toBe(before.selectedId);
    expect(api.getC64APIConfigSnapshot().deviceHost).toBe(before.host);
    expect(Object.values(after.runtimeStatuses)).not.toContain("verifying");
    expect(publishedStates).toEqual([]);
    expect(manager.getConnectionSnapshot().state).toBe(before.state);
    expect(secure.setPasswordForDevice).not.toHaveBeenCalled();
  });

  it("saves nothing and stores no password when the C64 does not answer the check", async () => {
    const { manager, store, api, before, outcome } = await startConnection(() => true, {
      password: "secret",
      foundHostAnswers: false,
    });

    await expect(outcome).resolves.toBe("failed");
    expect(store.getSavedDevicesSnapshot().devices.map((device) => device.id)).toEqual(before.ids);
    expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe(before.selectedId);
    expect(api.getC64APIConfigSnapshot().deviceHost).toBe(before.host);
    expect(manager.getConnectionSnapshot().state).toBe(before.state);
    expect(secure.setPasswordForDevice).not.toHaveBeenCalled();
  });

  it("stores the password after the connection works, and marks the entry only then", async () => {
    const { store, outcome } = await startConnection(() => true, { password: "secret" });

    await expect(outcome).resolves.toBe("connected");
    expect(secure.setPasswordForDevice).toHaveBeenCalledWith(store.getSelectedSavedDevice()!.id, "secret");
    expect(store.getSelectedSavedDevice()?.hasPassword).toBe(true);
  });

  it("stays connected and tells the user when the password cannot be stored", async () => {
    secure.setPasswordForDevice.mockRejectedValueOnce(new Error("keystore unavailable"));
    const { manager, store, outcome } = await startConnection(() => true, { password: "secret" });

    await expect(outcome).resolves.toBe("connected");
    expect(manager.getConnectionSnapshot().state).toBe("REAL_CONNECTED");
    expect(store.getSelectedSavedDevice()?.hasPassword).toBe(false);
    const { toast } = await import("@/hooks/use-toast");
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Password not saved" }));
  });
});
