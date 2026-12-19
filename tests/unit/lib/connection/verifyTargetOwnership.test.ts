/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mockServer = vi.hoisted(() => ({ stopGate: null as Promise<void> | null }));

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
  stopMockServer: vi.fn(async () => {
    await mockServer.stopGate;
  }),
  isSimulatedDeviceAvailable: vi.fn(() => false),
  getActiveMockBaseUrl: vi.fn(() => null),
  getActiveMockFtpPort: vi.fn(() => null),
  getActiveMockToken: vi.fn(() => null),
}));

describe("a verification whose connection was taken over while it committed", () => {
  beforeEach(() => {
    localStorage.clear();
    mockServer.stopGate = null;
  });

  it("reports itself as superseded when another run began while the simulated device was being stopped", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              errors: [],
              product: "C64 Ultimate",
              firmware_version: "1.1.0",
              fpga_version: "1.0",
              core_version: "1.0",
              hostname: "attic",
              unique_id: "BBBB02",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    );
    vi.resetModules();
    const manager = await import("@/lib/connection/connectionManager");
    const { supersedeDiscoveryRuns } = await import("@/lib/connection/discoveryRun");
    await manager.initializeConnectionManager();
    let release: () => void = () => undefined;
    mockServer.stopGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const verification = manager.verifyCurrentConnectionTarget({ deviceHost: "192.0.2.20" });
    await vi.waitFor(() => expect(manager.getConnectionSnapshot().state).toBe("REAL_CONNECTED"));
    supersedeDiscoveryRuns();
    release();

    await expect(verification).resolves.toMatchObject({ ok: true, superseded: true });
  });

  it("is not superseded when nothing else claimed the connection", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              errors: [],
              product: "C64 Ultimate",
              firmware_version: "1.1.0",
              fpga_version: "1.0",
              core_version: "1.0",
              hostname: "attic",
              unique_id: "BBBB02",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    );
    vi.resetModules();
    const manager = await import("@/lib/connection/connectionManager");
    await manager.initializeConnectionManager();

    const verification = await manager.verifyCurrentConnectionTarget({ deviceHost: "192.0.2.20" });

    expect(verification.superseded).toBeUndefined();
    expect(manager.getConnectionSnapshot().state).toBe("REAL_CONNECTED");
  });

  it("ends the claim of an earlier action when the person chooses Demo Mode", async () => {
    vi.resetModules();
    const manager = await import("@/lib/connection/connectionManager");
    const { claimConnection } = await import("@/lib/connection/connectionClaim");
    await manager.initializeConnectionManager();
    const earlier = claimConnection();

    await manager.pinDemoModeByUserChoice();

    expect(earlier.isCurrent()).toBe(false);
  });
});
