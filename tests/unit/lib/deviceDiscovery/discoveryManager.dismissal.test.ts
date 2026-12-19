/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NativeDeviceDiscoveryCandidate } from "@/lib/native/deviceDiscovery";

const discover = vi.fn();

vi.mock("@/lib/native/deviceDiscovery", () => ({
  DeviceDiscovery: {
    discover: (...args: unknown[]) => discover(...args),
    addListener: async () => ({ remove: async () => undefined }),
  },
}));

vi.mock("@/lib/logging", () => ({
  addLog: vi.fn(),
  buildErrorLogDetails: (error: Error, details: Record<string, unknown> = {}) => ({ ...details, error: error.message }),
}));

const ultimate = (address: string, uniqueId: string): NativeDeviceDiscoveryCandidate => ({
  address,
  httpPort: 80,
  source: ["lan-scan"],
  product: "Ultimate 64 Elite",
  hostname: uniqueId.toLowerCase(),
  uniqueId,
});

const answer = (candidates: NativeDeviceDiscoveryCandidate[]) =>
  discover.mockResolvedValueOnce({ candidates, scannedHosts: 254, elapsedMs: 100, unsupported: false });

describe("a dismissed search result and the later scans of the same connection run", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    discover.mockReset();
  });

  it("stays dismissed while the scan at the end of the startup window finds nothing new", async () => {
    answer([]);
    answer([]);
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    await manager.startDeviceDiscovery({ trigger: "startup", sequence: 7 });
    manager.acknowledgeDeviceDiscoveryResults();
    const second = manager.startDeviceDiscovery({ trigger: "startup", sequence: 7 });
    expect(manager.getDeviceDiscoveryState().acknowledged).toBe(true);
    await second;

    expect(manager.getDeviceDiscoveryState().phase).toBe("complete");
    expect(manager.getDeviceDiscoveryState().acknowledged).toBe(true);
  });

  it("stays dismissed when the same C64s answer again, however they are ordered", async () => {
    answer([ultimate("192.0.2.20", "AAA"), ultimate("192.0.2.40", "BBB")]);
    answer([ultimate("192.0.2.40", "BBB"), ultimate("192.0.2.20", "AAA")]);
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    await manager.startDeviceDiscovery({ trigger: "startup", sequence: 7 });
    manager.acknowledgeDeviceDiscoveryResults();
    await manager.startDeviceDiscovery({ trigger: "startup", sequence: 7 });

    expect(manager.getDeviceDiscoveryState().acknowledged).toBe(true);
  });

  it("offers the result again when a later scan of the sequence finds a C64 the user has not seen", async () => {
    answer([ultimate("192.0.2.20", "AAA")]);
    answer([ultimate("192.0.2.20", "AAA"), ultimate("192.0.2.40", "BBB")]);
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    await manager.startDeviceDiscovery({ trigger: "startup", sequence: 7 });
    manager.acknowledgeDeviceDiscoveryResults();
    await manager.startDeviceDiscovery({ trigger: "startup", sequence: 7 });

    expect(manager.getDeviceDiscoveryState().acknowledged).toBe(false);
  });

  it("offers the result again when the scan comes from another connection run", async () => {
    answer([]);
    answer([]);
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    await manager.startDeviceDiscovery({ trigger: "startup", sequence: 7 });
    manager.acknowledgeDeviceDiscoveryResults();
    await manager.startDeviceDiscovery({ trigger: "startup", sequence: 8 });

    expect(manager.getDeviceDiscoveryState().acknowledged).toBe(false);
  });

  it("offers the result again when a scan the user asked for follows, even in the same run", async () => {
    answer([]);
    answer([]);
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    await manager.startDeviceDiscovery({ trigger: "startup", sequence: 7 });
    manager.acknowledgeDeviceDiscoveryResults();
    await manager.startDeviceDiscovery({ trigger: "settings" });

    expect(manager.getDeviceDiscoveryState().acknowledged).toBe(false);
  });

  it("keeps a dismissal that was given while the scan was still running", async () => {
    let finish: (value: unknown) => void = () => undefined;
    discover.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    const scanning = manager.startDeviceDiscovery({ trigger: "startup", sequence: 7 });
    await Promise.resolve();
    manager.acknowledgeDeviceDiscoveryResults();
    finish({ candidates: [ultimate("192.0.2.20", "AAA")], scannedHosts: 254, elapsedMs: 100, unsupported: false });
    await scanning;

    expect(manager.getDeviceDiscoveryState().acknowledged).toBe(true);
  });
});
