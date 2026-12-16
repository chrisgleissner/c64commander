/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import {
  SETUP_WATCH_DISCOVERY_INTERVAL_MS,
  SETUP_WATCH_MAX_MS,
  SETUP_WATCH_PROBE_INTERVAL_MS,
  startSetupWatch,
  type SetupWatchDeps,
} from "@/lib/connection/setupWatch";

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

const failedProbe = { ok: false, deviceInfo: null, error: "Host unreachable", restOutcome: "refused" as const };
const okProbe = { ok: true, deviceInfo: { product: "C64 Ultimate" } as never, error: null, restOutcome: "ok" as const };

const makeDeps = (overrides: Partial<SetupWatchDeps> = {}): SetupWatchDeps => ({
  probe: vi.fn(async () => failedProbe),
  discover: vi.fn(async () => 0),
  isBusy: () => false,
  isForeground: () => true,
  canDiscover: true,
  ...overrides,
});

const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe("startSetupWatch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reports a C64 that comes back asking for its password as found, so the normal connect can sign in", async () => {
    const authProbe = { ok: false, deviceInfo: null, error: "Password required", restOutcome: "auth" as const };
    const onFound = vi.fn();
    const deps = makeDeps({ probe: vi.fn(async () => authProbe) });
    startSetupWatch({ host: "c64u", onFound, deps });

    await advance(SETUP_WATCH_PROBE_INTERVAL_MS);

    expect(onFound).toHaveBeenCalledWith({ host: "c64u", authRequired: true });
  });

  it("probes the host exactly every 5 s", async () => {
    const deps = makeDeps();
    const watch = startSetupWatch({ host: "c64u", onFound: vi.fn(), deps });

    await advance(SETUP_WATCH_PROBE_INTERVAL_MS - 1);
    expect(deps.probe).toHaveBeenCalledTimes(0);
    await advance(1);
    expect(deps.probe).toHaveBeenCalledTimes(1);
    await advance(SETUP_WATCH_PROBE_INTERVAL_MS);
    expect(deps.probe).toHaveBeenCalledTimes(2);
    expect(SETUP_WATCH_PROBE_INTERVAL_MS).toBe(5000);
    watch.stop();
  });

  it("reruns discovery every 30 s when no host is known", async () => {
    const deps = makeDeps();
    const watch = startSetupWatch({ host: null, onFound: vi.fn(), deps });

    await advance(SETUP_WATCH_DISCOVERY_INTERVAL_MS - 1);
    expect(deps.discover).toHaveBeenCalledTimes(0);
    await advance(1);
    expect(deps.discover).toHaveBeenCalledTimes(1);
    await advance(SETUP_WATCH_DISCOVERY_INTERVAL_MS);
    expect(deps.discover).toHaveBeenCalledTimes(2);
    expect(deps.probe).not.toHaveBeenCalled();
    expect(SETUP_WATCH_DISCOVERY_INTERVAL_MS).toBe(30_000);
    watch.stop();
  });

  it("does nothing without a host where discovery is not available", async () => {
    const deps = makeDeps({ canDiscover: false });
    const watch = startSetupWatch({ host: null, onFound: vi.fn(), deps });
    await advance(SETUP_WATCH_MAX_MS);
    expect(deps.discover).not.toHaveBeenCalled();
    expect(deps.probe).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    watch.stop();
  });

  it("never starts a probe while the previous one is still running", async () => {
    const slow = deferred<typeof failedProbe>();
    const probe = vi.fn(() => slow.promise);
    const watch = startSetupWatch({ host: "c64u", onFound: vi.fn(), deps: makeDeps({ probe }) });

    await advance(SETUP_WATCH_PROBE_INTERVAL_MS);
    expect(probe).toHaveBeenCalledTimes(1);
    await advance(SETUP_WATCH_PROBE_INTERVAL_MS * 4);
    expect(probe).toHaveBeenCalledTimes(1);

    slow.resolve(failedProbe);
    await advance(SETUP_WATCH_PROBE_INTERVAL_MS);
    expect(probe).toHaveBeenCalledTimes(2);
    watch.stop();
  });

  it("skips a tick while the connection manager is busy or the app is in the background", async () => {
    let busy = true;
    let foreground = true;
    const deps = makeDeps({ isBusy: () => busy, isForeground: () => foreground });
    const watch = startSetupWatch({ host: "c64u", onFound: vi.fn(), deps });

    await advance(SETUP_WATCH_PROBE_INTERVAL_MS);
    expect(deps.probe).not.toHaveBeenCalled();
    busy = false;
    foreground = false;
    await advance(SETUP_WATCH_PROBE_INTERVAL_MS);
    expect(deps.probe).not.toHaveBeenCalled();
    foreground = true;
    await advance(SETUP_WATCH_PROBE_INTERVAL_MS);
    expect(deps.probe).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it("stops on the first success and reports it once", async () => {
    const probe = vi.fn().mockResolvedValueOnce(failedProbe).mockResolvedValue(okProbe);
    const onFound = vi.fn();
    startSetupWatch({ host: "c64u", onFound, deps: makeDeps({ probe }) });

    await advance(SETUP_WATCH_PROBE_INTERVAL_MS * 2);
    expect(onFound).toHaveBeenCalledTimes(1);
    expect(onFound).toHaveBeenCalledWith({ host: "c64u", authRequired: false });
    await advance(SETUP_WATCH_PROBE_INTERVAL_MS * 4);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops when discovery finds a C64", async () => {
    const discover = vi.fn().mockResolvedValue(1);
    const onFound = vi.fn();
    startSetupWatch({ host: null, onFound, deps: makeDeps({ discover }) });

    await advance(SETUP_WATCH_DISCOVERY_INTERVAL_MS);
    expect(onFound).toHaveBeenCalledWith({ host: null, authRequired: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up after 10 minutes", async () => {
    const deps = makeDeps();
    startSetupWatch({ host: "c64u", onFound: vi.fn(), deps });

    await advance(SETUP_WATCH_MAX_MS);
    const callsAtLimit = vi.mocked(deps.probe).mock.calls.length;
    await advance(SETUP_WATCH_PROBE_INTERVAL_MS * 3);
    expect(vi.mocked(deps.probe).mock.calls.length).toBe(callsAtLimit);
    expect(vi.getTimerCount()).toBe(0);
    expect(SETUP_WATCH_MAX_MS).toBe(600_000);
  });

  it("keeps watching after a probe throws", async () => {
    const probe = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue(okProbe);
    const onFound = vi.fn();
    startSetupWatch({ host: "c64u", onFound, deps: makeDeps({ probe }) });

    await advance(SETUP_WATCH_PROBE_INTERVAL_MS * 2);
    expect(onFound).toHaveBeenCalledTimes(1);
  });
});

describe("startSetupWatch for a C64 that may have moved", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keeps probing the saved address and searches for the same C64 elsewhere every discovery interval", async () => {
    const relocate = vi.fn(async () => false);
    const deps = makeDeps({ relocate });
    const onFound = vi.fn();
    const watch = startSetupWatch({ host: "c64u", onFound, deps });

    await vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS - 1);
    expect(relocate).not.toHaveBeenCalled();
    expect(deps.probe).toHaveBeenCalledTimes(SETUP_WATCH_DISCOVERY_INTERVAL_MS / SETUP_WATCH_PROBE_INTERVAL_MS - 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(relocate).toHaveBeenCalledTimes(1);
    expect(onFound).not.toHaveBeenCalled();
    watch.stop();
  });

  it("reports the C64 found once the search moved the saved entry to its new address", async () => {
    const deps = makeDeps({ relocate: vi.fn(async () => true) });
    const onFound = vi.fn();
    startSetupWatch({ host: "c64u", onFound, deps });

    await vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS);
    expect(onFound).toHaveBeenCalledWith({ host: "c64u", authRequired: false });
  });

  it("does not search where the platform cannot", async () => {
    const relocate = vi.fn(async () => true);
    const watch = startSetupWatch({ host: "c64u", onFound: vi.fn(), deps: makeDeps({ relocate, canDiscover: false }) });
    await vi.advanceTimersByTimeAsync(SETUP_WATCH_DISCOVERY_INTERVAL_MS * 2);
    expect(relocate).not.toHaveBeenCalled();
    watch.stop();
  });
  it("keeps watching when a manual discovery starts during a probe", async () => {
    const pending = deferred<typeof okProbe>();
    const onFound = vi.fn();
    const probe = vi.fn(() => pending.promise);
    const isBusy = vi.fn(() => false);
    const watch = startSetupWatch({ host: "c64u", onFound, deps: makeDeps({ probe, isBusy }) });
    await advance(SETUP_WATCH_PROBE_INTERVAL_MS);

    isBusy.mockReturnValue(true);
    pending.resolve(okProbe);
    await advance(0);
    expect(onFound).not.toHaveBeenCalled();

    isBusy.mockReturnValue(false);
    await advance(SETUP_WATCH_PROBE_INTERVAL_MS);
    expect(onFound).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it("ignores a successful check that finishes after the watch stops", async () => {
    const pending = deferred<typeof okProbe>();
    const onFound = vi.fn();
    const watch = startSetupWatch({ host: "c64u", onFound, deps: makeDeps({ probe: vi.fn(() => pending.promise) }) });

    await advance(SETUP_WATCH_PROBE_INTERVAL_MS);
    watch.stop();
    pending.resolve(okProbe);
    await advance(0);

    expect(onFound).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not report a failed check that finishes after the watch was stopped", async () => {
    const pending = deferred<typeof failedProbe>();
    const onFound = vi.fn();
    const deps = makeDeps({ probe: vi.fn(() => pending.promise) });
    const watch = startSetupWatch({ host: "c64u", onFound, deps });

    await advance(SETUP_WATCH_PROBE_INTERVAL_MS);
    watch.stop();
    pending.resolve(failedProbe);
    await advance(SETUP_WATCH_PROBE_INTERVAL_MS * 3);

    expect(onFound).not.toHaveBeenCalled();
    expect(deps.probe).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("says when it gives up at the time limit", async () => {
    const onExpired = vi.fn();
    startSetupWatch({ host: "c64u", onFound: vi.fn(), onExpired, deps: makeDeps() });

    await advance(SETUP_WATCH_MAX_MS - 1);
    expect(onExpired).not.toHaveBeenCalled();
    await advance(1);
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  it("reports itself inactive when it has nothing it can do", () => {
    expect(startSetupWatch({ host: null, onFound: vi.fn(), deps: makeDeps({ canDiscover: false }) }).active).toBe(
      false,
    );
    const watch = startSetupWatch({ host: "c64u", onFound: vi.fn(), deps: makeDeps() });
    expect(watch.active).toBe(true);
    watch.stop();
  });
});
