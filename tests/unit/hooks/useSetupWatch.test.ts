/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const probeMock = vi.fn();
const discoverConnectionMock = vi.fn(async () => undefined);
const connectionStateMock = vi.hoisted(() => ({ state: "OFFLINE_NO_DEMO" }));

vi.mock("@/lib/connection/connectionManager", () => ({
  probeDeviceReachability: (...args: unknown[]) => probeMock(...args),
  discoverConnection: (...args: unknown[]) => discoverConnectionMock(...(args as [])),
  getConnectionSnapshot: () => ({ state: connectionStateMock.state }),
}));
const discoveryMock = vi.hoisted(() => vi.fn(async () => ({ candidates: [] as unknown[] })));
const relocateMock = vi.hoisted(() => vi.fn(async (find: () => Promise<unknown[]>) => (await find()).length > 0));
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({ startDeviceDiscovery: discoveryMock }));
vi.mock("@/lib/connection/relocateSavedDevice", () => ({ relocateSelectedDevice: relocateMock }));
vi.mock("@/lib/native/platform", () => ({ getPlatform: () => "android" }));
vi.mock("@/lib/appLifecycle", () => ({ getLifecycleState: () => "foreground" }));
const addLogMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logging", () => ({ addLog: addLogMock }));

import { useSetupWatch } from "@/hooks/useSetupWatch";
import {
  SETUP_WATCH_DISCOVERY_INTERVAL_MS,
  SETUP_WATCH_MAX_MS,
  SETUP_WATCH_PROBE_INTERVAL_MS,
} from "@/lib/connection/setupWatch";

describe("useSetupWatch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    probeMock.mockReset();
    probeMock.mockResolvedValue({ ok: false, deviceInfo: null, error: "x", restOutcome: "refused" });
    discoverConnectionMock.mockClear();
    discoveryMock.mockClear();
    relocateMock.mockClear();
    addLogMock.mockClear();
    connectionStateMock.state = "OFFLINE_NO_DEMO";
  });
  afterEach(() => vi.useRealTimers());

  it("watches only for the setup situations", () => {
    const { result } = renderHook(() => useSetupWatch("password-needed", "c64u"));
    expect(result.current).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops saying it is watching when the watch reaches its time limit", async () => {
    const { result } = renderHook(() => useSetupWatch("c64-remote-control-off", "c64u"));
    expect(result.current).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_MAX_MS));
    expect(result.current).toBe(false);
  });

  it("leaves no timer running after unmount", async () => {
    const { result, unmount } = renderHook(() => useSetupWatch("c64-remote-control-off", "c64u"));
    expect(result.current).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));
    expect(probeMock).toHaveBeenCalledTimes(1);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS * 3);
    expect(probeMock).toHaveBeenCalledTimes(1);
  });

  it("stops when the situation is no longer a setup card", async () => {
    const { rerender } = renderHook(({ situation }) => useSetupWatch(situation, "c64u"), {
      initialProps: { situation: "c64-not-answering" as const } as { situation: "c64-not-answering" | "all-good" },
    });
    rerender({ situation: "all-good" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("connects through the normal path when the C64 answers", async () => {
    probeMock.mockResolvedValue({ ok: true, deviceInfo: { product: "C64 Ultimate" }, error: null, restOutcome: "ok" });
    const { result } = renderHook(() => useSetupWatch("c64-forgot-settings", "c64u"));

    await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));

    expect(probeMock).toHaveBeenCalledWith({ deviceHost: "c64u" });
    expect(discoverConnectionMock).toHaveBeenCalledWith("manual");
    expect(result.current).toBe(false);
  });
  it("searches the network for a known C64 that stopped answering, and connects where it found it", async () => {
    discoveryMock.mockResolvedValueOnce({ candidates: [{ uniqueId: "5D0464", address: "192.168.1.150" }] });
    renderHook(() => useSetupWatch("c64-off-or-moved", "c64u"));

    await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS));

    expect(relocateMock).toHaveBeenCalledTimes(1);
    expect(discoveryMock).toHaveBeenCalledWith(expect.objectContaining({ includeLanScan: true, silent: true }));
    expect(discoverConnectionMock).toHaveBeenCalledWith("manual");
  });

  it("searches the network when no address is saved, and connects once it finds a C64", async () => {
    discoveryMock.mockResolvedValueOnce({ candidates: [{ uniqueId: "5D0464", address: "192.168.1.150" }] });
    renderHook(() => useSetupWatch("c64-not-answering", null));

    await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS));

    expect(probeMock).not.toHaveBeenCalled();
    expect(discoveryMock).toHaveBeenCalledWith(expect.objectContaining({ includeLanScan: true, silent: true }));
    expect(discoverConnectionMock).toHaveBeenCalledWith("manual");
  });

  it("logs a connection that fails after the watch found the C64, with its stack", async () => {
    probeMock.mockResolvedValue({ ok: true, deviceInfo: { product: "C64 Ultimate" }, error: null, restOutcome: "ok" });
    discoverConnectionMock.mockRejectedValueOnce(new Error("connect broke"));
    renderHook(() => useSetupWatch("c64-forgot-settings", "c64u"));

    await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));

    expect(addLogMock).toHaveBeenCalledWith(
      "warn",
      "Setup watch found the C64 but could not connect",
      expect.objectContaining({ error: "connect broke", stack: expect.stringContaining("connect broke") }),
    );
  });

  it("does not leave Demo Mode for a C64 the watch found after the user chose Demo Mode", async () => {
    let answer!: (value: unknown) => void;
    probeMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { rerender } = renderHook(({ situation }) => useSetupWatch(situation, "c64u"), {
      initialProps: { situation: "c64-forgot-settings" as never },
    });
    await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));

    connectionStateMock.state = "DEMO_ACTIVE";
    rerender({ situation: null as never });
    await act(async () => answer({ ok: true, deviceInfo: null, error: null, restOutcome: "ok" }));

    expect(discoverConnectionMock).not.toHaveBeenCalled();
  });
});
