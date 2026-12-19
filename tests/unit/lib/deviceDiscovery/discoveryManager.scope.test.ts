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

describe("a request for a sweep belongs to the search that was asked, and to no other", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    discover.mockReset();
    cancelDiscovery.mockClear();
    listeners.clear();
  });

  it("is not taken by a search that was abandoned and ends after the request was made", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "startup" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    manager.discardDeviceDiscovery();
    void manager.startDeviceDiscovery({ trigger: "resume" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(2));
    const sweep = manager.searchNetworkAddresses("settings");

    finishers[0](result());
    await settle();
    finishers[1](result([ultimate("192.168.1.10")]));
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(3));
    finishers[2](result([ultimate("192.168.1.77")]));
    const found = await sweep;

    expect(optionsOf(2).includeLanScan).toBe(true);
    expect(found.candidates.map((candidate) => candidate.address).sort()).toEqual(["192.168.1.10", "192.168.1.77"]);
  });

  it("still runs when the light search it was added to fails", async () => {
    let failLight: (error: Error) => void = () => undefined;
    discover.mockImplementationOnce(() => new Promise((_resolve, reject) => (failLight = reject)));
    discover.mockImplementation(async () => result([ultimate("192.168.1.77")]));
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "startup" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    const sweep = manager.searchNetworkAddresses("settings");

    failLight(new Error("the light search failed"));
    const found = await sweep;

    expect(discover).toHaveBeenCalledTimes(2);
    expect(optionsOf(1).includeLanScan).toBe(true);
    expect(found.candidates.map((candidate) => candidate.address)).toEqual(["192.168.1.77"]);
    expect(manager.getDeviceDiscoveryState().phase).toBe("complete");
  });

  it("ends the visible light search it was added to at once, so the sweep does not wait for it", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "startup" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));

    void manager.searchNetworkAddresses("settings");

    expect(cancelDiscovery).toHaveBeenCalledWith({ scanId: scanIdOf(0) });
    finishers[0](result());
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(2));
    finishers[1](result());
  });

  it("reports what the running search asks: light first, a sweep once it was asked for, nothing at the end", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "startup" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    expect(manager.getDeviceDiscoveryState().scope).toBe("light");

    const sweep = manager.searchNetworkAddresses("settings");
    expect(manager.getDeviceDiscoveryState().scope).toBe("sweep");
    finishers[0](result());
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(2));
    finishers[1](result());
    await sweep;

    expect(manager.getDeviceDiscoveryState().scope).toBeUndefined();
  });

  it("keeps the card a person is working in, under its id, when the search ends with the same C64 listed by name", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const interaction = await import("@/lib/deviceDiscovery/candidateInteraction");
    void manager.startDeviceDiscovery({ trigger: "startup" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    const protectedByAddress = { address: "192.0.2.10", httpPort: 80, source: ["lan-scan"], requiresPassword: true };
    const named = ultimate("192.0.2.10", { hostname: "ultimate", uniqueId: "U1" });
    emit(scanIdOf(0), protectedByAddress as NativeDeviceDiscoveryCandidate);
    emit(scanIdOf(0), named);
    const shown = manager.getDeviceDiscoveryState().candidates.map((candidate) => candidate.id);
    expect(shown).toHaveLength(2);
    const addressCardId = shown.find((id) => id.startsWith("address:")) as string;
    interaction.setCandidateInteraction("picker", true, [addressCardId]);

    finishers[0](result([named]));
    await vi.waitFor(() => expect(manager.getDeviceDiscoveryState().phase).toBe("complete"));

    expect(manager.getDeviceDiscoveryState().candidates.map((candidate) => candidate.id)).toEqual([addressCardId]);
    interaction.resetCandidateInteractionForTests();
  });

  it("does not drop the card a person is working in when a later report of the search no longer lists it", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const interaction = await import("@/lib/deviceDiscovery/candidateInteraction");
    void manager.startDeviceDiscovery({ trigger: "startup" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    emit(scanIdOf(0), ultimate("192.0.2.10", { requiresPassword: true }));
    const cardId = manager.getDeviceDiscoveryState().candidates[0].id;
    interaction.setCandidateInteraction("picker", true, [cardId]);
    void manager.searchNetworkAddresses("settings");
    finishers[0](result());
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(2));

    emit(scanIdOf(1), ultimate("192.0.2.77"));

    expect(manager.getDeviceDiscoveryState().candidates.map((candidate) => candidate.id)).toContain(cardId);
    finishers[1](result());
    interaction.resetCandidateInteractionForTests();
  });

  it("starts a new search with the card a person is working in, so its password field and text stay", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const interaction = await import("@/lib/deviceDiscovery/candidateInteraction");
    void manager.startDeviceDiscovery({ trigger: "startup" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    emit(scanIdOf(0), ultimate("192.0.2.10", { requiresPassword: true }));
    finishers[0](result([ultimate("192.0.2.10", { requiresPassword: true })]));
    await vi.waitFor(() => expect(manager.getDeviceDiscoveryState().phase).toBe("complete"));
    const cardId = manager.getDeviceDiscoveryState().candidates[0].id;
    interaction.setCandidateInteraction("picker", true, [cardId]);

    void manager.searchNetworkAddresses("settings");

    expect(manager.getDeviceDiscoveryState().phase).toBe("scanning");
    expect(manager.getDeviceDiscoveryState().candidates.map((candidate) => candidate.id)).toEqual([cardId]);
    interaction.resetCandidateInteractionForTests();
  });

  it("starts a new search with an empty list when nobody works in a card", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "startup" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    finishers[0](result([ultimate("192.0.2.10")]));
    await vi.waitFor(() => expect(manager.getDeviceDiscoveryState().phase).toBe("complete"));

    void manager.searchNetworkAddresses("settings");

    expect(manager.getDeviceDiscoveryState().candidates).toEqual([]);
  });

  it("ends the sweep that Settings started when the page is left, also after a resume joined it", async () => {
    pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.searchNetworkAddresses("settings");
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    void manager.startDeviceDiscovery({ trigger: "resume" });
    expect(manager.getDeviceDiscoveryState().trigger).toBe("resume");

    manager.discardUserStartedDeviceDiscovery();

    expect(cancelDiscovery).toHaveBeenCalledWith({ scanId: scanIdOf(0) });
    expect(manager.getDeviceDiscoveryState().phase).toBe("idle");
  });

  it("leaving Settings drops the sweep that Settings added to the app's own search that has not started it, and keeps what the search found", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const automatic = manager.startDeviceDiscovery({ trigger: "resume" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    void manager.searchNetworkAddresses("settings");
    expect(manager.getDeviceDiscoveryState().trigger).toBe("settings");

    manager.discardUserStartedDeviceDiscovery();
    finishers[0](result([ultimate("192.0.2.10")]));
    const found = await automatic;

    expect(discover).toHaveBeenCalledTimes(1);
    expect(found.candidates.map((candidate) => candidate.address)).toEqual(["192.0.2.10"]);
    const state = manager.getDeviceDiscoveryState();
    expect(state.phase).toBe("complete");
    expect(state.trigger).toBe("resume");
    expect(state.candidates.map((candidate) => candidate.address)).toEqual(["192.0.2.10"]);
  });

  it("leaving Settings cancels the sweep that Settings added to the app's own search and keeps the light result", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const automatic = manager.startDeviceDiscovery({ trigger: "resume" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    void manager.searchNetworkAddresses("settings");
    finishers[0](result([ultimate("192.0.2.10")]));
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(2));

    manager.discardUserStartedDeviceDiscovery();
    expect(cancelDiscovery).toHaveBeenCalledWith({ scanId: scanIdOf(1) });
    finishers[1](result([], { cancelled: true }));
    const found = await automatic;

    expect(found.candidates.map((candidate) => candidate.address)).toEqual(["192.0.2.10"]);
    expect(manager.getDeviceDiscoveryState().trigger).toBe("resume");
    expect(manager.getDeviceDiscoveryState().phase).toBe("complete");
  });

  it("a search that Settings started itself is discarded as a whole when the page is left", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const search = manager.searchNetworkAddresses("settings");
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));

    manager.discardUserStartedDeviceDiscovery();
    finishers[0](result([ultimate("192.0.2.10")]));
    const found = await search;

    expect(found.candidates).toEqual([]);
    expect(manager.getDeviceDiscoveryState().phase).toBe("idle");
  });

  it("a request made after the late end of a discarded search joins the newer search instead of starting a third one", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const first = manager.startDeviceDiscovery({ trigger: "resume" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    manager.discardDeviceDiscovery();
    const second = manager.startDeviceDiscovery({ trigger: "resume" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(2));
    finishers[0](result());
    await first;
    await settle();

    const third = manager.startDeviceDiscovery({ trigger: "resume" });
    await settle();

    expect(discover).toHaveBeenCalledTimes(2);
    finishers[1](result());
    await second;
    await third;
  });

  it("the sweep asked for after the late end of a discarded search is kept by the newer search", async () => {
    const finishers = pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    const first = manager.startDeviceDiscovery({ trigger: "resume" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    manager.discardDeviceDiscovery();
    const second = manager.startDeviceDiscovery({ trigger: "resume" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(2));
    finishers[0](result());
    await first;
    await settle();

    const sweep = manager.searchNetworkAddresses("settings");
    await settle();
    finishers[1](result());
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(3));
    finishers[2](result());
    await second;
    await sweep;

    expect(discover.mock.calls.map(([options]) => options.includeLanScan)).toEqual([false, false, true]);
  });

  it("keeps a search that the app started by itself when the page of another search is left", async () => {
    pendingSearches();
    const manager = await import("@/lib/deviceDiscovery/discoveryManager");
    void manager.startDeviceDiscovery({ trigger: "resume" });
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));

    manager.discardUserStartedDeviceDiscovery();

    expect(cancelDiscovery).not.toHaveBeenCalled();
    expect(manager.getDeviceDiscoveryState().phase).toBe("scanning");
  });
});
