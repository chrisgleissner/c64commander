/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const discovery = vi.hoisted(() => ({ candidates: [] as unknown[] }));
const secure = vi.hoisted(() => ({ password: null as string | null }));

vi.mock("@/lib/deviceDiscovery/discoveryManager", async () => {
  const actual = await vi.importActual<typeof import("@/lib/deviceDiscovery/discoveryManager")>(
    "@/lib/deviceDiscovery/discoveryManager",
  );
  return {
    ...actual,
    startDeviceDiscovery: vi.fn(async () => ({
      candidates: discovery.candidates,
      scannedHosts: 0,
      elapsedMs: 0,
      unsupported: false,
    })),
  };
});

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

vi.mock("@/lib/secureStorage", () => ({
  getPassword: vi.fn(async () => secure.password),
  getPasswordForDevice: vi.fn(async () => secure.password),
  setPassword: vi.fn(async () => undefined),
  clearPassword: vi.fn(async () => undefined),
  hasStoredPasswordFlag: vi.fn(() => Boolean(secure.password)),
  getCachedPassword: vi.fn(() => secure.password),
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

type Answer = { product?: string; hostname?: string; unique_id?: string; password?: string };

const answering = (byHost: Record<string, Answer>) =>
  vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const answer = byHost[url.host];
    if (!answer) throw new TypeError("Failed to fetch");
    const sent = new Headers(init?.headers).get("X-Password");
    if (answer.password && sent !== answer.password) {
      return new Response(JSON.stringify({ errors: ["Unauthorized"] }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }
    const { password: _password, ...info } = answer;
    return new Response(JSON.stringify({ firmware_version: "1.1.0", ...info, errors: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

const candidate = (overrides: Partial<DeviceDiscoveryCandidate> = {}): DeviceDiscoveryCandidate => ({
  id: "id:5d4e12",
  address: "192.0.2.50",
  host: null,
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  firmwareVersion: "1.1.0",
  fpgaVersion: "122",
  coreVersion: "1.49",
  hostname: "c64u-5d4e12",
  uniqueId: "5D4E12",
  requiresPassword: false,
  alreadySavedDeviceId: null,
  confidence: "verified",
  lastSeenAt: "2026-12-17T00:00:00.000Z",
  ...overrides,
});

const load = async () => {
  vi.resetModules();
  const manager = await import("@/lib/connection/connectionManager");
  const store = await import("@/lib/savedDevices/store");
  const discoveryManager = await import("@/lib/deviceDiscovery/discoveryManager");
  await manager.initializeConnectionManager();
  return { manager, store, discoveryManager };
};

const selectedStamp = (store: Awaited<ReturnType<typeof load>>["store"]) =>
  store.getSelectedSavedDevice()?.lastSuccessfulConnectionAt ?? null;

describe("which connections count as having connected", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    discovery.candidates = [];
    secure.password = null;
  });

  it("does not count a device found in a search, and counts it once the app has connected to it", async () => {
    const fetchMock = answering({
      "192.0.2.50": { product: "C64 Ultimate", hostname: "c64u-5d4e12", unique_id: "5D4E12" },
    });
    vi.stubGlobal("fetch", fetchMock);
    const { manager, store, discoveryManager } = await load();

    discoveryManager.persistDiscoveredDevice(candidate(), { select: true });
    expect(selectedStamp(store)).toBeNull();
    expect(store.getSelectedSavedDevice()).toMatchObject({ host: "192.0.2.50", lastKnownUniqueId: "5D4E12" });

    await manager.discoverConnection("manual");

    expect(manager.getConnectionSnapshot().state).toBe("REAL_CONNECTED");
    expect(selectedStamp(store)).toEqual(expect.any(String));
  });

  it("counts a device that reports a product the app does not recognize", async () => {
    vi.stubGlobal("fetch", answering({ "192.0.2.50": { product: "Some Future Ultimate", unique_id: "FUT001" } }));
    const { manager, store, discoveryManager } = await load();
    discoveryManager.persistDiscoveredDevice(candidate({ product: "Some Future Ultimate", uniqueId: "FUT001" }), {
      select: true,
    });

    await manager.discoverConnection("manual");

    expect(manager.getConnectionSnapshot().state).toBe("REAL_CONNECTED");
    expect(selectedStamp(store)).toEqual(expect.any(String));
  });

  it("counts a device that reports no unique id and no hostname", async () => {
    vi.stubGlobal("fetch", answering({ "192.0.2.50": { product: "C64 Ultimate" } }));
    const { manager, store, discoveryManager } = await load();
    discoveryManager.persistDiscoveredDevice(candidate({ hostname: null, uniqueId: null }), { select: true });

    await manager.discoverConnection("manual");

    expect(selectedStamp(store)).toEqual(expect.any(String));
  });

  it("counts an Ultimate-II+ cartridge", async () => {
    vi.stubGlobal("fetch", answering({ "192.0.2.60": { product: "Ultimate II+", unique_id: "U2CART" } }));
    const { manager, store, discoveryManager } = await load();
    discoveryManager.persistDiscoveredDevice(
      candidate({ address: "192.0.2.60", product: "Ultimate II+", uniqueId: "U2CART", hostname: "ultimate-iip" }),
      { select: true },
    );

    await manager.discoverConnection("manual");

    expect(selectedStamp(store)).toEqual(expect.any(String));
  });

  it("does not count a password-protected device until the right password is used", async () => {
    vi.stubGlobal(
      "fetch",
      answering({ "192.0.2.50": { product: "C64 Ultimate", unique_id: "5D4E12", password: "secret" } }),
    );
    secure.password = "wrong";
    const { manager, store, discoveryManager } = await load();
    discoveryManager.persistDiscoveredDevice(candidate({ requiresPassword: true }), {
      select: true,
      passwordPresent: true,
    });

    await manager.discoverConnection("manual");
    expect(manager.getConnectionSnapshot().state).not.toBe("REAL_CONNECTED");
    expect(selectedStamp(store)).toBeNull();

    secure.password = "secret";
    await manager.discoverConnection("manual");
    expect(manager.getConnectionSnapshot().state).toBe("REAL_CONNECTED");
    expect(selectedStamp(store)).toEqual(expect.any(String));
  });

  it("counts an address typed by hand once a device answers there", async () => {
    vi.stubGlobal("fetch", answering({ "192.0.2.99": { product: "C64 Ultimate", unique_id: "TYPED1" } }));
    const { manager, store } = await load();
    const { updateC64APIConfig, buildBaseUrlFromDeviceHost } = await import("@/lib/c64api");
    updateC64APIConfig(buildBaseUrlFromDeviceHost("192.0.2.99"), undefined, "192.0.2.99");
    expect(selectedStamp(store)).toBeNull();

    await manager.discoverConnection("manual");

    expect(manager.getConnectionSnapshot().state).toBe("REAL_CONNECTED");
    expect(selectedStamp(store)).toEqual(expect.any(String));
  });

  it("counts the saved device it falls back to when the selected one does not answer", async () => {
    vi.stubGlobal("fetch", answering({ "192.0.2.70": { product: "C64 Ultimate", unique_id: "SPARE1" } }));
    const { manager, store } = await load();
    const selectedId = store.getSelectedSavedDevice()!.id;
    store.updateSavedDevice(selectedId, { host: "192.0.2.1" });
    store.updateSavedDevice(selectedId, { lastKnownUniqueId: "SPARE1" });
    store.addSavedDevice({
      id: "spare",
      name: "Spare",
      host: "192.0.2.70",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      lastKnownProduct: "C64U",
      lastKnownHostname: null,
      lastKnownUniqueId: "SPARE1",
      hasPassword: false,
    });

    await manager.discoverConnection("manual");

    expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe("spare");
    expect(store.getSavedDeviceById("spare")?.lastSuccessfulConnectionAt).toEqual(expect.any(String));
  });

  it("does not count the newly selected device when the previous device's reply with an unknown product arrives during a switch", async () => {
    vi.stubGlobal("fetch", answering({ "192.0.2.1": { product: "Some Future Ultimate", unique_id: "OLD001" } }));
    const { manager, store } = await load();
    const oldDeviceId = store.getSelectedSavedDevice()!.id;
    store.updateSavedDevice(oldDeviceId, { host: "192.0.2.1" });
    await manager.discoverConnection("manual");
    expect(manager.getConnectionSnapshot().state).toBe("REAL_CONNECTED");
    store.addSavedDevice({
      id: "next",
      name: "Next",
      host: "192.0.2.80",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      lastKnownProduct: null,
      lastKnownHostname: null,
      lastKnownUniqueId: null,
      hasPassword: false,
    });

    store.selectSavedDevice("next");
    manager.setSavedDeviceSwitchProbeWindow(true);
    manager.noteReachable("192.0.2.1", "rest", { product: "Some Future Ultimate", unique_id: "OLD001" } as never);

    expect(store.getSavedDeviceById("next")?.lastSuccessfulConnectionAt ?? null).toBeNull();
  });

  it("does not count a device that never answered when the selection changes while the probe of another one runs", async () => {
    let answerOldDevice: () => void = () => undefined;
    const oldDeviceAnswers = new Promise<void>((resolve) => (answerOldDevice = resolve));
    const reply = answering({ "192.0.2.1": { product: "C64 Ultimate", unique_id: "OLD001" } });
    const probed = vi.fn();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input)).host === "192.0.2.1") {
        probed();
        await oldDeviceAnswers;
      }
      return reply(input, init);
    });
    const { manager, store } = await load();
    store.updateSavedDevice(store.getSelectedSavedDevice()!.id, { host: "192.0.2.1" });
    store.addSavedDevice({
      id: "other",
      name: "Other",
      host: "192.0.2.90",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      lastKnownProduct: null,
      lastKnownHostname: null,
      lastKnownUniqueId: null,
      hasPassword: false,
    });

    const attempt = manager.discoverConnection("manual");
    await vi.waitFor(() => expect(probed).toHaveBeenCalled());
    store.selectSavedDevice("other");
    answerOldDevice();
    await attempt;

    expect(store.getSavedDeviceById("other")?.lastSuccessfulConnectionAt ?? null).toBeNull();
  });
});
