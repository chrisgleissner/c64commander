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

import {
  ATTEMPT_MAX_MS,
  ATTEMPT_START_WINDOW_MS,
  waitForConnectionAttempt,
} from "@/lib/welcome/waitForConnectionAttempt";

const setState = (state: string) => {
  connection.state = state;
  connection.listeners.forEach((listener) => listener());
};

describe("waitForConnectionAttempt", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    connection.state = "OFFLINE_NO_DEMO";
    connection.listeners.clear();
  });
  afterEach(() => vi.useRealTimers());

  it("waits for an attempt that starts after the call, and ends with it", async () => {
    let done = false;
    void waitForConnectionAttempt().then(() => (done = true));
    setState("DISCOVERING");
    await vi.advanceTimersByTimeAsync(ATTEMPT_START_WINDOW_MS * 2);
    expect(done).toBe(false);

    setState("OFFLINE_NO_DEMO");
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect(connection.listeners.size).toBe(0);
  });

  it("waits for an attempt already running", async () => {
    connection.state = "DISCOVERING";
    let done = false;
    void waitForConnectionAttempt().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(ATTEMPT_START_WINDOW_MS * 2);
    expect(done).toBe(false);
    setState("REAL_CONNECTED");
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });

  it("counts an attempt that never shows itself as ended after the start window", async () => {
    let done = false;
    void waitForConnectionAttempt().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(ATTEMPT_START_WINDOW_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it("never waits longer than the attempt limit", async () => {
    connection.state = "DISCOVERING";
    let done = false;
    void waitForConnectionAttempt().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(ATTEMPT_MAX_MS);
    expect(done).toBe(true);
    expect(connection.listeners.size).toBe(0);
  });
});
