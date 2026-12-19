/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  state: "OFFLINE_NO_DEMO" as string,
  transitionAt: 1,
  discoverConnection: vi.fn(async () => undefined),
  revalidate: vi.fn(async () => undefined),
  addLog: vi.fn(),
}));

vi.mock("@/lib/connection/connectionManager", () => ({
  discoverConnection: mocks.discoverConnection,
  getConnectionSnapshot: () => ({ state: mocks.state, lastTransitionAtMs: mocks.transitionAt }),
}));
vi.mock("@/lib/connection/networkTransitions", () => ({ revalidateConnectionOnResume: mocks.revalidate }));
vi.mock("@/lib/logging", () => ({
  addLog: mocks.addLog,
  buildErrorLogDetails: (error: Error) => ({ error: error.message }),
}));

import {
  DEFERRED_SWITCH_MAX_AGE_MS,
  installNetworkTypeRecovery,
  isNetworkTypeSwitch,
  NETWORK_TYPE_QUIET_MS,
  subscribeNetworkTypeSettled,
} from "@/lib/connection/networkTypeRecovery";
import { recordNetworkStatus, resetNetworkStatusWatchForTests } from "@/lib/connection/networkStatusWatch";
import {
  NETWORK_SWITCH_SCAN_MIN_GAP_MS,
  resetNetworkSwitchScanLimitForTests,
} from "@/lib/connection/networkSwitchScanLimit";

type Transport = "wifi" | "ethernet" | "cellular" | "vpn" | "unknown" | "none";

const report = (transport: Transport, online = true) => recordNetworkStatus({ online, supported: true, transport });
const settle = () => vi.advanceTimersByTimeAsync(NETWORK_TYPE_QUIET_MS + 10);

describe("network type recovery", () => {
  let mayRun: ReturnType<typeof vi.fn>;
  let uninstall: () => void;
  let retry: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    resetNetworkStatusWatchForTests();
    resetNetworkSwitchScanLimitForTests();
    mocks.state = "OFFLINE_NO_DEMO";
    mocks.discoverConnection.mockReset();
    mocks.discoverConnection.mockImplementation(async () => {
      mocks.transitionAt += 1;
    });
    mocks.revalidate.mockClear();
    mocks.addLog.mockClear();
    mayRun = vi.fn(() => true);
    retry = () => undefined;
    uninstall = installNetworkTypeRecovery({
      mayRun,
      subscribeRetry: (listener) => {
        retry = listener;
        return () => {
          retry = () => undefined;
        };
      },
    });
  });

  afterEach(() => {
    uninstall();
    vi.useRealTimers();
  });

  it("starts one search when the phone moves from mobile data to Wi-Fi without leaving the app", async () => {
    report("cellular");
    report("wifi");
    await settle();

    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);
    expect(mocks.discoverConnection).toHaveBeenCalledWith("resume");
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });

  it("drops a pending check when the phone loses the network and gets mobile data back within the quiet period", async () => {
    report("cellular");
    report("wifi");
    report("none", false);
    report("cellular");
    await settle();

    expect(mocks.discoverConnection).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });

  it("does not search for the home network when the phone left it while the connection was being revalidated", async () => {
    mocks.state = "REAL_CONNECTED";
    let finishRevalidation: () => void = () => undefined;
    mocks.revalidate.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          finishRevalidation = () => {
            mocks.state = "OFFLINE_NO_DEMO";
            resolve(undefined);
          };
        }),
    );
    report("cellular");
    report("wifi");
    await settle();
    expect(mocks.revalidate).toHaveBeenCalledTimes(1);

    report("none", false);
    report("cellular");
    finishRevalidation();
    await settle();

    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("searches when the phone arrives on Ethernet", async () => {
    report("cellular");
    report("ethernet");
    await settle();

    expect(mocks.discoverConnection).toHaveBeenCalledWith("resume");
  });

  it("checks a connected C64 once when the phone moves from Wi-Fi to mobile data, and does not search", async () => {
    mocks.state = "REAL_CONNECTED";
    report("wifi");
    report("cellular");
    await settle();

    expect(mocks.revalidate).toHaveBeenCalledTimes(1);
    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("does not search when the phone arrives on mobile data", async () => {
    report("wifi");
    report("cellular");
    await settle();

    expect(mocks.discoverConnection).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });

  it("probes the stored address of an automatic Demo Mode once on arrival at Wi-Fi", async () => {
    mocks.state = "DEMO_ACTIVE";
    report("cellular");
    report("wifi");
    await settle();

    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);
    expect(mocks.discoverConnection).toHaveBeenCalledWith("background");
  });

  it("turns repeated reports of one switch into a single check", async () => {
    report("cellular");
    report("wifi");
    await vi.advanceTimersByTimeAsync(400);
    report("cellular");
    await vi.advanceTimersByTimeAsync(400);
    report("wifi");
    await settle();

    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);
  });

  it("never starts a second check while one is running and runs a switch that arrived meanwhile once afterwards", async () => {
    let finish: () => void = () => undefined;
    mocks.discoverConnection.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    report("cellular");
    report("wifi");
    await settle();
    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);

    report("cellular");
    report("ethernet");
    await settle();
    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(NETWORK_SWITCH_SCAN_MIN_GAP_MS);
    finish();
    await settle();
    expect(mocks.discoverConnection).toHaveBeenCalledTimes(2);
  });

  it("ignores a network whose type is unknown instead of treating it as mobile data", async () => {
    mocks.state = "REAL_CONNECTED";
    report("wifi");
    report("unknown");
    await settle();
    report("wifi");
    await settle();

    expect(mocks.revalidate).not.toHaveBeenCalled();
    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("leaves a network that comes back to the existing edge handling", async () => {
    report("none", false);
    report("wifi");
    await settle();

    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("does nothing while the app may not run automatic work", async () => {
    mayRun.mockReturnValue(false);
    report("cellular");
    report("wifi");
    await settle();

    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it.each(["UNKNOWN", "DISCOVERING"])(
    "keeps a switch that arrives while the connection is %s and handles it once that ends",
    async (busyState) => {
      mocks.state = busyState;
      report("cellular");
      report("wifi");
      await settle();
      expect(mocks.discoverConnection).not.toHaveBeenCalled();

      mocks.state = "OFFLINE_NO_DEMO";
      retry();
      await settle();

      expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);
      expect(mocks.discoverConnection).toHaveBeenCalledWith("resume");
    },
  );

  it("keeps a switch that arrives while the app is hidden and handles it once the app is visible", async () => {
    mayRun.mockReturnValue(false);
    report("cellular");
    report("wifi");
    await settle();
    retry();
    await settle();
    expect(mocks.discoverConnection).not.toHaveBeenCalled();

    mayRun.mockReturnValue(true);
    retry();
    await settle();

    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);
  });

  const replayedChecks = () =>
    mocks.addLog.mock.calls.filter(
      ([, message, details]) =>
        message === "Network type changed; checking the connection" && (details as { replay?: boolean }).replay,
    ).length;

  it("does not start a check of a kept switch while the app is hidden", async () => {
    mayRun.mockReturnValue(false);
    report("cellular");
    report("wifi");
    await settle();

    retry();
    await settle();
    expect(replayedChecks()).toBe(0);

    mayRun.mockReturnValue(true);
    retry();
    await settle();
    expect(replayedChecks()).toBe(1);
  });

  it("does not start a check of a kept switch while the connection is being set up", async () => {
    mocks.state = "DISCOVERING";
    report("cellular");
    report("wifi");
    await settle();

    retry();
    await settle();
    expect(replayedChecks()).toBe(0);

    mocks.state = "OFFLINE_NO_DEMO";
    retry();
    await settle();
    expect(replayedChecks()).toBe(1);
  });

  it("keeps a switch that is waiting for the connection when the phone then reports a network of unknown type", async () => {
    mocks.state = "DISCOVERING";
    report("cellular");
    report("wifi");
    await settle();
    report("unknown");
    await settle();

    mocks.state = "OFFLINE_NO_DEMO";
    retry();
    await settle();

    expect(replayedChecks()).toBe(1);
  });

  it("drops a switch that is waiting for the connection when the phone loses the network", async () => {
    mocks.state = "DISCOVERING";
    report("cellular");
    report("wifi");
    await settle();
    report("none", false);
    await settle();

    mocks.state = "OFFLINE_NO_DEMO";
    retry();
    await settle();

    expect(replayedChecks()).toBe(0);
  });

  it("handles a kept switch only once, and does not tell the listeners about it a second time", async () => {
    const listener = vi.fn();
    const stop = subscribeNetworkTypeSettled(listener);
    mayRun.mockReturnValue(false);
    report("cellular");
    report("wifi");
    await settle();
    mayRun.mockReturnValue(true);
    retry();
    await settle();
    retry();
    await settle();
    stop();

    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("drops a kept switch that is older than the time it stays worth acting on", async () => {
    mayRun.mockReturnValue(false);
    report("cellular");
    report("wifi");
    await settle();
    await vi.advanceTimersByTimeAsync(DEFERRED_SWITCH_MAX_AGE_MS + 1);

    mayRun.mockReturnValue(true);
    retry();
    await settle();

    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("replaces a kept switch with a newer one", async () => {
    mayRun.mockReturnValue(false);
    report("cellular");
    report("wifi");
    await settle();
    mayRun.mockReturnValue(true);
    report("cellular");
    await settle();
    retry();
    await settle();

    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("runs the search of a second switch at the end of the 30 s gap instead of dropping it", async () => {
    report("cellular");
    report("wifi");
    await settle();
    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);

    report("cellular");
    report("ethernet");
    await settle();
    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(NETWORK_SWITCH_SCAN_MIN_GAP_MS);
    expect(mocks.discoverConnection).toHaveBeenCalledTimes(2);
  });

  it("counts the 30 s gap from the end of a search that takes 20 s, not from its start", async () => {
    mocks.discoverConnection.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20_000));
      mocks.transitionAt += 1;
    });
    report("cellular");
    report("wifi");
    await settle();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);

    report("cellular");
    report("ethernet");
    await settle();
    await vi.advanceTimersByTimeAsync(NETWORK_SWITCH_SCAN_MIN_GAP_MS - NETWORK_TYPE_QUIET_MS - 1_000);
    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(mocks.discoverConnection).toHaveBeenCalledTimes(2);
  });

  it("keeps one timer for the end of the gap when a newer switch replaces the one that was waiting for it", async () => {
    report("cellular");
    report("wifi");
    await settle();
    report("cellular");
    report("ethernet");
    await settle();
    expect(vi.getTimerCount()).toBe(1);

    report("cellular");
    report("wifi");
    await settle();

    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(NETWORK_SWITCH_SCAN_MIN_GAP_MS);
    expect(mocks.discoverConnection).toHaveBeenCalledTimes(2);
  });

  it("searches for the C64 when checking a connection that was still marked connected shows it gone", async () => {
    mocks.state = "REAL_CONNECTED";
    mocks.revalidate.mockImplementationOnce(async () => {
      mocks.state = "OFFLINE_NO_DEMO";
    });
    report("cellular");
    report("wifi");
    await settle();

    expect(mocks.revalidate).toHaveBeenCalledTimes(1);
    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);
    expect(mocks.discoverConnection).toHaveBeenCalledWith("resume");
  });

  it("does not search for the C64 after that check when the phone left the home network while it ran", async () => {
    mocks.state = "REAL_CONNECTED";
    mocks.revalidate.mockImplementationOnce(async () => {
      mocks.state = "OFFLINE_NO_DEMO";
      report("wifi");
      report("cellular");
    });
    report("cellular");
    report("wifi");
    await settle();

    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("waits with the search when the app may not search any more once that check shows the C64 gone", async () => {
    mocks.state = "REAL_CONNECTED";
    mocks.revalidate.mockImplementationOnce(async () => {
      mocks.state = "OFFLINE_NO_DEMO";
      mayRun.mockReturnValue(false);
    });
    report("cellular");
    report("wifi");
    await settle();
    expect(mocks.discoverConnection).not.toHaveBeenCalled();

    mayRun.mockReturnValue(true);
    retry();
    await settle();

    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);
  });

  it("does not bring back a switch that a newer one replaced while the older check was running", async () => {
    mocks.state = "REAL_CONNECTED";
    mocks.revalidate.mockImplementationOnce(async () => {
      mocks.state = "OFFLINE_NO_DEMO";
      mayRun.mockReturnValueOnce(false);
      report("wifi");
      report("cellular");
    });
    report("cellular");
    report("wifi");
    await settle();
    await settle();

    retry();
    await settle();

    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("does not search when checking a connection that was still marked connected finds the C64 there", async () => {
    mocks.state = "REAL_CONNECTED";
    report("cellular");
    report("wifi");
    await settle();

    expect(mocks.revalidate).toHaveBeenCalledTimes(1);
    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("does not search for the C64 after that check when the network is not a home network", async () => {
    mocks.state = "REAL_CONNECTED";
    mocks.revalidate.mockImplementationOnce(async () => {
      mocks.state = "OFFLINE_NO_DEMO";
    });
    report("wifi");
    report("cellular");
    await settle();

    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("does not use up the gap when the search was skipped", async () => {
    mocks.discoverConnection.mockImplementation(async () => undefined);
    report("cellular");
    report("wifi");
    await settle();
    report("cellular");
    report("ethernet");
    await settle();

    expect(mocks.discoverConnection).toHaveBeenCalledTimes(2);
  });

  it("uses up the gap when the search it started is still running as the call returns", async () => {
    mocks.discoverConnection.mockImplementation(async () => {
      mocks.transitionAt += 1;
      mocks.state = "DISCOVERING";
    });
    report("cellular");
    report("wifi");
    await settle();
    mocks.state = "OFFLINE_NO_DEMO";
    report("cellular");
    report("ethernet");
    await settle();

    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);
  });

  it("does not replay a switch that has been kept for longer than two minutes because it was kept again", async () => {
    mayRun.mockReturnValue(false);
    report("cellular");
    report("wifi");
    await settle();
    await vi.advanceTimersByTimeAsync(100_000);

    mayRun.mockReturnValue(true);
    retry();
    mocks.state = "UNKNOWN";
    await settle();
    expect(mocks.discoverConnection).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30_000);
    mocks.state = "OFFLINE_NO_DEMO";
    retry();
    await settle();

    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("drops a kept switch once a search has started after it, so the search is not made twice", async () => {
    mayRun.mockReturnValue(false);
    report("cellular");
    report("wifi");
    await settle();

    mocks.state = "DISCOVERING";
    mocks.transitionAt = Date.now();
    retry();
    mocks.state = "OFFLINE_NO_DEMO";
    mayRun.mockReturnValue(true);
    retry();
    await settle();

    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("keeps a kept switch when the search that was running had started before it", async () => {
    mocks.state = "DISCOVERING";
    mocks.transitionAt = Date.now() - 1000;
    report("cellular");
    report("wifi");
    await settle();

    mocks.state = "OFFLINE_NO_DEMO";
    retry();
    await settle();

    expect(mocks.discoverConnection).toHaveBeenCalledTimes(1);
  });

  it("checks a connected C64 on every switch, because that is no search", async () => {
    mocks.state = "REAL_CONNECTED";
    report("wifi");
    report("cellular");
    await settle();
    report("wifi");
    await settle();

    expect(mocks.revalidate).toHaveBeenCalledTimes(2);
  });

  it("does nothing once the recovery has been removed", async () => {
    uninstall();
    report("cellular");
    report("wifi");
    await settle();

    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("tells listeners once per settled switch whether the phone arrived on a home network", async () => {
    const listener = vi.fn();
    const stop = subscribeNetworkTypeSettled(listener);
    report("cellular");
    report("wifi");
    report("wifi");
    await settle();
    report("cellular");
    await settle();
    stop();
    report("wifi");
    await settle();

    expect(listener.mock.calls.map(([settled]) => settled)).toEqual([
      { to: "wifi", atHomeNetwork: true },
      { to: "cellular", atHomeNetwork: false },
    ]);
  });

  it("logs a failing check and carries on with the next switch", async () => {
    mocks.discoverConnection.mockRejectedValueOnce(new Error("scan failed"));
    report("cellular");
    report("wifi");
    await settle();
    await vi.advanceTimersByTimeAsync(NETWORK_SWITCH_SCAN_MIN_GAP_MS);
    report("cellular");
    report("ethernet");
    await settle();

    expect(mocks.discoverConnection).toHaveBeenCalledTimes(2);
    expect(mocks.addLog).toHaveBeenCalledWith(
      "warn",
      "Checking the connection after a network type change failed",
      expect.objectContaining({ to: "wifi", error: "scan failed" }),
    );
  });
});

describe("isNetworkTypeSwitch", () => {
  const change = (from: Transport, to: Transport, wasOnline = true, isOnline = true) => ({
    from,
    to,
    wasOnline,
    isOnline,
  });

  it.each([
    ["wifi", "cellular"],
    ["cellular", "wifi"],
    ["wifi", "ethernet"],
    ["wifi", "vpn"],
  ] as const)("counts %s to %s", (from, to) => expect(isNetworkTypeSwitch(change(from, to))).toBe(true));

  it.each([
    ["unknown", "wifi"],
    ["wifi", "unknown"],
    ["none", "wifi"],
    ["wifi", "wifi"],
  ] as const)("does not count %s to %s", (from, to) => expect(isNetworkTypeSwitch(change(from, to))).toBe(false));

  it("does not count a change that starts or ends offline", () => {
    expect(isNetworkTypeSwitch(change("cellular", "wifi", false, true))).toBe(false);
    expect(isNetworkTypeSwitch(change("wifi", "cellular", true, false))).toBe(false);
  });
});
