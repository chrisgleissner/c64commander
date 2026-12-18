/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connection = vi.hoisted(() => ({ state: "OFFLINE_NO_DEMO", listeners: new Set<() => void>() }));
vi.mock("@/lib/connection/connectionManager", () => ({
  getConnectionSnapshot: () => ({ state: connection.state }),
  subscribeConnection: (listener: () => void) => {
    connection.listeners.add(listener);
    return () => connection.listeners.delete(listener);
  },
}));

import { SEARCH_SETTLE_MAX_WAIT_MS, waitForConnectionSearchToEnd } from "@/lib/connection/searchSettled";

const moveTo = (state: string) => {
  connection.state = state;
  connection.listeners.forEach((listener) => listener());
};

describe("waitForConnectionSearchToEnd", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    connection.state = "OFFLINE_NO_DEMO";
    connection.listeners.clear();
  });
  afterEach(() => vi.useRealTimers());

  it("resolves at once when no search is running", async () => {
    await expect(waitForConnectionSearchToEnd()).resolves.toBeUndefined();
    expect(connection.listeners.size).toBe(0);
  });

  it("resolves when the search ends and releases its subscription and timer", async () => {
    connection.state = "DISCOVERING";
    const waited = vi.fn();
    void waitForConnectionSearchToEnd().then(waited);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(waited).not.toHaveBeenCalled();

    moveTo("OFFLINE_NO_DEMO");
    await vi.advanceTimersByTimeAsync(0);

    expect(waited).toHaveBeenCalledTimes(1);
    expect(connection.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up after its limit when the search never ends", async () => {
    connection.state = "DISCOVERING";
    const waited = vi.fn();
    void waitForConnectionSearchToEnd().then(waited);

    await vi.advanceTimersByTimeAsync(SEARCH_SETTLE_MAX_WAIT_MS);

    expect(waited).toHaveBeenCalledTimes(1);
    expect(connection.listeners.size).toBe(0);
  });
});
