/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_MODE_CHOSEN_SESSION_KEY } from "@/lib/connection/demoModeSession";

const startDeviceDiscovery = vi.fn(async () => ({
  candidates: [],
  scannedHosts: 0,
  elapsedMs: 0,
  unsupported: false,
}));

vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  isDeviceDiscoveryRunning: () => false,
  startDeviceDiscovery,
  persistDiscoveredDevice: vi.fn(),
  discardDeviceDiscovery: vi.fn(),
}));

vi.mock("@/lib/config/appSettings", () => ({
  loadAutomaticDemoModeEnabled: vi.fn(() => true),
  loadDebugLoggingEnabled: vi.fn(() => false),
  loadDiscoveryProbeTimeoutMs: vi.fn(() => 2500),
  loadStartupDiscoveryWindowMs: vi.fn(() => 600),
}));

vi.mock("@/lib/config/featureFlags", () => ({
  featureFlagManager: {
    load: vi.fn(async () => undefined),
    getSnapshot: () => ({ flags: { demo_mode_enabled: true } }),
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
  getPassword: vi.fn(async () => null),
  getPasswordForDevice: vi.fn(async () => null),
  setPassword: vi.fn(async () => undefined),
  clearPassword: vi.fn(async () => undefined),
  hasStoredPasswordFlag: vi.fn(() => false),
  getCachedPassword: vi.fn(() => null),
}));

const startMockServer = vi.fn(async () => ({ baseUrl: "http://127.0.0.1:45999", ftpPort: 1, token: "t" }));
const stopMockServer = vi.fn(async () => undefined);
vi.mock("@/lib/mock/mockServer", () => ({
  startMockServer,
  stopMockServer,
  isSimulatedDeviceAvailable: vi.fn(() => true),
  getActiveMockBaseUrl: vi.fn(() => null),
  getActiveMockFtpPort: vi.fn(() => null),
  getActiveMockToken: vi.fn(() => null),
}));

const platform = vi.hoisted(() => ({ online: true }));
vi.mock("@/lib/native/platform", () => ({
  isNativePlatform: () => true,
  getPlatform: () => "android",
}));

vi.mock("@/lib/native/deviceDiscovery", () => ({
  DeviceDiscovery: { getNetworkStatus: async () => ({ online: platform.online, supported: true }) },
}));

const loadManager = async () => {
  vi.resetModules();
  const manager = await import("@/lib/connection/connectionManager");
  const welcome = await import("@/lib/welcome/welcomeSession");
  const states: string[] = [];
  manager.subscribeConnection(() => states.push(manager.getConnectionSnapshot().state));
  return { manager, welcome, states };
};

describe("connection manager during the welcome", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    platform.online = true;
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    startDeviceDiscovery.mockClear();
    startMockServer.mockClear();
  });

  it("offers Demo Mode on a failed first connection when no welcome is open", async () => {
    const { manager } = await loadManager();
    await manager.initializeConnectionManager();

    await manager.discoverConnection("manual");

    expect(manager.getConnectionSnapshot().state).toBe("DEMO_ACTIVE");
    expect(manager.getConnectionSnapshot().demoInterstitialVisible).toBe(true);
  });

  it("stays offline, with no Demo Mode offer, when the first connection fails while the welcome is open", async () => {
    const { manager, welcome, states } = await loadManager();
    await manager.initializeConnectionManager();
    welcome.beginWelcomeIfDue();

    await manager.discoverConnection("manual");

    expect(manager.getConnectionSnapshot().state).toBe("OFFLINE_NO_DEMO");
    expect(manager.getConnectionSnapshot().demoInterstitialVisible).toBe(false);
    expect(states).not.toContain("DEMO_ACTIVE");
    expect(startMockServer).not.toHaveBeenCalled();
  });

  it("stays offline on a phone with no network while the welcome is open", async () => {
    platform.online = false;
    const { manager, welcome, states } = await loadManager();
    await manager.initializeConnectionManager();
    welcome.beginWelcomeIfDue();

    await manager.discoverConnection("manual");

    expect(manager.getConnectionSnapshot().state).toBe("OFFLINE_NO_DEMO");
    expect(manager.getConnectionSnapshot().demoInterstitialVisible).toBe(false);
    expect(states).not.toContain("DEMO_ACTIVE");
  });

  it("still enters Demo Mode when the person chooses it in the welcome", async () => {
    const { manager, welcome } = await loadManager();
    await manager.initializeConnectionManager();
    welcome.beginWelcomeIfDue();

    await manager.pinDemoModeByUserChoice();

    expect(manager.getConnectionSnapshot().state).toBe("DEMO_ACTIVE");
    expect(manager.getConnectionSnapshot().demoInterstitialVisible).toBe(false);
  });
});

describe("connection manager on later launches after the welcome", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    platform.online = true;
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    startMockServer.mockClear();
  });

  const launchAfterWelcome = async (choice: "c64" | "demo" | null) => {
    localStorage.setItem("c64u_welcome_state:v1", JSON.stringify({ completedAt: null, skippedAt: 1, choice }));
    const { manager } = await loadManager();
    await manager.initializeConnectionManager();
    await manager.discoverConnection("manual");
    return manager.getConnectionSnapshot();
  };

  it("makes no Demo Mode offer to somebody who said they own a C64 and has never connected", async () => {
    const snapshot = await launchAfterWelcome("c64");

    expect(snapshot.state).toBe("OFFLINE_NO_DEMO");
    expect(snapshot.demoInterstitialVisible).toBe(false);
    expect(startMockServer).not.toHaveBeenCalled();
  });

  it("withholds the offer after the person backed out of Demo Mode and chose to connect a C64", async () => {
    sessionStorage.setItem(DEMO_MODE_CHOSEN_SESSION_KEY, "1");
    const snapshot = await launchAfterWelcome("c64");

    expect(snapshot.state).toBe("OFFLINE_NO_DEMO");
    expect(snapshot.demoInterstitialVisible).toBe(false);
  });

  it.each(["demo", null] as const)("still makes the Demo Mode offer when the welcome choice was %s", async (choice) => {
    const snapshot = await launchAfterWelcome(choice);

    expect(snapshot.state).toBe("DEMO_ACTIVE");
    expect(snapshot.demoInterstitialVisible).toBe(true);
  });
});
