/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { DeviceDiscoveryWeb } from "@/lib/native/deviceDiscovery.web";
import type { NativeDeviceDiscoveryResult } from "@/lib/native/deviceDiscovery";

type MockGlobal = typeof globalThis & {
  __c64uMockDeviceDiscovery?: Partial<NativeDeviceDiscoveryResult>;
};

const setMock = (value: Partial<NativeDeviceDiscoveryResult> | undefined) => {
  if (value === undefined) {
    delete (globalThis as MockGlobal).__c64uMockDeviceDiscovery;
  } else {
    (globalThis as MockGlobal).__c64uMockDeviceDiscovery = value;
  }
};

describe("DeviceDiscoveryWeb", () => {
  afterEach(() => setMock(undefined));

  it("reports unsupported on a real web build (no injected test seam)", async () => {
    const result = await new DeviceDiscoveryWeb().discover({});
    expect(result).toEqual({ candidates: [], scannedHosts: 0, elapsedMs: 0, unsupported: true });
  });

  it("returns the injected candidates and defaults scannedHosts/elapsedMs from them", async () => {
    setMock({ candidates: [{ address: "192.0.2.5", hostname: "c64u" }] });

    const result = await new DeviceDiscoveryWeb().discover({});

    expect(result.unsupported).toBe(false);
    expect(result.candidates).toEqual([{ address: "192.0.2.5", hostname: "c64u" }]);
    // scannedHosts defaults to the candidate count, elapsedMs to 0.
    expect(result.scannedHosts).toBe(1);
    expect(result.elapsedMs).toBe(0);
  });

  it("honours explicit scannedHosts and elapsedMs in the injected seam", async () => {
    setMock({ candidates: [{ address: "198.51.100.9" }], scannedHosts: 42, elapsedMs: 7 });

    const result = await new DeviceDiscoveryWeb().discover({});

    expect(result.scannedHosts).toBe(42);
    expect(result.elapsedMs).toBe(7);
    expect(result.unsupported).toBe(false);
  });

  it("ignores an injected seam that carries no candidates", async () => {
    setMock({ scannedHosts: 99 });

    const result = await new DeviceDiscoveryWeb().discover({});

    expect(result).toEqual({ candidates: [], scannedHosts: 0, elapsedMs: 0, unsupported: true });
  });

  it("accepts a listener for early results and never calls it, because a browser has no search to report from", async () => {
    const found: unknown[] = [];
    const handle = await new DeviceDiscoveryWeb().addListener("candidateFound", (event) => found.push(event));

    await new DeviceDiscoveryWeb().discover({ scanId: "scan-1" });
    await handle.remove();

    expect(found).toEqual([]);
  });

  it("replays injected early candidates to the listeners of the scan before the injected result arrives", async () => {
    vi.useFakeTimers();
    try {
      (globalThis as { __c64uMockDeviceDiscovery?: object }).__c64uMockDeviceDiscovery = {
        candidates: [{ address: "192.0.2.9", httpPort: 80, source: ["lan-scan"] }],
        elapsedMs: 500,
        early: [{ afterMs: 100, candidate: { address: "192.0.2.9", httpPort: 80, source: ["lan-scan"] } }],
      };
      const plugin = new DeviceDiscoveryWeb();
      const found: Array<{ scanId: string; address: string }> = [];
      await plugin.addListener("candidateFound", (event) =>
        found.push({ scanId: event.scanId, address: event.candidate.address }),
      );

      const pending = plugin.discover({ scanId: "scan-3" });
      await vi.advanceTimersByTimeAsync(100);
      expect(found).toEqual([{ scanId: "scan-3", address: "192.0.2.9" }]);
      await vi.advanceTimersByTimeAsync(400);

      expect((await pending).candidates).toHaveLength(1);
    } finally {
      delete (globalThis as { __c64uMockDeviceDiscovery?: object }).__c64uMockDeviceDiscovery;
      vi.useRealTimers();
    }
  });

  it("replays injected early candidates with an empty scan id when the scan was started without one", async () => {
    vi.useFakeTimers();
    try {
      (globalThis as { __c64uMockDeviceDiscovery?: object }).__c64uMockDeviceDiscovery = {
        candidates: [{ address: "192.0.2.9", httpPort: 80, source: ["lan-scan"] }],
        early: [{ afterMs: 50, candidate: { address: "192.0.2.9", httpPort: 80, source: ["lan-scan"] } }],
      };
      const plugin = new DeviceDiscoveryWeb();
      const found: string[] = [];
      await plugin.addListener("candidateFound", (event) => found.push(event.scanId));

      const pending = plugin.discover({});
      await vi.advanceTimersByTimeAsync(50);
      await pending;

      expect(found).toEqual([""]);
    } finally {
      delete (globalThis as { __c64uMockDeviceDiscovery?: object }).__c64uMockDeviceDiscovery;
      vi.useRealTimers();
    }
  });

  it("ends the simulated scan only after the last early candidate when the fixture gives no duration", async () => {
    vi.useFakeTimers();
    try {
      (globalThis as { __c64uMockDeviceDiscovery?: object }).__c64uMockDeviceDiscovery = {
        candidates: [{ address: "192.0.2.9", httpPort: 80, source: ["lan-scan"] }],
        early: [{ afterMs: 50, candidate: { address: "192.0.2.9", httpPort: 80, source: ["lan-scan"] } }],
      };
      const plugin = new DeviceDiscoveryWeb();
      const order: string[] = [];
      await plugin.addListener("candidateFound", () => order.push("found"));

      const pending = plugin.discover({ scanId: "scan-4" }).then(() => order.push("ended"));
      await vi.advanceTimersByTimeAsync(49);
      expect(order).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await pending;

      expect(order).toEqual(["found", "ended"]);
    } finally {
      delete (globalThis as { __c64uMockDeviceDiscovery?: object }).__c64uMockDeviceDiscovery;
      vi.useRealTimers();
    }
  });

  it("rejects a fixture whose scan ends before its last early candidate and emits nothing", async () => {
    vi.useFakeTimers();
    try {
      (globalThis as { __c64uMockDeviceDiscovery?: object }).__c64uMockDeviceDiscovery = {
        candidates: [{ address: "192.0.2.9", httpPort: 80, source: ["lan-scan"] }],
        elapsedMs: 20,
        early: [{ afterMs: 50, candidate: { address: "192.0.2.9", httpPort: 80, source: ["lan-scan"] } }],
      };
      const plugin = new DeviceDiscoveryWeb();
      const found: string[] = [];
      await plugin.addListener("candidateFound", (event) => found.push(event.candidate.address));

      await expect(plugin.discover({ scanId: "scan-5" })).rejects.toThrow(
        "Injected device discovery ends after 20 ms, before its last early candidate at 50 ms",
      );
      await vi.advanceTimersByTimeAsync(100);

      expect(found).toEqual([]);
    } finally {
      delete (globalThis as { __c64uMockDeviceDiscovery?: object }).__c64uMockDeviceDiscovery;
      vi.useRealTimers();
    }
  });

  // A browser reports "offline" reliably and "online" only as "an interface exists", so the way back
  // is reported as unknown. The current answer comes first, or the first real change would be taken
  // for a starting value and never counted as leaving the network.
  it("reports the current network state on attach, then each browser offline and online event", async () => {
    const statuses: Array<{ online: boolean; supported: boolean }> = [];
    const handle = await new DeviceDiscoveryWeb().addListener("networkStatusChange", (status) => statuses.push(status));

    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
    await handle.remove();
    window.dispatchEvent(new Event("offline"));

    expect(statuses).toEqual([
      { online: true, supported: false, transport: "unknown" },
      { online: false, supported: true, transport: "unknown" },
      { online: true, supported: false, transport: "unknown" },
    ]);
  });

  it("reports an offline browser as offline in its first answer", async () => {
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const statuses: unknown[] = [];

    const handle = await new DeviceDiscoveryWeb().addListener("networkStatusChange", (status) => statuses.push(status));
    await handle.remove();

    expect(statuses).toEqual([{ online: false, supported: true, transport: "unknown" }]);
    onLine.mockRestore();
  });

  it("reports an unknown transport from getNetworkStatus", async () => {
    await expect(new DeviceDiscoveryWeb().getNetworkStatus()).resolves.toEqual({
      online: true,
      supported: false,
      transport: "unknown",
    });
  });

  it("reports the injected network type on request, on attach, and after the spec changes it", async () => {
    const win = globalThis as { __c64uMockNetworkStatus?: object };
    const cellular = { online: true, supported: true, transport: "cellular" };
    const wifi = { online: true, supported: true, transport: "wifi" };
    try {
      win.__c64uMockNetworkStatus = cellular;
      const plugin = new DeviceDiscoveryWeb();
      await expect(plugin.getNetworkStatus()).resolves.toEqual(cellular);

      const statuses: unknown[] = [];
      const handle = await plugin.addListener("networkStatusChange", (status) => statuses.push(status));
      win.__c64uMockNetworkStatus = wifi;
      window.dispatchEvent(new Event("c64u-mock-network-status"));
      await handle.remove();
      window.dispatchEvent(new Event("c64u-mock-network-status"));

      expect(statuses).toEqual([cellular, wifi]);
    } finally {
      delete win.__c64uMockNetworkStatus;
    }
  });

  it("does nothing when asked to open Wi-Fi settings", async () => {
    await expect(new DeviceDiscoveryWeb().openWifiSettings()).resolves.toBeUndefined();
  });
});
