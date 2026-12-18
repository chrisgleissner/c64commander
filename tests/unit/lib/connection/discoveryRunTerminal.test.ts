/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({ discardDeviceDiscovery: vi.fn() }));
const addLogMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logging", () => ({ addLog: addLogMock }));

import { RUN_TIME_LIMIT_MS, runWithTerminalOutcome } from "@/lib/connection/discoveryRun";

describe("runWithTerminalOutcome", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    addLogMock.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("settles a run that threw while it still owns the connection, logs the stack and rethrows", async () => {
    const settle = vi.fn(async () => undefined);
    const failure = new Error("secure storage unavailable");
    await expect(
      runWithTerminalOutcome(
        "manual",
        async (claim) => {
          claim.isCurrent = () => true;
          throw failure;
        },
        settle,
      ),
    ).rejects.toBe(failure);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(settle.mock.calls[0]![0]()).toBe(true);
    expect(addLogMock).toHaveBeenCalledWith(
      "warn",
      "A connection run failed; settling it",
      expect.objectContaining({ stack: expect.stringContaining("secure storage unavailable") }),
    );
  });

  it("settles a run that never finishes once the time limit has passed, without throwing", async () => {
    const settle = vi.fn(async () => undefined);
    const outcome = runWithTerminalOutcome("startup", () => new Promise<void>(() => undefined), settle);
    await vi.advanceTimersByTimeAsync(RUN_TIME_LIMIT_MS - 1);
    expect(settle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(outcome).resolves.toBeUndefined();
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it("leaves no timer behind and does not settle a run that finished", async () => {
    const settle = vi.fn(async () => undefined);
    await runWithTerminalOutcome("manual", async () => undefined, settle);
    expect(settle).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("tells the settle step when the run no longer owns the connection", async () => {
    const settle = vi.fn(async () => undefined);
    await expect(
      runWithTerminalOutcome(
        "manual",
        async () => {
          throw new Error("late failure");
        },
        settle,
      ),
    ).rejects.toThrow("late failure");
    expect(settle.mock.calls[0]![0]()).toBe(false);
  });
});
