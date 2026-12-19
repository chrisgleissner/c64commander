/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const discover = vi.fn();
const cancelDiscovery = vi.fn(async (_options: { scanId: string }) => undefined);
const platform = { current: "android" };

vi.mock("@/lib/native/deviceDiscovery", () => ({
  DeviceDiscovery: {
    discover: (...args: unknown[]) => discover(...args),
    cancelDiscovery: (options: { scanId: string }) => cancelDiscovery(options),
    addListener: async () => ({ remove: async () => undefined }),
  },
}));

vi.mock("@/lib/native/platform", () => ({ getPlatform: () => platform.current }));

vi.mock("@/lib/logging", () => ({
  addLog: vi.fn(),
  buildErrorLogDetails: (error: Error, details: Record<string, unknown> = {}) => ({ ...details, error: error.message }),
}));

const empty = { candidates: [], scannedHosts: 0, elapsedMs: 1, unsupported: false };

describe("which searches ask every address of the network", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    discover.mockReset();
    cancelDiscovery.mockClear();
    platform.current = "android";
    discover.mockResolvedValue(empty);
  });

  it.each(["startup", "resume", "manual", "settings"] as const)(
    "a %s search that was not asked for a sweep asks no address of the network",
    async (trigger) => {
      const { startDeviceDiscovery } = await import("@/lib/deviceDiscovery/discoveryManager");

      await startDeviceDiscovery({ trigger });
      await startDeviceDiscovery({ trigger, silent: true });

      expect(discover.mock.calls.map(([options]) => options.includeLanScan)).toEqual([false, false]);
    },
  );

  it("searchNetworkAddresses asks every address once, with the moderate pace and the sweep deadline", async () => {
    const { searchNetworkAddresses } = await import("@/lib/deviceDiscovery/discoveryManager");

    await searchNetworkAddresses("settings");

    expect(discover).toHaveBeenCalledTimes(1);
    expect(discover).toHaveBeenCalledWith(
      expect.objectContaining({ includeLanScan: true, timeoutMs: 10_000, maxConcurrency: 8 }),
    );
  });
});

describe("leaving a search stops it natively", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    discover.mockReset();
    cancelDiscovery.mockClear();
    platform.current = "android";
  });

  const hang = () => {
    let finish: (value: unknown) => void = () => undefined;
    discover.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    return (value: unknown = empty) => finish(value);
  };

  it("cancels the running visible search by its scan id", async () => {
    hang();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "settings", includeLanScan: true });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    const { scanId } = discover.mock.calls[0][0] as { scanId: string };

    manager.discardDeviceDiscovery();

    expect(cancelDiscovery).toHaveBeenCalledTimes(1);
    expect(cancelDiscovery).toHaveBeenCalledWith({ scanId });
  });

  it("cancels a silent search that is running, and a visible search does not adopt it afterwards", async () => {
    const finishSilent = hang();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "resume", silent: true });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    const silentScanId = (discover.mock.calls[0][0] as { scanId: string }).scanId;

    manager.discardDeviceDiscovery();
    discover.mockResolvedValueOnce(empty);
    await manager.startDeviceDiscovery({ trigger: "settings" });
    finishSilent();

    expect(cancelDiscovery).toHaveBeenCalledWith({ scanId: silentScanId });
    expect(discover).toHaveBeenCalledTimes(2);
    expect((discover.mock.calls[1][0] as { scanId: string }).scanId).not.toBe(silentScanId);
  });

  it("keeps a silent search that the app started when the user leaves a search of their own", async () => {
    hang();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "resume", silent: true });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));

    manager.discardUserStartedDeviceDiscovery();

    expect(cancelDiscovery).not.toHaveBeenCalled();
  });

  it("cancels only the search of the user, not an automatic one, when the user leaves", async () => {
    hang();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "startup" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));

    manager.discardUserStartedDeviceDiscovery();

    expect(cancelDiscovery).not.toHaveBeenCalled();
  });

  it("asks nothing of a platform that has no native search", async () => {
    platform.current = "web";
    hang();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "settings" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));

    manager.discardDeviceDiscovery();

    expect(cancelDiscovery).not.toHaveBeenCalled();
  });

  it("logs a cancel that failed and goes on", async () => {
    cancelDiscovery.mockRejectedValueOnce(new Error("bridge gone"));
    hang();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const { addLog } = await import("@/lib/logging");
    void manager.startDeviceDiscovery({ trigger: "settings" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));

    manager.discardDeviceDiscovery();
    await vi.waitFor(() =>
      expect(addLog).toHaveBeenCalledWith("warn", "Could not cancel a discarded device search", expect.anything()),
    );
  });
});

describe("an automatic search that joins a search the user started", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    discover.mockReset();
    platform.current = "web";
  });

  const ultimate = (address: string, uniqueId: string) => ({
    address,
    httpPort: 80,
    source: ["hostname"],
    product: "Ultimate 64 Elite",
    hostname: uniqueId.toLowerCase(),
    uniqueId,
  });

  it("shows the result for the automatic caller and tracks its dismissal for its connection run", async () => {
    let finish: (value: unknown) => void = () => undefined;
    discover.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const userSearch = manager.startDeviceDiscovery({ trigger: "settings" });
    const joined = manager.startDeviceDiscovery({ trigger: "resume", sequence: 9 });

    finish({
      candidates: [ultimate("192.0.2.20", "AAA"), ultimate("192.0.2.40", "BBB")],
      scannedHosts: 2,
      elapsedMs: 5,
      unsupported: false,
    });
    await Promise.all([userSearch, joined]);

    expect(discover).toHaveBeenCalledTimes(1);
    expect(manager.getDeviceDiscoveryState().trigger).toBe("resume");
    manager.acknowledgeDeviceDiscoveryResults();
    discover.mockResolvedValueOnce({
      candidates: [ultimate("192.0.2.20", "AAA"), ultimate("192.0.2.40", "BBB")],
      scannedHosts: 2,
      elapsedMs: 5,
      unsupported: false,
    });
    await manager.startDeviceDiscovery({ trigger: "resume", sequence: 9 });
    expect(manager.getDeviceDiscoveryState().acknowledged).toBe(true);
  });

  it("leaves the trigger of the user's search alone when the second caller is not automatic", async () => {
    let finish: (value: unknown) => void = () => undefined;
    discover.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const userSearch = manager.startDeviceDiscovery({ trigger: "settings" });
    const joined = manager.startDeviceDiscovery({ trigger: "manual" });

    finish(empty);
    await Promise.all([userSearch, joined]);

    expect(manager.getDeviceDiscoveryState().trigger).toBe("settings");
  });
});
