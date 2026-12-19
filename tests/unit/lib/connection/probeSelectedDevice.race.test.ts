/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const secure = vi.hoisted(() => ({
  passwords: {} as Record<string, string>,
  gate: null as Promise<void> | null,
  selectedAtRead: null as (() => string | null) | null,
}));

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
vi.mock("@/lib/secureStorage", () => ({
  getPassword: vi.fn(async () => {
    const owner = secure.selectedAtRead?.() ?? null;
    await secure.gate;
    return owner ? (secure.passwords[owner] ?? null) : null;
  }),
  getPasswordForDevice: vi.fn(async (deviceId: string) => secure.passwords[deviceId] ?? null),
  setPassword: vi.fn(async () => undefined),
  clearPassword: vi.fn(async () => undefined),
  hasStoredPasswordFlag: vi.fn(() => true),
  getCachedPassword: vi.fn(() => null),
}));

const load = async () => {
  vi.resetModules();
  const manager = await import("@/lib/connection/connectionManager");
  const store = await import("@/lib/savedDevices/store");
  await manager.initializeConnectionManager();
  const idA = store.getSelectedSavedDevice()!.id;
  store.updateSavedDevice(idA, { host: "192.0.2.10", hasPassword: true });
  store.addSavedDevice({
    id: "b",
    name: "B",
    host: "192.0.2.20",
    httpPort: 80,
    ftpPort: 21,
    telnetPort: 23,
    hasPassword: false,
  });
  secure.passwords[idA] = "secret-of-a";
  secure.selectedAtRead = () => store.getSelectedSavedDevice()?.id ?? null;
  return { manager, store, idA };
};

describe("a probe of the selected C64 while its password is being read", () => {
  beforeEach(() => {
    localStorage.clear();
    secure.passwords = {};
    secure.gate = null;
  });

  it("sends nothing when another saved C64 was selected during the read", async () => {
    const sent: Array<{ host: string; password: string | null }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        sent.push({ host: new URL(String(input)).host, password: new Headers(init?.headers).get("X-Password") });
        return new Response(JSON.stringify({ errors: [] }), { status: 200 });
      }),
    );
    const { manager, store } = await load();
    let release: () => void = () => undefined;
    secure.gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const probing = manager.probeSelectedDevice();
    store.selectSavedDevice("b");
    release();

    await expect(probing).resolves.toBe("selection-changed");
    expect(sent).toEqual([]);
  });
});
