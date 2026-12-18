/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NativeCandidateFoundEvent, NativeDeviceDiscoveryCandidate } from "@/lib/native/deviceDiscovery";

const discover = vi.fn();
const cancelDiscovery = vi.fn(async (_options: { scanId: string }) => undefined);
const listeners = new Set<(event: NativeCandidateFoundEvent) => void>();
const addListener = vi.fn(async (_name: string, listener: (event: NativeCandidateFoundEvent) => void) => {
  listeners.add(listener);
  return { remove: async () => void listeners.delete(listener) };
});

vi.mock("@/lib/native/deviceDiscovery", () => ({
  DeviceDiscovery: {
    discover: (...args: unknown[]) => discover(...args),
    cancelDiscovery: (options: { scanId: string }) => cancelDiscovery(options),
    addListener,
  },
}));
vi.mock("@/lib/native/platform", () => ({ getPlatform: () => "android" }));
vi.mock("@/lib/logging", () => ({
  addLog: vi.fn(),
  buildErrorLogDetails: (error: Error, details: Record<string, unknown> = {}) => ({ ...details, error: error.message }),
}));

const ultimate = (
  address: string,
  extra: Partial<NativeDeviceDiscoveryCandidate> = {},
): NativeDeviceDiscoveryCandidate => ({
  address,
  httpPort: 80,
  source: ["hostname"],
  product: "C64 Ultimate",
  hostname: `c64-${address}`,
  uniqueId: `id-${address}`,
  ...extra,
});

const result = (candidates: NativeDeviceDiscoveryCandidate[] = [], extra: Record<string, unknown> = {}) => ({
  candidates,
  scannedHosts: candidates.length,
  elapsedMs: 5,
  unsupported: false,
  ...extra,
});

/** Each native search is answered by the test, in the order it chooses. */
const pendingSearches = () => {
  const finishers: Array<(value: unknown) => void> = [];
  discover.mockImplementation(() => new Promise((resolve) => finishers.push(resolve)));
  return finishers;
};

const emit = (scanId: string, candidate: NativeDeviceDiscoveryCandidate) =>
  listeners.forEach((listener) => listener({ scanId, candidate }));

const scanIdOf = (call: number) => (discover.mock.calls[call][0] as { scanId: string }).scanId;
const optionsOf = (call: number) => discover.mock.calls[call][0] as { includeLanScan: boolean; timeoutMs: number };
const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

describe("a search for every address is never answered by a search that does not ask them", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    discover.mockReset();
    cancelDiscovery.mockClear();
    listeners.clear();
  });

  it("asks every address once after a silent light search that was already running", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "resume", silent: true });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));

    const sweep = manager.searchNetworkAddresses("settings");
    finishers[0](result());
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(2));
    finishers[1](result([ultimate("192.168.1.77")]));
    const found = await sweep;

    expect(optionsOf(0).includeLanScan).toBe(false);
    expect(optionsOf(1).includeLanScan).toBe(true);
    expect(found.candidates.map((candidate) => candidate.address)).toEqual(["192.168.1.77"]);
  });

  it("asks every address once after a visible light search that was already running, however often it is asked", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "startup" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));

    const first = manager.searchNetworkAddresses("settings");
    const second = manager.searchNetworkAddresses("settings");
    finishers[0](result([ultimate("192.168.1.10")]));
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(2));
    finishers[1](result([ultimate("192.168.1.77")]));
    const [one, two] = await Promise.all([first, second]);

    expect(discover).toHaveBeenCalledTimes(2);
    expect(optionsOf(1).includeLanScan).toBe(true);
    expect(one).toBe(two);
    expect(one.candidates.map((candidate) => candidate.address).sort()).toEqual(["192.168.1.10", "192.168.1.77"]);
  });

  it("keeps showing what the light search found while the sweep that follows it runs", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "startup" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    void manager.searchNetworkAddresses("settings");
    finishers[0](result([ultimate("192.168.1.10")]));
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(2));

    emit(scanIdOf(1), ultimate("192.168.1.77"));

    const state = manager.getDeviceDiscoveryState();
    expect(state.phase).toBe("scanning");
    expect(state.candidates.map((candidate) => candidate.address).sort()).toEqual(["192.168.1.10", "192.168.1.77"]);
    finishers[1](result());
  });

  it("lets a light search join a sweep that is already running", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const sweep = manager.searchNetworkAddresses("settings");
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));

    const light = manager.startDeviceDiscovery({ trigger: "resume" });
    finishers[0](result([ultimate("192.168.1.77")]));

    expect(discover).toHaveBeenCalledTimes(1);
    await expect(light).resolves.toEqual(await sweep);
  });

  it("does not let a silent light search ask every address, nor a silent sweep join a light search", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "startup" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));

    void manager.startDeviceDiscovery({ trigger: "resume", silent: true, includeLanScan: true });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(2));

    expect(optionsOf(1).includeLanScan).toBe(true);
    finishers.forEach((finish) => finish(result()));
  });

  it("reports a sweep that did not finish as incomplete and not as a search that found nothing", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const sweep = manager.searchNetworkAddresses("settings");
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));

    finishers[0](result([], { incomplete: true }));
    await sweep;

    expect(manager.getDeviceDiscoveryState()).toMatchObject({ phase: "complete", incomplete: true });
  });
});

describe("a discarded search leaves nothing behind", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    discover.mockReset();
    cancelDiscovery.mockClear();
    listeners.clear();
  });

  it("does not show a C64 that a discarded silent search reports after the next search has taken its place", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "resume", silent: true });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    const staleScanId = scanIdOf(0);
    manager.discardDeviceDiscovery();
    void manager.startDeviceDiscovery({ trigger: "resume", silent: true });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(2));
    void manager.startDeviceDiscovery({ trigger: "settings" });
    await settle();

    emit(staleScanId, ultimate("10.9.9.9"));

    expect(manager.getDeviceDiscoveryState().candidates).toEqual([]);
    finishers.forEach((finish) => finish(result()));
  });

  it("gives a caller that still waits for a discarded visible search no candidates", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const waiting = manager.startDeviceDiscovery({ trigger: "settings" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    manager.discardDeviceDiscovery();

    finishers[0](result([ultimate("192.168.1.77")]));

    await expect(waiting).resolves.toMatchObject({ candidates: [] });
  });

  it("gives a caller that still waits for a discarded silent search no candidates", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const waiting = manager.startDeviceDiscovery({ trigger: "resume", silent: true });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    manager.discardDeviceDiscovery();

    finishers[0](result([ultimate("192.168.1.77")]));

    await expect(waiting).resolves.toMatchObject({ candidates: [] });
  });
});

describe("a C64 keeps the key it was first shown with", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    discover.mockReset();
    listeners.clear();
  });

  it("stays the same row when the end of the search names the C64 that was first shown by its address alone", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const search = manager.startDeviceDiscovery({ trigger: "settings" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    emit(scanIdOf(0), {
      ...ultimate("192.168.1.77"),
      hostname: undefined,
      uniqueId: undefined,
      requiresPassword: true,
    });
    const shownId = manager.getDeviceDiscoveryState().candidates[0].id;

    finishers[0](
      result([{ ...ultimate("192.168.1.77"), hostname: "c64u", uniqueId: undefined, requiresPassword: true }]),
    );
    await search;

    const final = manager.getDeviceDiscoveryState().candidates;
    expect(final).toHaveLength(1);
    expect(final[0].hostname).toBe("c64u");
    expect(final[0].id).toBe(shownId);
  });
});
