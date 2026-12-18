/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const discover = vi.fn();

vi.mock("@/lib/native/deviceDiscovery", () => ({ DeviceDiscovery: { discover } }));

vi.mock("@/lib/logging", () => ({
  addLog: vi.fn(),
  buildErrorLogDetails: vi.fn((error: Error, details: Record<string, unknown> = {}) => ({ ...details })),
}));

const found = {
  candidates: [
    {
      address: "192.0.2.13",
      httpPort: 80,
      source: ["lan-scan"],
      product: "Ultimate 64 Elite",
      firmwareVersion: "3.14e",
      hostname: "u64",
      uniqueId: "38C1BA",
    },
  ],
  scannedHosts: 254,
  elapsedMs: 5000,
  unsupported: false,
};

describe("ending a search the user started", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    discover.mockReset();
  });

  it.each(["settings", "manual"] as const)("forgets a finished %s search and its results", async (trigger) => {
    discover.mockResolvedValueOnce(found);
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    await manager.startDeviceDiscovery({ trigger, includeLanScan: true });
    expect(manager.getDeviceDiscoveryState().candidates).toHaveLength(1);

    manager.discardUserStartedDeviceDiscovery();

    expect(manager.getDeviceDiscoveryState().phase).toBe("idle");
    expect(manager.getDeviceDiscoveryState().candidates).toEqual([]);
  });

  it("drops what a search still running returns afterwards, so nothing is left to offer", async () => {
    let finishScan: (value: typeof found) => void = () => undefined;
    discover.mockImplementationOnce(() => new Promise((resolve) => (finishScan = resolve)));
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const scanning = manager.startDeviceDiscovery({ trigger: "settings", includeLanScan: true });
    expect(manager.getDeviceDiscoveryState().phase).toBe("scanning");

    manager.discardUserStartedDeviceDiscovery();
    finishScan(found);
    await scanning;

    expect(manager.getDeviceDiscoveryState().phase).toBe("idle");
    expect(manager.getDeviceDiscoveryState().candidates).toEqual([]);
  });

  it("forgets a search that failed", async () => {
    discover.mockRejectedValueOnce(new Error("scan broke"));
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    await manager.startDeviceDiscovery({ trigger: "settings", includeLanScan: true });
    expect(manager.getDeviceDiscoveryState().phase).toBe("error");

    manager.discardUserStartedDeviceDiscovery();

    expect(manager.getDeviceDiscoveryState().phase).toBe("idle");
    expect(manager.getDeviceDiscoveryState().error).toBeNull();
  });

  it.each(["startup", "resume"] as const)(
    "keeps the %s result of the app's own search, which may hold a choice nobody made",
    async (trigger) => {
      discover.mockResolvedValueOnce(found);
      const manager = await import("@/lib/deviceDiscovery/discoveryManager");
      await manager.startDeviceDiscovery({ trigger, includeLanScan: true });

      manager.discardUserStartedDeviceDiscovery();

      expect(manager.getDeviceDiscoveryState().phase).toBe("complete");
      expect(manager.getDeviceDiscoveryState().candidates).toHaveLength(1);
    },
  );
});
