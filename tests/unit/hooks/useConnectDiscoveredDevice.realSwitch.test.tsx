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

  const startConnection = async (isCurrent: () => boolean) => {
    let answerFoundHost!: (response: Response) => void;
    const probedHosts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const host = new URL(String(input)).host;
        probedHosts.push(host);
        if (host !== FOUND_HOST) throw new TypeError("Failed to fetch");
        return new Promise<Response>((resolve) => {
          answerFoundHost = resolve;
        });
      }),
    );
    const manager = await import("@/lib/connection/connectionManager");
    const store = await import("@/lib/savedDevices/store");
    const api = await import("@/lib/c64api");
    await manager.initializeConnectionManager();
    const original = { id: store.getSelectedSavedDevice()!.id, host: api.getC64APIConfigSnapshot().deviceHost };
    const { useConnectDiscoveredDevice } = await import("@/hooks/useConnectDiscoveredDevice");
    const onConnected = vi.fn();
    const { result } = renderHook(() => useConnectDiscoveredDevice(onConnected), { wrapper });
    let outcome: Promise<string>;
    await act(async () => {
      outcome = result.current.connectCandidate(found, undefined, { isCurrent });
    });
    await waitFor(() => expect(probedHosts).toContain(FOUND_HOST));
    const respond = () =>
      answerFoundHost(
        new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } }),
      );
    return { manager, store, api, original, onConnected, respond, outcome: outcome! };
  };

  it("records the identity and the time of the connection when the attempt is still wanted", async () => {
    const { manager, store, api, onConnected, respond, outcome } = await startConnection(() => true);

    await act(async () => {
      respond();
      await outcome;
    });

    await expect(outcome).resolves.toBe("connected");
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(store.getSelectedSavedDevice()).toMatchObject({ lastKnownUniqueId: "AAAAAA" });
    expect(store.getSelectedSavedDevice()?.lastSuccessfulConnectionAt).not.toBeNull();
    expect(api.getC64APIConfigSnapshot().deviceHost).toBe(FOUND_HOST);
    expect(manager.getConnectionSnapshot().state).toBe("REAL_CONNECTED");
  });

  it("leaves the earlier device selected, targeted and not verifying when the attempt was given up before the answer came", async () => {
    let current = true;
    const { manager, store, api, original, onConnected, respond, outcome } = await startConnection(() => current);
    expect(store.getSelectedSavedDevice()?.id).not.toBe(original.id);
    const publishedStates: string[] = [];
    manager.subscribeConnection(() => publishedStates.push(manager.getConnectionSnapshot().state));
    current = false;

    await act(async () => {
      respond();
      await outcome;
    });

    await expect(outcome).resolves.toBe("canceled");
    expect(onConnected).not.toHaveBeenCalled();
    const after = store.getSavedDevicesSnapshot();
    expect(after.selectedDeviceId).toBe(original.id);
    expect(api.getC64APIConfigSnapshot().deviceHost).toBe(original.host);
    expect(Object.values(after.runtimeStatuses)).not.toContain("verifying");
    expect(after.devices.some((device) => device.lastKnownUniqueId === "AAAAAA")).toBe(false);
    expect(Object.values(after.verifiedByDeviceId).some((verified) => verified?.uniqueId === "AAAAAA")).toBe(false);
    expect(publishedStates).not.toContain("REAL_CONNECTED");
    expect(manager.getConnectionSnapshot().deviceInfo?.unique_id).not.toBe("AAAAAA");
  });

  it("removes the entry it saved and puts the password back when the attempt is given up while the password is being stored", async () => {
    const store = await import("@/lib/savedDevices/store");
    const { useConnectDiscoveredDevice } = await import("@/hooks/useConnectDiscoveredDevice");
    const fetchMock = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchMock);
    const entriesBefore = store.getSavedDevicesSnapshot().devices.map((device) => device.id);
    let current = true;
    secure.setPasswordForDevice.mockImplementationOnce(async () => {
      current = false;
    });
    const { result } = renderHook(() => useConnectDiscoveredDevice(vi.fn()), { wrapper });
    let outcome = "";

    await act(async () => {
      outcome = await result.current.connectCandidate({ ...found, requiresPassword: false }, "secret", {
        isCurrent: () => current,
      });
    });

    expect(outcome).toBe("canceled");
    expect(store.getSavedDevicesSnapshot().devices.map((device) => device.id)).toEqual(entriesBefore);
    expect(secure.clearPasswordForDevice).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
