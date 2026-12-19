/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const routing = vi.hoisted(() => ({ hosts: [] as string[], release: undefined as (() => void) | undefined }));

vi.mock("../../../src/lib/native/platform", async () => {
  const actual = await vi.importActual<typeof import("../../../src/lib/native/platform")>(
    "../../../src/lib/native/platform",
  );
  return { ...actual, getPlatform: () => "android" };
});

vi.mock("../../../src/lib/connection/c64Routing", () => ({
  withProbeRouting: async <T>(host: string, task: () => Promise<T>) => {
    routing.hosts.push(host);
    await new Promise<void>((resolve) => {
      routing.release = resolve;
    });
    return task();
  },
}));

vi.mock("../../../src/lib/config/appSettings", () => ({
  loadAutomaticDemoModeEnabled: vi.fn(() => false),
  loadDebugLoggingEnabled: vi.fn(() => false),
  loadDiscoveryProbeTimeoutMs: vi.fn(() => 2500),
  loadStartupDiscoveryWindowMs: vi.fn(() => 600),
}));

vi.mock("../../../src/lib/config/featureFlags", () => ({
  featureFlagManager: {
    load: vi.fn(async () => undefined),
    getSnapshot: vi.fn(() => ({ flags: { demo_mode_enabled: false } })),
  },
}));

vi.mock("../../../src/lib/fuzz/fuzzMode", () => ({
  applyFuzzModeDefaults: vi.fn(),
  isFuzzModeEnabled: vi.fn(() => false),
  getFuzzMockBaseUrl: vi.fn(() => null),
}));

vi.mock("../../../src/lib/smoke/smokeMode", () => ({
  initializeSmokeMode: vi.fn(async () => null),
  getSmokeConfig: vi.fn(() => null),
  isSmokeModeEnabled: vi.fn(() => false),
  isSmokeReadOnlyEnabled: vi.fn(() => true),
  recordSmokeStatus: vi.fn(async () => undefined),
}));

vi.mock("../../../src/lib/secureStorage", () => ({
  getPassword: vi.fn(async () => null),
  setPassword: vi.fn(async () => undefined),
  clearPassword: vi.fn(async () => undefined),
  hasStoredPasswordFlag: vi.fn(() => false),
  getCachedPassword: vi.fn(() => null),
}));

describe("manual recovery probe of the connection manager on Android", () => {
  beforeEach(() => {
    localStorage.clear();
    routing.hosts.length = 0;
    routing.release = undefined;
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sends no request to the saved C64 until the app is routed to the network that holds its name", async () => {
    const { discoverConnection, initializeConnectionManager } =
      await import("../../../src/lib/connection/connectionManager");
    const { addSavedDevice, selectSavedDevice } = await import("../../../src/lib/savedDevices/store");
    addSavedDevice({
      id: "saved",
      name: "Saved",
      host: "c64u.fritz.box",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    selectSavedDevice("saved");
    localStorage.setItem("c64u_device_host", "c64u.fritz.box");
    await initializeConnectionManager();
    vi.mocked(fetch).mockClear();

    const discovery = discoverConnection("manual");
    await vi.advanceTimersByTimeAsync(500);

    expect(routing.hosts).toEqual(["c64u.fritz.box"]);
    expect(fetch).not.toHaveBeenCalled();
    routing.release?.();
    await vi.advanceTimersByTimeAsync(10_000);
    await discovery;
    expect(fetch).toHaveBeenCalled();
  });

  it("checks a newly selected C64 only once the app is routed to the network that holds it", async () => {
    const { verifyCurrentConnectionTarget } = await import("../../../src/lib/connection/connectionManager");
    const verification = verifyCurrentConnectionTarget({ deviceHost: "c64u-two.fritz.box" });
    await vi.advanceTimersByTimeAsync(500);

    expect(routing.hosts).toEqual(["c64u-two.fritz.box"]);
    expect(fetch).not.toHaveBeenCalled();
    routing.release?.();
    await vi.advanceTimersByTimeAsync(10_000);
    await verification;
    expect(fetch).toHaveBeenCalled();
  });

  it("starts a new search for a Retry when a device switch replaced the search that is still running", async () => {
    const { discoverConnection, getConnectionSnapshot, verifyCurrentConnectionTarget } =
      await import("../../../src/lib/connection/connectionManager");
    void discoverConnection("manual");
    await vi.advanceTimersByTimeAsync(100);
    const releaseFirst = routing.release;
    void verifyCurrentConnectionTarget({ deviceHost: "c64u-two.fritz.box" });
    await vi.advanceTimersByTimeAsync(100);
    expect(getConnectionSnapshot().lastDiscoveryTrigger).toBe("switch");

    void discoverConnection("manual");
    await vi.advanceTimersByTimeAsync(100);

    expect(getConnectionSnapshot().lastDiscoveryTrigger).toBe("manual");
    releaseFirst?.();
    routing.release?.();
    await vi.advanceTimersByTimeAsync(70_000);
  });
});
