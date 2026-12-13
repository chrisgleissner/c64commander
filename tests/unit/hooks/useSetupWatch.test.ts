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
const toastMock = vi.fn();

vi.mock("@/lib/connection/connectionManager", () => ({
  probeDeviceReachability: (...args: unknown[]) => probeMock(...args),
  discoverConnection: (...args: unknown[]) => discoverConnectionMock(...(args as [])),
  getConnectionSnapshot: () => ({ state: "OFFLINE_NO_DEMO" }),
}));
const discoveryMock = vi.hoisted(() => vi.fn(async () => ({ candidates: [] as unknown[] })));
const relocateMock = vi.hoisted(() => vi.fn(async (find: () => Promise<unknown[]>) => (await find()).length > 0));
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({ startDeviceDiscovery: discoveryMock }));
vi.mock("@/lib/connection/relocateSavedDevice", () => ({ relocateSelectedDevice: relocateMock }));
vi.mock("@/hooks/use-toast", () => ({ toast: (...args: unknown[]) => toastMock(...args) }));
vi.mock("@/lib/native/platform", () => ({ getPlatform: () => "android" }));
vi.mock("@/lib/appLifecycle", () => ({ getLifecycleState: () => "foreground" }));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import { useSetupWatch } from "@/hooks/useSetupWatch";
import { SETUP_FOUND } from "@/lib/connection/connectionHelpMessages";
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
    toastMock.mockClear();
    discoveryMock.mockClear();
    relocateMock.mockClear();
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

  it("connects through the normal path and says so when the C64 answers", async () => {
    probeMock.mockResolvedValue({ ok: true, deviceInfo: { product: "C64 Ultimate" }, error: null, restOutcome: "ok" });
    const { result } = renderHook(() => useSetupWatch("c64-forgot-settings", "c64u"));

    await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));

    expect(probeMock).toHaveBeenCalledWith({ deviceHost: "c64u" });
    expect(toastMock).toHaveBeenCalledWith({ title: SETUP_FOUND, alwaysVisible: true });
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
});
