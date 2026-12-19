/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connection = vi.hoisted(() => ({ state: "OFFLINE_NO_DEMO", listeners: new Set<() => void>() }));
const discovery = vi.hoisted(() => ({
  phase: "complete",
  candidates: [] as unknown[],
  acknowledged: false,
  listeners: new Set<() => void>(),
}));
vi.mock("@/lib/connection/connectionManager", () => ({
  getConnectionSnapshot: () => ({ state: connection.state }),
  subscribeConnection: (listener: () => void) => {
    connection.listeners.add(listener);
    return () => connection.listeners.delete(listener);
  },
}));
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  getDeviceDiscoveryState: () => discovery,
  subscribeDeviceDiscovery: (listener: () => void) => {
    discovery.listeners.add(listener);
    return () => discovery.listeners.delete(listener);
  },
}));

import { waitForConnectionSearchToEnd, waitForOutstandingChoiceToEnd } from "@/lib/connection/searchSettled";

const moveTo = (state: string) => {
  connection.state = state;
  connection.listeners.forEach((listener) => listener());
};
const changeDiscovery = (patch: Partial<typeof discovery>) => {
  Object.assign(discovery, patch);
  discovery.listeners.forEach((listener) => listener());
};

const settled = (promise: Promise<boolean>) => {
  const result = { value: undefined as boolean | undefined };
  void promise.then((value) => {
    result.value = value;
  });
  return result;
};

describe("waiting for a search or a choice to end", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    connection.state = "OFFLINE_NO_DEMO";
    connection.listeners.clear();
    Object.assign(discovery, { phase: "complete", candidates: [], acknowledged: false });
    discovery.listeners.clear();
  });
  afterEach(() => vi.useRealTimers());

  it("resolves at once when no search is running", async () => {
    await expect(waitForConnectionSearchToEnd(new AbortController().signal)).resolves.toBe(true);
    expect(connection.listeners.size).toBe(0);
  });

  it("waits as long as the search runs and then releases its subscription", async () => {
    connection.state = "DISCOVERING";
    const result = settled(waitForConnectionSearchToEnd(new AbortController().signal));

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(result.value).toBeUndefined();

    moveTo("OFFLINE_NO_DEMO");
    await vi.advanceTimersByTimeAsync(0);

    expect(result.value).toBe(true);
    expect(connection.listeners.size).toBe(0);
  });

  it("gives up with false and releases its subscription when its signal aborts", async () => {
    connection.state = "DISCOVERING";
    const abort = new AbortController();
    const result = settled(waitForConnectionSearchToEnd(abort.signal));

    abort.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(result.value).toBe(false);
    expect(connection.listeners.size).toBe(0);
  });

  it("reports false, not true, when its signal was aborted before it was called and the search is already over", async () => {
    const abort = new AbortController();
    abort.abort();

    await expect(waitForConnectionSearchToEnd(abort.signal)).resolves.toBe(false);
    await expect(waitForOutstandingChoiceToEnd(abort.signal)).resolves.toBe(false);
  });

  it("does not count candidates of a search that ended with an error as a choice", async () => {
    changeDiscovery({ phase: "error", candidates: [{}] });

    await expect(waitForOutstandingChoiceToEnd(new AbortController().signal)).resolves.toBe(true);
  });

  it("holds a choice outstanding until it is dismissed, connected or gone", async () => {
    changeDiscovery({ candidates: [{}] });
    const dismissed = settled(waitForOutstandingChoiceToEnd(new AbortController().signal));
    await vi.advanceTimersByTimeAsync(0);
    expect(dismissed.value).toBeUndefined();
    changeDiscovery({ acknowledged: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(dismissed.value).toBe(true);

    changeDiscovery({ acknowledged: false });
    const connected = settled(waitForOutstandingChoiceToEnd(new AbortController().signal));
    moveTo("REAL_CONNECTED");
    await vi.advanceTimersByTimeAsync(0);
    expect(connected.value).toBe(true);

    moveTo("OFFLINE_NO_DEMO");
    const gone = settled(waitForOutstandingChoiceToEnd(new AbortController().signal));
    changeDiscovery({ candidates: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(gone.value).toBe(true);
  });
});
