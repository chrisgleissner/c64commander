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
  gate: null as Promise<void> | null,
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
  getPasswordForDevice: vi.fn(async (deviceId: string) => {
    await secure.gate;
    return secure.byDevice[deviceId] ?? null;
  }),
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
    secure.gate = null;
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

  it("keeps the selected entry as the machine it was when another C64 answers at its address", async () => {
    servers({ "192.0.2.10": { password: "secret", info: { ...MINE, hostname: "c64u-bbbbbb", unique_id: "BBBBBB" } } });
    const { save, store, id } = await load();

    const outcome = await save.checkAndSaveHost("192.0.2.10", "192.0.2.10", { trigger: "manual" });

    expect(outcome).toMatchObject({ status: "saved", switchRequired: true });
    expect(outcome).not.toMatchObject({ deviceId: id });
    expect(store.getSavedDeviceById(id)).toMatchObject({
      lastKnownUniqueId: "AAAAAA",
      lastKnownHostname: MINE.hostname,
    });
  });

  it("sends no password to a recognized hostname on another HTTP port", async () => {
    const sent = servers({ "c64u-aaaaaa:8080": { password: "other", plain: true } });
    const { save } = await load();

    await save.checkAndSaveHost("c64u-aaaaaa:8080", "192.0.2.10", { trigger: "manual" });

    expect(sent).toEqual([{ host: "c64u-aaaaaa:8080", password: null }]);
  });

  it("sends no password to an address that two saved C64s share, whichever of them is selected", async () => {
    const sent = servers({ "192.0.2.10": { password: "secret", info: MINE } });
    const { save, store } = await load();
    store.addSavedDevice({
      id: "other-c64",
      name: "Other",
      host: "192.0.2.10",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: true,
      lastKnownProduct: "C64U",
      lastKnownHostname: "c64u-cccccc",
      lastKnownUniqueId: "CCCCCC",
    });

    await save.checkAndSaveHost("192.0.2.10", "192.0.2.10", { trigger: "manual" });

    expect(sent).toEqual([{ host: "192.0.2.10", password: null }]);
  });

  it("keeps a saved entry that never connected, and its password, when an unrelated address asks for a password", async () => {
    servers({ "192.0.2.99": { password: "other", plain: true } });
    const { save, store, id } = await load();
    store.updateSavedDevice(id, { lastSuccessfulConnectionAt: null });

    const outcome = await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { trigger: "manual" });

    expect(outcome).toMatchObject({ status: "needs-password", switchRequired: true });
    expect(store.getSavedDeviceById(id)).toMatchObject({ host: "192.0.2.10", hasPassword: true });
  });

  it("saves the address as its own entry when the selected entry holds a password but no known identity", async () => {
    const sent = servers({ "192.0.2.99": { info: MINE } });
    const { save, store, id } = await load();
    store.updateSavedDevice(id, { host: "192.0.2.11" });

    const outcome = await save.checkAndSaveHost("192.0.2.99", "192.0.2.11", { trigger: "manual" });

    expect(outcome).toMatchObject({ status: "saved", switchRequired: true });
    expect(outcome).not.toMatchObject({ deviceId: id });
    expect(store.getSavedDeviceById(id)).toMatchObject({ host: "192.0.2.11", hasPassword: true });
    expect(sent).toEqual([{ host: "192.0.2.99", password: null }]);
  });

  it("sends no password to a name that another saved C64 with a different machine identity also carries", async () => {
    const sent = servers({ [MINE.hostname]: { password: "secret", info: MINE } });
    const { save, store } = await load();
    store.addSavedDevice({
      id: "namesake",
      name: "Namesake",
      host: "192.0.2.30",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
      lastKnownProduct: "C64U",
      lastKnownHostname: MINE.hostname,
      lastKnownUniqueId: "DDDDDD",
    });

    await save.checkAndSaveHost(MINE.hostname, "192.0.2.10", { trigger: "manual" });

    expect(sent).toEqual([{ host: MINE.hostname, password: null }]);
  });

  it("sends nothing when the selected entry's address was edited while its password was being read", async () => {
    const sent = servers({ "192.0.2.10": { password: "secret", info: MINE } });
    const { save, store, id } = await load();
    let release: () => void = () => undefined;
    secure.gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const checking = save.checkAndSaveHost("192.0.2.10", "192.0.2.10", { trigger: "manual" });
    await vi.waitFor(() => expect(secure.gate).not.toBeNull());
    store.updateSavedDevice(id, { host: "192.0.2.50" });
    release();

    await expect(checking).resolves.toEqual({ status: "cancelled", host: "192.0.2.10" });
    expect(sent).toEqual([]);
  });

  it("sends nothing when the password of the selected entry is only read after the check ran out of time", async () => {
    vi.useFakeTimers();
    try {
      const sent = servers({ "192.0.2.10": { password: "secret", info: MINE } });
      const { save } = await load();
      let release: () => void = () => undefined;
      secure.gate = new Promise<void>((resolve) => {
        release = resolve;
      });

      const checking = save.checkAndSaveHost("192.0.2.10", "192.0.2.10", { trigger: "manual" });
      await vi.advanceTimersByTimeAsync(7_000);
      await expect(checking).resolves.toMatchObject({ status: "no-answer" });
      release();
      await vi.advanceTimersByTimeAsync(0);

      expect(sent).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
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
