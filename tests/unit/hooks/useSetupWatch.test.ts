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
const connectionStateMock = vi.hoisted(() => ({
  state: "OFFLINE_NO_DEMO",
  listeners: new Set<() => void>(),
}));
const discardMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/connection/connectionManager", () => ({
  probeDeviceReachability: (...args: unknown[]) => probeMock(...args),
  discoverConnection: (...args: unknown[]) => discoverConnectionMock(...(args as [])),
  getConnectionSnapshot: () => ({ state: connectionStateMock.state }),
  subscribeConnection: (listener: () => void) => {
    connectionStateMock.listeners.add(listener);
    return () => connectionStateMock.listeners.delete(listener);
  },
}));
const setConnectionState = (state: string) => {
  connectionStateMock.state = state;
  connectionStateMock.listeners.forEach((listener) => listener());
};
const discoveryMock = vi.hoisted(() => vi.fn(async () => ({ candidates: [] as unknown[] })));
const relocateMock = vi.hoisted(() => vi.fn(async (find: () => Promise<unknown[]>) => (await find()).length > 0));
const discoveryStateMock = vi.hoisted(() => ({
  phase: "complete",
  candidates: [] as unknown[],
  acknowledged: false,
  listeners: new Set<() => void>(),
}));
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  startDeviceDiscovery: discoveryMock,
  getDeviceDiscoveryState: () => discoveryStateMock,
  subscribeDeviceDiscovery: (listener: () => void) => {
    discoveryStateMock.listeners.add(listener);
    return () => discoveryStateMock.listeners.delete(listener);
  },
  discardUserStartedDeviceDiscovery: discardMock,
}));
const dismissPicker = () => {
  discoveryStateMock.acknowledged = true;
  discoveryStateMock.listeners.forEach((listener) => listener());
};
vi.mock("@/lib/connection/relocateSavedDevice", () => ({ relocateSelectedDevice: relocateMock }));
vi.mock("@/lib/native/platform", () => ({ getPlatform: () => "android" }));
const lifecycle = vi.hoisted(() => ({ state: "foreground" as "foreground" | "background" }));
vi.mock("@/lib/appLifecycle", () => ({ getLifecycleState: () => lifecycle.state }));
const addLogMock = vi.hoisted(() => vi.fn());

const expectNoSweep = (search: { mock: { calls: unknown[][] } }) =>
  expect(
    search.mock.calls.filter(([options]) => (options as { includeLanScan?: boolean })?.includeLanScan === true),
  ).toEqual([]);
vi.mock("@/lib/logging", () => ({ addLog: addLogMock }));

import {
  FIRST_SETUP_RESTART_DELAYS_MS,
  FIRST_SETUP_WATCH_FOREGROUND_BUDGET_MS,
  WELCOME_WATCH_FOREGROUND_BUDGET_MS,
  useFirstSetupWatch,
  useSetupWatch,
  useWelcomeConnectWatch,
} from "@/hooks/useSetupWatch";
import { resetCandidateInteractionForTests, setCandidateInteraction } from "@/lib/deviceDiscovery/candidateInteraction";
import { closeConnectionHelp, openConnectionHelp } from "@/lib/connection/connectionHelpSheet";
import { recordNetworkStatus, resetNetworkStatusWatchForTests } from "@/lib/connection/networkStatusWatch";
import {
  SETUP_WATCH_DISCOVERY_INTERVAL_MS,
  SETUP_WATCH_MAX_MS,
  SETUP_WATCH_PROBE_INTERVAL_MS,
} from "@/lib/connection/setupWatch";

/** Advances in separate acts, so the state change a timer causes is rendered before the next timer is due. */
const advanceInSteps = async (totalMs: number, stepMs = 5_000) => {
  for (let elapsed = 0; elapsed < totalMs; elapsed += stepMs) await act(() => vi.advanceTimersByTimeAsync(stepMs));
};

describe("useSetupWatch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    probeMock.mockReset();
    probeMock.mockResolvedValue({ ok: false, deviceInfo: null, error: "x", restOutcome: "refused" });
    discoverConnectionMock.mockClear();
    discoveryMock.mockClear();
    relocateMock.mockReset();
    relocateMock.mockImplementation(async (find: () => Promise<unknown[]>) => (await find()).length > 0);
    addLogMock.mockClear();
    discardMock.mockClear();
    connectionStateMock.listeners.clear();
    discoveryStateMock.phase = "complete";
    discoveryStateMock.candidates = [];
    discoveryStateMock.acknowledged = false;
    discoveryStateMock.listeners.clear();
    connectionStateMock.state = "OFFLINE_NO_DEMO";
    lifecycle.state = "foreground";
    resetNetworkStatusWatchForTests();
  });
  afterEach(() => {
    closeConnectionHelp();
    vi.useRealTimers();
  });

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

  it.each([
    ["setup", () => useSetupWatch("c64-not-answering", "c64u"), "ok"],
    ["first setup", () => useFirstSetupWatch("c64-not-answering", "c64u"), "ok"],
    ["welcome", () => useWelcomeConnectWatch(true, "c64u"), "auth"],
  ] as const)(
    "checks again after an in-flight %s result arrives during interaction",
    async (_mode, useWatch, outcome) => {
      const found = { ok: outcome === "ok", deviceInfo: null, error: null, restOutcome: outcome };
      let answer!: (value: typeof found) => void;
      probeMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      );
      probeMock.mockResolvedValue(found);
      renderHook(useWatch);
      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));
      setCandidateInteraction("wizard-address", true);
      await act(async () => answer(found));
      expect(discoverConnectionMock).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));
      expect(probeMock).toHaveBeenCalledTimes(1);
      resetCandidateInteractionForTests();
      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));
      expect(probeMock).toHaveBeenCalledTimes(2);
      expect(discoverConnectionMock).toHaveBeenCalledTimes(1);
    },
  );

  it("connects through the normal path when the C64 answers", async () => {
    probeMock.mockResolvedValue({ ok: true, deviceInfo: { product: "C64 Ultimate" }, error: null, restOutcome: "ok" });
    const { result } = renderHook(() => useSetupWatch("c64-forgot-settings", "c64u"));

    await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));

    expect(probeMock).toHaveBeenCalledWith({ deviceHost: "c64u", recordOutcome: false });
    expect(discoverConnectionMock).toHaveBeenCalledWith("manual");
    expect(result.current).toBe(false);
  });
  it("searches the network for a known C64 that stopped answering, and connects where it found it", async () => {
    discoveryMock.mockResolvedValueOnce({ candidates: [{ uniqueId: "5D0464", address: "192.168.1.150" }] });
    renderHook(() => useSetupWatch("c64-off-or-moved", "c64u"));

    await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS));

    expect(relocateMock).toHaveBeenCalledTimes(1);
    expectNoSweep(discoveryMock);
    expect(discoveryMock).toHaveBeenCalledWith(expect.objectContaining({ silent: true }));
    expect(discoverConnectionMock).toHaveBeenCalledWith("manual");
  });

  it("searches the network when no address is saved, and connects once it finds a C64", async () => {
    discoveryMock.mockResolvedValueOnce({ candidates: [{ uniqueId: "5D0464", address: "192.168.1.150" }] });
    renderHook(() => useSetupWatch("c64-not-answering", null));

    await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS));

    expect(probeMock).not.toHaveBeenCalled();
    expectNoSweep(discoveryMock);
    expect(discoveryMock).toHaveBeenCalledWith(expect.objectContaining({ silent: true }));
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

  describe("the welcome's connect step", () => {
    it("checks every five seconds in a situation no setup card watches, while the step is open", async () => {
      renderHook(() => useWelcomeConnectWatch(true, "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS * 2));

      expect(probeMock).toHaveBeenCalledTimes(2);
      expect(probeMock).toHaveBeenCalledWith({ deviceHost: "c64u", recordOutcome: false });
    });

    it("runs no timer while the step is closed", () => {
      const { result } = renderHook(() => useWelcomeConnectWatch(false, "c64u"));
      expect(result.current).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("ignores a probe that answers after the welcome connection step closes", async () => {
      let answer!: (value: unknown) => void;
      probeMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const { rerender } = renderHook(({ open }) => useWelcomeConnectWatch(open, "c64u"), {
        initialProps: { open: true },
      });
      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));

      rerender({ open: false });
      await act(async () => answer({ ok: true, deviceInfo: null, error: null, restOutcome: "ok" }));

      expect(discoverConnectionMock).not.toHaveBeenCalled();
    });

    it("connects through the normal path when the C64 answers", async () => {
      probeMock.mockResolvedValue({ ok: true, deviceInfo: null, error: null, restOutcome: "ok" });
      renderHook(() => useWelcomeConnectWatch(true, "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));

      expect(discoverConnectionMock).toHaveBeenCalledWith("manual");
    });

    it("connects a C64 that answers while Demo Mode is active, because its user asked to connect", async () => {
      connectionStateMock.state = "DEMO_ACTIVE";
      probeMock.mockResolvedValue({ ok: true, deviceInfo: null, error: null, restOutcome: "ok" });
      renderHook(() => useWelcomeConnectWatch(true, "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));

      expect(discoverConnectionMock).toHaveBeenCalledWith("manual");
    });

    it.each(["REAL_CONNECTED", "DISCOVERING"])("starts no connection while the app is already %s", async (state) => {
      connectionStateMock.state = state;
      probeMock.mockResolvedValue({ ok: true, deviceInfo: null, error: null, restOutcome: "ok" });
      renderHook(() => useWelcomeConnectWatch(true, "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));

      expect(discoverConnectionMock).not.toHaveBeenCalled();
    });

    it("sends the probe without recording an outcome, so a C64 that does not answer changes no connection state", async () => {
      connectionStateMock.state = "DEMO_ACTIVE";
      renderHook(() => useWelcomeConnectWatch(true, "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS * 3));

      expect(probeMock).toHaveBeenCalledTimes(3);
      expect(probeMock.mock.calls.every(([options]) => options.recordOutcome === false)).toBe(true);
      expect(discoverConnectionMock).not.toHaveBeenCalled();
    });

    it("keeps watching if a reachable device fails to connect", async () => {
      probeMock.mockResolvedValueOnce({ ok: true, deviceInfo: null, error: null, restOutcome: "ok" });
      discoverConnectionMock.mockRejectedValueOnce(new Error("connect broke"));
      renderHook(() => useWelcomeConnectWatch(true, "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));
      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));

      expect(discoverConnectionMock).toHaveBeenCalledTimes(1);
      expect(probeMock).toHaveBeenCalledTimes(2);
    });

    it("lets the user handle a password challenge without starting another connection attempt", async () => {
      probeMock.mockResolvedValue({ ok: false, deviceInfo: null, error: "Password required", restOutcome: "auth" });
      renderHook(() => useWelcomeConnectWatch(true, "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS * 3));

      expect(discoverConnectionMock).toHaveBeenCalledTimes(1);
      expect(probeMock).toHaveBeenCalledTimes(1);
    });

    it("publishes what its network search finds, so the welcome can show it", async () => {
      renderHook(() => useWelcomeConnectWatch(true, "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS));

      expectNoSweep(discoveryMock);
      expect(discoveryMock).toHaveBeenCalledWith(expect.objectContaining({ silent: false }));
    });

    it("searches even with no saved C64, which the setup card does not", async () => {
      relocateMock.mockImplementation(async () => false);
      renderHook(() => useWelcomeConnectWatch(true, "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS));

      expect(discoveryMock).toHaveBeenCalledWith(expect.objectContaining({ silent: false }));
    });

    it("publishes candidates without connecting or relocating when no C64 is selected", async () => {
      discoveryMock.mockResolvedValueOnce({ candidates: [{ uniqueId: "5D0464", address: "192.168.1.150" }] });
      renderHook(() => useWelcomeConnectWatch(true, null));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS));

      expect(discoveryMock).toHaveBeenCalledWith(expect.objectContaining({ silent: false }));
      expect(relocateMock).not.toHaveBeenCalled();
      expect(discoverConnectionMock).not.toHaveBeenCalled();
    });

    it("keeps its search silent for a setup card, as before", async () => {
      renderHook(() => useSetupWatch("c64-not-answering", "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS));

      expect(discoveryMock).toHaveBeenCalledWith(expect.objectContaining({ silent: true }));
      expect(discoveryMock).not.toHaveBeenCalledWith(expect.objectContaining({ silent: false }));
    });

    it("drops the results its unfinished search would still publish once the step closes or its time limit ends", async () => {
      const { rerender } = renderHook(({ open }) => useWelcomeConnectWatch(open, "c64u"), {
        initialProps: { open: true },
      });
      expect(discardMock).not.toHaveBeenCalled();

      rerender({ open: false });

      expect(discardMock).toHaveBeenCalledTimes(1);
    });

    it("keeps the results its search published when it only starts over", async () => {
      renderHook(() => useWelcomeConnectWatch(true, "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_MAX_MS + 60_000));

      expect(discardMock).not.toHaveBeenCalled();
    });

    it("starts watching again when its time limit is reached while the step is still open", async () => {
      const { result } = renderHook(() => useWelcomeConnectWatch(true, "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_MAX_MS));
      const probesAtLimit = probeMock.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));

      expect(result.current).toBe(true);
      expect(probeMock.mock.calls.length).toBeGreaterThan(probesAtLimit);
    });
  });

  describe("the welcome's connect step and its foreground time limit", () => {
    const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

    it("stops searching once the step has been open for 15 minutes of foreground time", async () => {
      const { result } = renderHook(() => useWelcomeConnectWatch(true, "c64u"));
      await advance(WELCOME_WATCH_FOREGROUND_BUDGET_MS - SETUP_WATCH_PROBE_INTERVAL_MS);
      expect(result.current).toBe(true);

      await advance(SETUP_WATCH_PROBE_INTERVAL_MS);
      const probesAtLimit = probeMock.mock.calls.length;
      await advance(SETUP_WATCH_MAX_MS);

      expect(result.current).toBe(false);
      expect(probeMock.mock.calls.length).toBe(probesAtLimit);
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each(["pointerdown", "keydown"])("searches again when the user %s after it stopped", async (type) => {
      const { result } = renderHook(() => useWelcomeConnectWatch(true, "c64u"));
      await advance(WELCOME_WATCH_FOREGROUND_BUDGET_MS);
      expect(result.current).toBe(false);

      act(() => {
        document.dispatchEvent(new Event(type));
      });

      expect(result.current).toBe(true);
    });

    it("keeps searching while the user keeps touching the screen", async () => {
      const { result } = renderHook(() => useWelcomeConnectWatch(true, "c64u"));
      for (let minute = 0; minute < 30; minute += 10) {
        await advance(10 * 60_000);
        act(() => {
          document.dispatchEvent(new Event("pointerdown"));
        });
      }

      expect(result.current).toBe(true);
    });
  });

  describe("useFirstSetupWatch", () => {
    const found = { candidates: [{ uniqueId: "5D0464", address: "192.168.1.150" }] };

    beforeEach(() => discoveryMock.mockReset().mockResolvedValue({ candidates: [] }));

    it("opens the search that lets the user choose when its network search finds a C64, with no saved identity to match", async () => {
      relocateMock.mockImplementation(async () => false);
      discoveryMock.mockResolvedValueOnce(found);
      discoveryStateMock.candidates = found.candidates;
      const { result } = renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS));

      expect(relocateMock).not.toHaveBeenCalled();
      expectNoSweep(discoveryMock);
      expect(discoveryMock).toHaveBeenCalledWith(expect.objectContaining({ silent: true }));
      expect(discoverConnectionMock).toHaveBeenCalledTimes(1);
      expect(discoverConnectionMock).toHaveBeenCalledWith("resume");
      expect(result.current).toBe(false);
    });

    it("does not search again after a find, so a picker the user dismissed is not opened a second time", async () => {
      discoveryMock.mockResolvedValue(found);
      discoveryStateMock.candidates = found.candidates;
      renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS));
      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS * 2));

      expect(discoverConnectionMock).toHaveBeenCalledTimes(1);
      expect(discoveryMock).toHaveBeenCalledTimes(1);
    });

    it("watches again when the search that follows a find finds nothing to connect to or choose from", async () => {
      discoveryMock.mockResolvedValue(found);
      renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS));
      expect(discoverConnectionMock).toHaveBeenCalledTimes(1);
      await advanceInSteps(SETUP_WATCH_DISCOVERY_INTERVAL_MS * 2);

      expect(discoverConnectionMock).toHaveBeenCalledTimes(2);
    });

    it("decides about watching again from what the search it started leaves, not from the result before it", async () => {
      discoveryMock.mockResolvedValue(found);
      discoveryStateMock.candidates = [];
      discoverConnectionMock.mockImplementationOnce(async () => {
        setConnectionState("DISCOVERING");
        setTimeout(() => {
          discoveryStateMock.candidates = found.candidates;
          setConnectionState("OFFLINE_NO_DEMO");
        }, 20_000);
      });
      renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS * 4));

      expect(discoverConnectionMock).toHaveBeenCalledTimes(1);
    });

    it("watches again when the search it started ends with no C64, although the result before it listed one", async () => {
      discoveryMock.mockResolvedValue(found);
      discoveryStateMock.candidates = found.candidates;
      discoverConnectionMock.mockImplementationOnce(async () => {
        setConnectionState("DISCOVERING");
        setTimeout(() => {
          discoveryStateMock.candidates = [];
          setConnectionState("OFFLINE_NO_DEMO");
        }, 20_000);
      });
      renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));

      await advanceInSteps(SETUP_WATCH_DISCOVERY_INTERVAL_MS * 4);

      expect(discoverConnectionMock.mock.calls.length).toBeGreaterThan(1);
    });

    it("waits for a search that runs longer than half a minute before it decides", async () => {
      discoveryMock.mockResolvedValue(found);
      discoverConnectionMock.mockImplementationOnce(async () => {
        setConnectionState("DISCOVERING");
        setTimeout(() => {
          discoveryStateMock.candidates = found.candidates;
          setConnectionState("OFFLINE_NO_DEMO");
        }, 70_000);
      });
      renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));

      await advanceInSteps(200_000);

      expect(discoverConnectionMock).toHaveBeenCalledTimes(1);
    });

    it("watches again once the user has dismissed the picker its search opened without connecting", async () => {
      discoveryMock.mockResolvedValue(found);
      discoveryStateMock.candidates = found.candidates;
      renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));
      await advanceInSteps(SETUP_WATCH_DISCOVERY_INTERVAL_MS * 4);
      expect(discoverConnectionMock).toHaveBeenCalledTimes(1);

      act(() => dismissPicker());
      await advanceInSteps(FIRST_SETUP_RESTART_DELAYS_MS[0] + SETUP_WATCH_DISCOVERY_INTERVAL_MS * 3);

      expect(discoverConnectionMock.mock.calls.length).toBeGreaterThan(1);
    });

    it("waits longer before each further look when the C64 answers but the connection leads nowhere", async () => {
      probeMock.mockResolvedValue({
        ok: true,
        deviceInfo: { product: "C64 Ultimate" },
        error: null,
        restOutcome: "ok",
      });
      renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));
      const [first, second] = FIRST_SETUP_RESTART_DELAYS_MS;

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));
      expect(discoverConnectionMock).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(first - 1));
      expect(discoverConnectionMock).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(1));
      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS + 50));
      expect(discoverConnectionMock).toHaveBeenCalledTimes(2);
      await act(() => vi.advanceTimersByTimeAsync(second - 1));
      expect(discoverConnectionMock).toHaveBeenCalledTimes(2);
      await act(() => vi.advanceTimersByTimeAsync(1));
      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS + 50));
      expect(discoverConnectionMock).toHaveBeenCalledTimes(3);
    });

    it("does not watch again when the search that follows a find connected", async () => {
      discoveryMock.mockResolvedValue(found);
      discoverConnectionMock.mockImplementationOnce(async () => {
        connectionStateMock.state = "REAL_CONNECTED";
      });
      const { result } = renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS * 3));

      expect(discoverConnectionMock).toHaveBeenCalledTimes(1);
      expect(result.current).toBe(false);
    });

    it("keeps looking after its time limit, which the setup card does not", async () => {
      const { result } = renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_MAX_MS));
      const probesAtLimit = probeMock.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));

      expect(result.current).toBe(true);
      expect(probeMock.mock.calls.length).toBeGreaterThan(probesAtLimit);
    });

    describe("its foreground time limit", () => {
      const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      const changeLifecycle = (state: "foreground" | "background") => {
        lifecycle.state = state;
        act(() => {
          document.dispatchEvent(new Event("visibilitychange"));
        });
      };
      const watchUntilGivenUp = async () => {
        const hook = renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));
        await advance(FIRST_SETUP_WATCH_FOREGROUND_BUDGET_MS);
        expect(hook.result.current).toBe(false);
        return hook;
      };

      it("stops looking once the app has been in the foreground for 15 minutes", async () => {
        const { result } = renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));
        await advance(FIRST_SETUP_WATCH_FOREGROUND_BUDGET_MS - SETUP_WATCH_PROBE_INTERVAL_MS);
        expect(result.current).toBe(true);

        await advance(SETUP_WATCH_PROBE_INTERVAL_MS);
        const probesAtLimit = probeMock.mock.calls.length;
        await advance(SETUP_WATCH_MAX_MS);

        expect(result.current).toBe(false);
        expect(probeMock.mock.calls.length).toBe(probesAtLimit);
        expect(vi.getTimerCount()).toBe(0);
      });

      it("does not count the time in the background, and starts again when the app returns", async () => {
        const { result } = renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));
        await advance(10 * 60_000);
        changeLifecycle("background");
        const probesWhenHidden = probeMock.mock.calls.length;
        await advance(60 * 60_000);
        expect(probeMock.mock.calls.length).toBe(probesWhenHidden);

        changeLifecycle("foreground");
        await advance(14 * 60_000);
        expect(result.current).toBe(true);

        await advance(60_000);
        expect(result.current).toBe(false);
      });

      it("looks again when the phone gets a network", async () => {
        const { result } = await watchUntilGivenUp();

        recordNetworkStatus({ online: true, supported: true, transport: "wifi" });
        recordNetworkStatus({ online: false, supported: true, transport: "none" });
        act(() => recordNetworkStatus({ online: true, supported: true, transport: "wifi" }));

        expect(result.current).toBe(true);
      });

      it("looks again when the phone moves to another network type", async () => {
        recordNetworkStatus({ online: true, supported: true, transport: "cellular" });
        const { result } = await watchUntilGivenUp();

        act(() => recordNetworkStatus({ online: true, supported: true, transport: "wifi" }));

        expect(result.current).toBe(true);
      });

      it("looks again when the user opens the connection help", async () => {
        const { result } = await watchUntilGivenUp();

        act(() => openConnectionHelp());

        expect(result.current).toBe(true);
      });

      it("does not look again when the connection help is closed", async () => {
        const { result } = await watchUntilGivenUp();
        act(() => openConnectionHelp());
        await advance(FIRST_SETUP_WATCH_FOREGROUND_BUDGET_MS);
        expect(result.current).toBe(false);

        act(() => closeConnectionHelp());

        expect(result.current).toBe(false);
      });

      it("does not limit the setup card of a user who connected before, which has its own time limit", async () => {
        const { result } = renderHook(() => useSetupWatch("c64-not-answering", "c64u"));
        await advance(SETUP_WATCH_MAX_MS - 1);
        expect(result.current).toBe(true);
      });
    });

    it("connects through the same search when the saved address itself answers", async () => {
      probeMock.mockResolvedValue({ ok: true, deviceInfo: null, error: null, restOutcome: "ok" });
      renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_PROBE_INTERVAL_MS));

      expect(discoverConnectionMock).toHaveBeenCalledWith("resume");
    });

    it("leaves Demo Mode alone when a C64 turns up", async () => {
      connectionStateMock.state = "DEMO_ACTIVE";
      discoveryMock.mockResolvedValueOnce(found);
      renderHook(() => useFirstSetupWatch("c64-not-answering", "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS));

      expect(discoverConnectionMock).not.toHaveBeenCalled();
    });

    it("watches only for the situations a missing C64 causes", () => {
      const { result } = renderHook(() => useFirstSetupWatch("password-needed", "c64u"));

      expect(result.current).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("leaves the setup card's search silent and still matching identity for a user who connected before", async () => {
      discoveryMock.mockResolvedValueOnce(found);
      relocateMock.mockImplementation(async () => false);
      renderHook(() => useSetupWatch("c64-not-answering", "c64u"));

      await act(() => vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS));

      expect(relocateMock).toHaveBeenCalledTimes(1);
      expect(discoverConnectionMock).not.toHaveBeenCalled();
    });
  });
});
