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
const remove = vi.fn(async () => undefined);
let emitFound: (event: NativeCandidateFoundEvent) => void = () => undefined;
const addListener = vi.fn(async (_name: string, listener: (event: NativeCandidateFoundEvent) => void) => {
  emitFound = listener;
  return { remove };
});
const addLog = vi.fn();

vi.mock("@/lib/native/deviceDiscovery", () => ({
  DeviceDiscovery: { discover: (...args: unknown[]) => discover(...args), addListener },
}));

vi.mock("@/lib/logging", () => ({
  addLog: (...args: unknown[]) => addLog(...args),
  buildErrorLogDetails: (error: Error, details: Record<string, unknown> = {}) => ({ ...details, error: error.message }),
}));

const ultimate = (address: string, uniqueId: string, hostname: string): NativeDeviceDiscoveryCandidate => ({
  address,
  httpPort: 80,
  source: ["lan-scan"],
  product: "Ultimate 64 Elite",
  hostname,
  uniqueId,
});

const answeredLater = () => {
  let finish: (value: unknown) => void = () => undefined;
  discover.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  return (candidates: NativeDeviceDiscoveryCandidate[]) =>
    finish({ candidates, scannedHosts: 254, elapsedMs: 900, unsupported: false });
};

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe("device discovery results while the search is running", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    discover.mockReset();
    remove.mockClear();
    addLog.mockClear();
    addListener.mockClear();
  });

  it("publishes each C64 as it answers, in the order it answered, while the phase is still scanning", async () => {
    const finish = answeredLater();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const scanning = manager.startDeviceDiscovery({ trigger: "startup", includeLanScan: true });
    await flush();
    const scanId = (discover.mock.calls[0][0] as { scanId: string }).scanId;

    emitFound({ scanId, candidate: ultimate("192.0.2.40", "BBB", "attic") });
    emitFound({ scanId, candidate: ultimate("192.0.2.20", "AAA", "desk") });

    const state = manager.getDeviceDiscoveryState();
    expect(state.phase).toBe("scanning");
    expect(state.candidates.map((candidate) => candidate.address)).toEqual(["192.0.2.40", "192.0.2.20"]);
    finish([]);
    await scanning;
  });

  it("merges a second address of the same C64 into the row already shown", async () => {
    const finish = answeredLater();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const scanning = manager.startDeviceDiscovery({ trigger: "startup", includeLanScan: true });
    await flush();
    const scanId = (discover.mock.calls[0][0] as { scanId: string }).scanId;

    emitFound({ scanId, candidate: ultimate("192.0.2.20", "AAA", "desk") });
    emitFound({ scanId, candidate: ultimate("192.0.2.21", "AAA", "desk") });

    const shown = manager.getDeviceDiscoveryState().candidates;
    expect(shown).toHaveLength(1);
    expect(shown[0].addresses).toEqual(["192.0.2.20", "192.0.2.21"]);
    finish([]);
    await scanning;
  });

  it("ignores a found event whose device is not an Ultimate, and keeps showing the ones that are", async () => {
    const finish = answeredLater();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const scanning = manager.startDeviceDiscovery({ trigger: "startup", includeLanScan: true });
    await flush();
    const scanId = (discover.mock.calls[0][0] as { scanId: string }).scanId;

    emitFound({ scanId, candidate: { ...ultimate("192.0.2.30", "CCC", "router"), product: "Home router" } });
    expect(manager.getDeviceDiscoveryState().candidates).toEqual([]);

    emitFound({ scanId, candidate: ultimate("192.0.2.20", "AAA", "desk") });
    expect(manager.getDeviceDiscoveryState().candidates.map((candidate) => candidate.address)).toEqual(["192.0.2.20"]);
    finish([]);
    await scanning;
  });

  it("gives every scan its own id, listens for that id, and passes it to the native scan", async () => {
    discover.mockResolvedValue({ candidates: [], scannedHosts: 0, elapsedMs: 0, unsupported: false });
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    await manager.startDeviceDiscovery({ trigger: "startup" });
    await manager.startDeviceDiscovery({ trigger: "manual" });

    const ids = discover.mock.calls.map((call) => (call[0] as { scanId?: string }).scanId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toEqual(expect.any(String));
    expect(ids[1]).toEqual(expect.any(String));
    expect(ids[0]).not.toBe(ids[1]);
    expect(addListener).toHaveBeenCalledTimes(2);
  });

  it("ignores a C64 reported for another scan", async () => {
    const finish = answeredLater();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const scanning = manager.startDeviceDiscovery({ trigger: "startup", includeLanScan: true });
    await flush();

    emitFound({ scanId: "another-scan", candidate: ultimate("192.0.2.20", "AAA", "desk") });

    expect(manager.getDeviceDiscoveryState().candidates).toEqual([]);
    finish([]);
    await scanning;
  });

  it("keeps the order the C64s were shown in when the search ends, and still returns the ranked result", async () => {
    const store = await import("@/lib/savedDevices/store");
    store.addSavedDevice({
      id: "desk-entry",
      name: "Desk",
      host: "192.0.2.20",
      type: "U64E",
      typeSource: "INFERRED",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      lastKnownHostname: "desk",
      lastKnownUniqueId: "AAA",
      hasPassword: false,
    });
    store.selectSavedDevice("desk-entry");
    const finish = answeredLater();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const scanning = manager.startDeviceDiscovery({ trigger: "startup", includeLanScan: true });
    await flush();
    const scanId = (discover.mock.calls[0][0] as { scanId: string }).scanId;
    emitFound({ scanId, candidate: ultimate("192.0.2.40", "BBB", "attic") });
    emitFound({ scanId, candidate: ultimate("192.0.2.20", "AAA", "desk") });

    finish([
      ultimate("192.0.2.20", "AAA", "desk"),
      ultimate("192.0.2.40", "BBB", "attic"),
      ultimate("192.0.2.60", "CCC", "cellar"),
    ]);
    const result = await scanning;

    expect(result.candidates.map((candidate) => candidate.address)).toEqual(["192.0.2.20", "192.0.2.40", "192.0.2.60"]);
    const state = manager.getDeviceDiscoveryState();
    expect(state.phase).toBe("complete");
    expect(state.candidates.map((candidate) => candidate.address)).toEqual(["192.0.2.40", "192.0.2.20", "192.0.2.60"]);
  });

  it("does not publish what a silent scan finds to the shared store", async () => {
    const finish = answeredLater();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    const silent = manager.startDeviceDiscovery({ trigger: "settings", silent: true });
    await flush();
    emitFound({ scanId: discover.mock.calls[0][0].scanId, candidate: ultimate("192.0.2.40", "BBB", "attic") });
    finish([ultimate("192.0.2.40", "BBB", "attic")]);
    await silent;

    expect(manager.getDeviceDiscoveryState().phase).toBe("idle");
    expect(manager.getDeviceDiscoveryState().candidates).toEqual([]);
  });

  it("shows a visible search that took over a silent scan what the scan had found and what it finds next", async () => {
    const finish = answeredLater();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    const silent = manager.startDeviceDiscovery({ trigger: "resume", silent: true });
    await flush();
    const scanId = discover.mock.calls[0][0].scanId;
    emitFound({ scanId, candidate: ultimate("192.0.2.40", "BBB", "attic") });
    const visible = manager.startDeviceDiscovery({ trigger: "startup" });
    await flush();

    expect(discover).toHaveBeenCalledTimes(1);
    expect(manager.getDeviceDiscoveryState().phase).toBe("scanning");
    expect(manager.getDeviceDiscoveryState().candidates.map((candidate) => candidate.address)).toEqual(["192.0.2.40"]);

    emitFound({ scanId, candidate: ultimate("192.0.2.20", "AAA", "desk") });

    expect(manager.getDeviceDiscoveryState().candidates.map((candidate) => candidate.address)).toEqual([
      "192.0.2.40",
      "192.0.2.20",
    ]);
    finish([ultimate("192.0.2.40", "BBB", "attic"), ultimate("192.0.2.20", "AAA", "desk")]);
    await Promise.all([silent, visible]);
    expect(manager.getDeviceDiscoveryState().phase).toBe("complete");
  });

  it("stops listening when the search ends and when it fails", async () => {
    discover.mockResolvedValueOnce({ candidates: [], scannedHosts: 0, elapsedMs: 0, unsupported: false });
    discover.mockRejectedValueOnce(new Error("native failure"));
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    await manager.startDeviceDiscovery({ trigger: "startup" });
    expect(remove).toHaveBeenCalledTimes(1);
    await manager.startDeviceDiscovery({ trigger: "manual" });

    expect(remove).toHaveBeenCalledTimes(2);
    expect(manager.getDeviceDiscoveryState().phase).toBe("error");
  });

  it("still returns the complete result, and logs a warning, when the listener cannot be registered", async () => {
    addListener.mockRejectedValueOnce(new Error("no listener support"));
    discover.mockResolvedValueOnce({
      candidates: [ultimate("192.0.2.20", "AAA", "desk")],
      scannedHosts: 254,
      elapsedMs: 100,
      unsupported: false,
    });
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    const result = await manager.startDeviceDiscovery({ trigger: "startup" });

    expect(result.candidates).toHaveLength(1);
    expect(addLog).toHaveBeenCalledWith("warn", expect.stringContaining("Could not listen"), expect.anything());
  });

  it("still returns the complete result, and logs a warning, when the listener cannot be removed", async () => {
    remove.mockRejectedValueOnce(new Error("bridge closed"));
    discover.mockResolvedValueOnce({
      candidates: [ultimate("192.0.2.20", "AAA", "desk")],
      scannedHosts: 254,
      elapsedMs: 100,
      unsupported: false,
    });
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    const result = await manager.startDeviceDiscovery({ trigger: "startup" });

    expect(result.candidates).toHaveLength(1);
    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "Could not stop listening for devices found during the search",
      expect.objectContaining({ error: "bridge closed" }),
    );
  });

  it("lets the user dismiss the picker while the search is still running", async () => {
    const finish = answeredLater();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const scanning = manager.startDeviceDiscovery({ trigger: "startup", includeLanScan: true });
    await flush();

    manager.acknowledgeDeviceDiscoveryResults();

    expect(manager.getDeviceDiscoveryState().acknowledged).toBe(true);
    finish([]);
    await scanning;
    expect(manager.getDeviceDiscoveryState().acknowledged).toBe(true);
  });

  it("publishes the result without waiting for the listener to be removed", async () => {
    remove.mockImplementationOnce(() => new Promise<undefined>(() => undefined));
    discover.mockResolvedValueOnce({
      candidates: [ultimate("192.0.2.20", "AAA", "desk")],
      scannedHosts: 254,
      elapsedMs: 900,
      unsupported: false,
    });
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    const result = await manager.startDeviceDiscovery({ trigger: "startup", includeLanScan: true });

    expect(result.candidates).toHaveLength(1);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("logs a listener that cannot be removed and still publishes the result", async () => {
    remove.mockRejectedValueOnce(new Error("bridge closed"));
    discover.mockResolvedValueOnce({ candidates: [], scannedHosts: 254, elapsedMs: 900, unsupported: false });
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");

    await manager.startDeviceDiscovery({ trigger: "startup", includeLanScan: true });
    await flush();

    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "Could not stop listening for devices found during the search",
      expect.objectContaining({ error: "bridge closed" }),
    );
  });
});
