/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { readConfig, resolveTarget, stopServer, addLogMock } = vi.hoisted(() => ({
  readConfig: vi.fn(),
  resolveTarget: vi.fn(() => ({ baseUrl: "http://c64u", deviceHost: "c64u" })),
  stopServer: vi.fn(),
  addLogMock: vi.fn(),
}));

vi.mock("@/lib/c64api", () => ({
  readC64APIConfigFromStorage: readConfig,
  resolveStoredC64APITarget: resolveTarget,
}));
vi.mock("@/lib/mock/mockServer", () => ({ stopMockServer: stopServer }));
vi.mock("@/lib/logging", () => ({ addLog: addLogMock }));

import { boundedStep } from "@/lib/connection/boundedStep";
import {
  isDemoServerStarted,
  markDemoServerStarted,
  readStoredConfigForTransition,
  stopDemoServer,
} from "@/lib/connection/transitionSteps";

describe("transition steps", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => vi.useRealTimers());

  it("boundedStep rejects a step that never finishes", async () => {
    const outcome = boundedStep("A step", new Promise(() => undefined), 500);
    const rejected = expect(outcome).rejects.toThrow("A step did not finish within 500 ms");
    await vi.advanceTimersByTimeAsync(500);
    await rejected;
  });

  it("boundedStep leaves no timer behind when the step finishes", async () => {
    await expect(boundedStep("A step", Promise.resolve(3), 500)).resolves.toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a password that cannot be read is logged with its stack and the stored target is kept without it", async () => {
    readConfig.mockRejectedValueOnce(new Error("keystore locked"));
    const read = await readStoredConfigForTransition("manual");
    expect(read).toEqual({
      config: { baseUrl: "http://c64u", deviceHost: "c64u", password: undefined },
      passwordUnreadable: true,
    });
    expect(addLogMock).toHaveBeenCalledWith(
      "warn",
      "Saved password could not be read",
      expect.objectContaining({ error: "keystore locked", stack: expect.stringContaining("keystore locked") }),
    );
  });

  it("a password read that never finishes ends as an unreadable password", async () => {
    readConfig.mockReturnValueOnce(new Promise(() => undefined));
    const pending = readStoredConfigForTransition("startup");
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pending).resolves.toMatchObject({ passwordUnreadable: true });
  });

  it("stopping the simulated device never throws and still forgets that it was started", async () => {
    markDemoServerStarted();
    stopServer.mockRejectedValueOnce(new Error("port busy"));
    await expect(stopDemoServer()).resolves.toBeUndefined();
    expect(isDemoServerStarted()).toBe(false);
    expect(addLogMock).toHaveBeenCalledWith("warn", "Failed to stop the simulated device", expect.any(Object));
  });
});
