/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const secure = vi.hoisted(() => ({
  byDevice: {} as Record<string, string>,
  clearPassword: vi.fn(async () => undefined),
  setPassword: vi.fn(async () => undefined),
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
  getPassword: vi.fn(async () => null),
  getPasswordForDevice: vi.fn(async (deviceId: string) => secure.byDevice[deviceId] ?? null),
  setPassword: (...args: unknown[]) => (secure.setPassword as (...a: unknown[]) => unknown)(...args),
  clearPassword: (...args: unknown[]) => (secure.clearPassword as (...a: unknown[]) => unknown)(...args),
  hasStoredPasswordFlag: vi.fn(() => true),
  getCachedPassword: vi.fn(() => null),
}));

type Server = { password?: string; info?: Record<string, string>; plain?: boolean };

const servers = (byHost: Record<string, Server>) => {
  const sent: Array<{ host: string; password: string | null }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const server = byHost[url.host];
    if (!server) throw new TypeError("Failed to fetch");
    const password = new Headers(init?.headers).get("X-Password");
    sent.push({ host: url.host, password });
    if (server.password && password !== server.password) {
      return new Response(JSON.stringify({ errors: ["Unauthorized"] }), { status: 401 });
    }
    return new Response(JSON.stringify({ errors: [], ...server.info }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return sent;
};

const MINE = { product: "C64 Ultimate", hostname: "c64u-aaaaaa", unique_id: "AAAAAA" };

const load = async () => {
  vi.resetModules();
  const save = await import("@/lib/connection/checkedHostSave");
  const manager = await import("@/lib/connection/connectionManager");
  const store = await import("@/lib/savedDevices/store");
  await manager.initializeConnectionManager();
  const id = store.getSelectedSavedDevice()!.id;
  store.updateSavedDevice(id, { host: "192.0.2.10", hasPassword: true });
  store.updateSavedDevice(id, {
    lastKnownProduct: "C64U",
    lastKnownHostname: MINE.hostname,
    lastKnownUniqueId: MINE.unique_id,
    lastSuccessfulConnectionAt: "2026-12-01T10:00:00.000Z",
  });
  secure.byDevice[id] = "secret";
  return { save, store, id };
};

describe("which password a typed address receives, seen at the transport", () => {
  beforeEach(() => {
    localStorage.clear();
    secure.byDevice = {};
    secure.clearPassword.mockClear();
    secure.setPassword.mockClear();
  });

  it("sends no password to an unrelated server that asks for one", async () => {
    const sent = servers({ "192.0.2.99": { password: "other", plain: true } });
    const { save } = await load();

    const outcome = await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { trigger: "manual" });

    expect(outcome).toMatchObject({ status: "needs-password", switchRequired: true });
    expect(sent).toEqual([{ host: "192.0.2.99", password: null }]);
  });

  it("sends the saved password to the address the selected device already has", async () => {
    const sent = servers({ "192.0.2.10": { password: "secret", info: MINE } });
    const { save, id } = await load();

    const outcome = await save.checkAndSaveHost("192.0.2.10", "192.0.2.10", { trigger: "manual" });

    expect(outcome).toMatchObject({ status: "saved", deviceId: id, switchRequired: false });
    expect(sent).toEqual([{ host: "192.0.2.10", password: "secret" }]);
  });

  it("sends no password when the address is saved as another device, even for the selected device's own address", async () => {
    const sent = servers({ "192.0.2.10": { password: "secret", info: MINE } });
    const { save } = await load();

    await save.checkAndSaveHost("192.0.2.10", "192.0.2.10", { trigger: "manual", asNewDevice: true });

    expect(sent).toEqual([{ host: "192.0.2.10", password: null }]);
  });

  it("does not clear the stored password when the address changes while the password cache is cold", async () => {
    servers({ "192.0.2.99": { info: MINE } });
    const { save, id, store } = await load();

    await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { trigger: "manual" });

    expect(secure.clearPassword).not.toHaveBeenCalled();
    expect(secure.setPassword).not.toHaveBeenCalled();
    expect(store.getSavedDeviceById(id)).toMatchObject({ host: "192.0.2.99", hasPassword: true });
  });
});
