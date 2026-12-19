/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ current: "android" }));
vi.mock("@/lib/native/platform", () => ({ getPlatform: () => platform.current }));

const mode = vi.hoisted(() => ({ sidPlayer: false, listeners: new Set<() => void>() }));
vi.mock("@/lib/appMode/appModeStore", () => ({
  isSidPlayerActive: () => mode.sidPlayer,
  subscribeAppMode: (listener: () => void) => {
    mode.listeners.add(listener);
    return () => mode.listeners.delete(listener);
  },
}));

const connection = vi.hoisted(() => ({ state: "OFFLINE_NO_DEMO", pinned: false, listeners: new Set<() => void>() }));
vi.mock("@/lib/connection/connectionManager", () => ({
  getConnectionSnapshot: () => ({ state: connection.state }),
  isDemoModePinnedByUser: () => connection.pinned,
  subscribeConnection: (listener: () => void) => {
    connection.listeners.add(listener);
    return () => connection.listeners.delete(listener);
  },
}));

const device = vi.hoisted(() => ({
  host: "192.168.1.146:80" as string | null,
  saved: "192.168.1.146:80" as string | null,
}));
vi.mock("@/lib/c64api", () => ({
  getC64APIConfigSnapshot: () => ({ deviceHost: device.host }),
  resolveDeviceHostFromStorage: () => device.saved,
}));
vi.mock("@/lib/connection/activeReachabilityHosts", () => ({
  normalizeReachabilityHost: (value: string | null) => value?.trim().replace(/:\d+$/, "").toLowerCase() || null,
}));

const saved = vi.hoisted(() => ({
  snapshot: { devices: [] as Array<{ id: string; lastKnownUniqueId: string | null }>, selectedDeviceId: "" },
  listeners: new Set<() => void>(),
}));
vi.mock("@/lib/savedDevices/store", () => ({
  getSavedDevicesSnapshot: () => saved.snapshot,
  subscribeSavedDevices: (listener: () => void) => {
    saved.listeners.add(listener);
    return () => saved.listeners.delete(listener);
  },
}));

const routing = vi.hoisted(() => ({ setC64Wanted: vi.fn() }));
vi.mock("@/lib/native/networkRouting", () => ({ NetworkRouting: routing }));

const addLog = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logging", () => ({
  addLog,
  buildErrorLogDetails: (error: Error) => ({ error: error.message }),
}));

import { installC64Routing as install, isC64Wanted, withProbeRouting } from "@/lib/connection/c64Routing";
import { clearRuntimeArchiveOverride, setRuntimeArchiveOverride } from "@/lib/archive/demoOverride";

const uninstallers: Array<() => void> = [];
const installC64Routing = () => {
  const uninstall = install();
  uninstallers.push(uninstall);
  return uninstall;
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const tellAll = (listeners: Set<() => void>) => listeners.forEach((listener) => listener());

describe("C64 routing", () => {
  beforeEach(() => {
    platform.current = "android";
    mode.sidPlayer = false;
    mode.listeners.clear();
    connection.state = "OFFLINE_NO_DEMO";
    connection.pinned = false;
    connection.listeners.clear();
    device.host = "192.168.1.146:80";
    device.saved = "192.168.1.146:80";
    routing.setC64Wanted.mockReset().mockResolvedValue(undefined);
    addLog.mockReset();
    saved.snapshot = { devices: [{ id: "a", lastKnownUniqueId: null }], selectedDeviceId: "a" };
    saved.listeners.clear();
    clearRuntimeArchiveOverride();
  });

  afterEach(() => uninstallers.splice(0).forEach((uninstall) => uninstall()));

  it("keeps the saved C64 routed while the simulated device from Demo Mode is still the runtime target", () => {
    connection.state = "DISCOVERING";
    device.host = "127.0.0.1:41234";
    setRuntimeArchiveOverride({ host: "127.0.0.1:41234", token: "token" });

    installC64Routing();

    expect(routing.setC64Wanted).toHaveBeenCalledExactlyOnceWith({ wanted: true, host: "192.168.1.146" });
  });

  it("tells the platform the HTTP port of the saved C64 when it is not the default one", () => {
    device.host = "192.168.1.146:8064";

    installC64Routing();

    expect(routing.setC64Wanted).toHaveBeenCalledExactlyOnceWith({
      wanted: true,
      host: "192.168.1.146",
      httpPort: 8064,
    });
  });

  it("routes the runtime host once Demo Mode no longer provides the target", () => {
    connection.state = "DISCOVERING";
    device.host = "192.168.9.9:80";

    installC64Routing();

    expect(routing.setC64Wanted).toHaveBeenCalledExactlyOnceWith({ wanted: true, host: "192.168.9.9" });
  });

  it("tells the platform the identity of the saved C64, so that two networks with the same address can be told apart", () => {
    saved.snapshot = { devices: [{ id: "a", lastKnownUniqueId: "ABC123" }], selectedDeviceId: "a" };

    installC64Routing();

    expect(routing.setC64Wanted).toHaveBeenCalledExactlyOnceWith({
      wanted: true,
      host: "192.168.1.146",
      identity: "ABC123",
    });
  });

  it("tells the platform again when the identity of the saved C64 becomes known", () => {
    installC64Routing();
    routing.setC64Wanted.mockClear();

    saved.snapshot = { devices: [{ id: "a", lastKnownUniqueId: "ABC123" }], selectedDeviceId: "a" };
    tellAll(saved.listeners);

    expect(routing.setC64Wanted).toHaveBeenCalledExactlyOnceWith({
      wanted: true,
      host: "192.168.1.146",
      identity: "ABC123",
    });
  });

  it("wants a C64 in the full app, also in Demo Mode that the app started on its own", () => {
    expect(isC64Wanted()).toBe(true);
    connection.state = "DEMO_ACTIVE";
    expect(isC64Wanted()).toBe(true);
  });

  it("does not want a C64 in SID Player mode or in Demo Mode that the user chose", () => {
    mode.sidPlayer = true;
    expect(isC64Wanted()).toBe(false);
    mode.sidPlayer = false;
    connection.state = "DEMO_ACTIVE";
    connection.pinned = true;
    expect(isC64Wanted()).toBe(false);
  });

  it("tells the platform that a C64 is wanted as soon as it is installed", () => {
    installC64Routing();

    expect(routing.setC64Wanted).toHaveBeenCalledExactlyOnceWith({ wanted: true, host: "192.168.1.146" });
  });

  it("tells the platform again when the app mode or the connection changes what is wanted, and not otherwise", () => {
    installC64Routing();
    routing.setC64Wanted.mockClear();

    tellAll(connection.listeners);
    tellAll(mode.listeners);
    expect(routing.setC64Wanted).not.toHaveBeenCalled();

    mode.sidPlayer = true;
    tellAll(mode.listeners);
    expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: false });

    mode.sidPlayer = false;
    tellAll(mode.listeners);
    expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: true, host: "192.168.1.146" });

    connection.state = "DEMO_ACTIVE";
    connection.pinned = true;
    tellAll(connection.listeners);
    expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: false });

    connection.pinned = false;
    tellAll(connection.listeners);
    expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: true, host: "192.168.1.146" });
    expect(routing.setC64Wanted).toHaveBeenCalledTimes(4);
  });

  it("tells the platform the address of the selected C64, and again when it changes", () => {
    installC64Routing();
    routing.setC64Wanted.mockClear();

    device.host = "c64u.lan:8080";
    window.dispatchEvent(new CustomEvent("c64u-connection-change", { detail: { mode: "persisted" } }));
    window.dispatchEvent(new CustomEvent("c64u-connection-change", { detail: { mode: "runtime" } }));

    expect(routing.setC64Wanted).toHaveBeenCalledExactlyOnceWith({
      wanted: true,
      host: "c64u.lan",
      httpPort: 8080,
    });
  });

  it("names no host while no C64 is wanted, and reports a wanted C64 without a host as it is", () => {
    mode.sidPlayer = true;
    installC64Routing();
    expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: false });

    mode.sidPlayer = false;
    device.host = null;
    tellAll(mode.listeners);
    expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: true });
  });

  it("stops listening for connection changes when it is uninstalled", () => {
    const uninstall = installC64Routing();
    routing.setC64Wanted.mockClear();
    uninstall();
    routing.setC64Wanted.mockClear();

    device.host = "other.lan";
    window.dispatchEvent(new CustomEvent("c64u-connection-change"));

    expect(routing.setC64Wanted).not.toHaveBeenCalled();
    expect(mode.listeners.size).toBe(0);
    expect(connection.listeners.size).toBe(0);
  });

  it("does nothing on a platform that is not Android", () => {
    platform.current = "ios";

    const uninstall = installC64Routing();
    uninstall();

    expect(routing.setC64Wanted).not.toHaveBeenCalled();
  });

  it("logs a refused report of what is wanted, and reports it again at the next change", async () => {
    routing.setC64Wanted.mockRejectedValueOnce(new Error("bridge down"));
    installC64Routing();
    await flush();

    expect(addLog).toHaveBeenCalledWith(
      "warn",
      expect.stringContaining("Could not tell the platform whether a C64 is wanted"),
      expect.objectContaining({ error: "bridge down" }),
    );

    tellAll(connection.listeners);
    expect(routing.setC64Wanted).toHaveBeenCalledTimes(2);
  });

  it("tells the platform to stop binding when it is uninstalled", () => {
    const uninstall = installC64Routing();
    routing.setC64Wanted.mockClear();

    uninstall();

    expect(routing.setC64Wanted).toHaveBeenCalledExactlyOnceWith({ wanted: false });
  });

  it("does not let an old installation's cleanup release the routing of a newer one", () => {
    const first = installC64Routing();
    installC64Routing();
    routing.setC64Wanted.mockClear();

    first();

    expect(routing.setC64Wanted).not.toHaveBeenCalled();
  });

  it("routes to the saved C64, not the simulated device, while Demo Mode is active", () => {
    connection.state = "DEMO_ACTIVE";
    device.host = "127.0.0.1:41234";
    device.saved = "192.168.1.146:80";

    installC64Routing();

    expect(routing.setC64Wanted).toHaveBeenCalledExactlyOnceWith({ wanted: true, host: "192.168.1.146" });
  });

  describe("withProbeRouting", () => {
    it("routes to the typed address while the probe runs and to the saved C64 afterwards", async () => {
      installC64Routing();
      routing.setC64Wanted.mockClear();
      const seen: unknown[] = [];

      const result = await withProbeRouting("192.168.7.9:8080", async () => {
        seen.push(routing.setC64Wanted.mock.calls.at(-1)?.[0]);
        return "probe result";
      });
      await flush();

      expect(result).toBe("probe result");
      expect(seen).toEqual([{ wanted: true, host: "192.168.7.9", settleWithinMs: 4_000, httpPort: 8080 }]);
      expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: true, host: "192.168.1.146" });
    });

    it("sends the identity of the saved C64 when the probe asks that C64, and none for another address", async () => {
      saved.snapshot = { devices: [{ id: "a", lastKnownUniqueId: "ABC123" }], selectedDeviceId: "a" };

      await withProbeRouting("192.168.1.146:80", async () => undefined);
      expect(routing.setC64Wanted).toHaveBeenCalledWith(expect.objectContaining({ identity: "ABC123" }));
      routing.setC64Wanted.mockClear();

      await withProbeRouting("192.168.7.9", async () => undefined);
      expect(routing.setC64Wanted).not.toHaveBeenCalledWith(expect.objectContaining({ identity: "ABC123" }));
    });

    it("keeps the route of a newer probe when an older one ends", async () => {
      installC64Routing();
      let endOlder = () => {};
      let endNewer = () => {};
      const older = withProbeRouting("192.168.7.9", () => new Promise<void>((resolve) => (endOlder = resolve)));
      await vi.waitFor(() =>
        expect(routing.setC64Wanted).toHaveBeenLastCalledWith(expect.objectContaining({ host: "192.168.7.9" })),
      );
      await flush();
      const newer = withProbeRouting("192.168.7.10", () => new Promise<void>((resolve) => (endNewer = resolve)));
      await flush();

      endOlder();
      await older;
      expect(routing.setC64Wanted).toHaveBeenLastCalledWith(expect.objectContaining({ host: "192.168.7.10" }));

      endNewer();
      await newer;
      expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: true, host: "192.168.1.146" });
    });

    it("waits until the platform has accepted the typed address before it runs the probe", async () => {
      let accepted = false;
      routing.setC64Wanted.mockImplementationOnce(async () => {
        await flush();
        accepted = true;
      });
      let acceptedWhenRun = false;

      await withProbeRouting("192.168.7.9", async () => {
        acceptedWhenRun = accepted;
      });

      expect(acceptedWhenRun).toBe(true);
    });

    it("tells the platform the HTTP port of a typed address that has one", async () => {
      await withProbeRouting("192.168.7.9:8064", async () => "probe result");

      expect(routing.setC64Wanted).toHaveBeenCalledWith(
        expect.objectContaining({ wanted: true, host: "192.168.7.9", httpPort: 8064 }),
      );
    });

    it("waits for the lookup of a typed name on the local networks before it runs the probe", async () => {
      let answer: (value: unknown) => void = () => undefined;
      routing.setC64Wanted.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      const task = vi.fn(async () => "probe result");

      const running = withProbeRouting("c64u", task);
      await flush();
      expect(task).not.toHaveBeenCalled();

      answer({ state: "found", address: "192.168.1.146" });

      await expect(running).resolves.toBe("probe result");
      expect(task).toHaveBeenCalledTimes(1);
      expect(addLog).not.toHaveBeenCalledWith("warn", expect.stringContaining("No local network"), expect.anything());
    });

    it("probes after the wait when the platform never answers, and says so", async () => {
      vi.useFakeTimers();
      try {
        routing.setC64Wanted.mockImplementationOnce(() => new Promise(() => undefined));
        const task = vi.fn(async () => "probe result");

        const running = withProbeRouting("c64u", task);
        await vi.advanceTimersByTimeAsync(4_400);
        expect(task).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(200);

        await expect(running).resolves.toBe("probe result");
        expect(addLog).toHaveBeenCalledWith(
          "warn",
          expect.stringContaining("No local network resolved"),
          expect.objectContaining({ host: "c64u", state: "pending" }),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("removes its abort listener when the wait ends by timeout while the platform never answers", async () => {
      vi.useFakeTimers();
      try {
        routing.setC64Wanted.mockImplementationOnce(() => new Promise(() => undefined));
        const controller = new AbortController();
        const removed = vi.spyOn(controller.signal, "removeEventListener");

        const running = withProbeRouting("c64u", async () => "probe result", controller.signal);
        await vi.advanceTimersByTimeAsync(4_600);

        await expect(running).resolves.toBe("probe result");
        expect(removed).toHaveBeenCalledWith("abort", expect.any(Function));
      } finally {
        vi.useRealTimers();
      }
    });

    it("probes as before and says so when no local network resolves the name", async () => {
      routing.setC64Wanted.mockResolvedValueOnce({ state: "failed", address: null });
      const task = vi.fn(async () => "probe result");

      await expect(withProbeRouting("c64u", task)).resolves.toBe("probe result");

      expect(addLog).toHaveBeenCalledWith(
        "warn",
        expect.stringContaining("No local network resolved"),
        expect.objectContaining({ host: "c64u", state: "failed" }),
      );
    });

    it("ends the wait when the signal aborts and does not run the probe", async () => {
      routing.setC64Wanted.mockImplementationOnce(() => new Promise(() => undefined));
      const task = vi.fn(async () => "probe result");
      const controller = new AbortController();

      const running = withProbeRouting("c64u", task, controller.signal);
      await flush();
      controller.abort();

      await expect(running).resolves.toBeNull();
      expect(task).not.toHaveBeenCalled();
    });

    it("does not start a wait for a signal that has already aborted", async () => {
      const task = vi.fn(async () => "probe result");
      const controller = new AbortController();
      controller.abort();

      await expect(withProbeRouting("c64u", task, controller.signal)).resolves.toBeNull();

      expect(task).not.toHaveBeenCalled();
    });

    it("routes to the saved C64 again after the wait was aborted", async () => {
      installC64Routing();
      routing.setC64Wanted.mockClear();
      routing.setC64Wanted.mockImplementationOnce(() => new Promise(() => undefined));
      const controller = new AbortController();

      const running = withProbeRouting("c64u", async () => "x", controller.signal);
      await flush();
      controller.abort();
      await running;
      await flush();

      expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: true, host: "192.168.1.146" });
    });

    it("probes without a log entry when the platform needs no lookup", async () => {
      routing.setC64Wanted.mockResolvedValueOnce({ state: "not-needed", address: null });

      await withProbeRouting("c64u", async () => "x");

      expect(addLog).not.toHaveBeenCalledWith("warn", expect.stringContaining("No local network"), expect.anything());
    });

    it("logs a refused routing call and still probes", async () => {
      routing.setC64Wanted.mockRejectedValueOnce(new Error("bridge down"));

      await expect(withProbeRouting("c64u", async () => "x")).resolves.toBe("x");

      expect(addLog).toHaveBeenCalledWith(
        "warn",
        expect.stringContaining("Could not route the check"),
        expect.objectContaining({ error: "bridge down" }),
      );
    });

    it("routes to the saved C64 again when the probe fails, and passes the failure on", async () => {
      installC64Routing();
      routing.setC64Wanted.mockClear();

      await expect(
        withProbeRouting("192.168.7.9", async () => {
          throw new Error("probe failed");
        }),
      ).rejects.toThrow("probe failed");
      await flush();

      expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: true, host: "192.168.1.146" });
    });

    it("does not route the app again when the routing was released while the probe was running", async () => {
      const uninstall = installC64Routing();
      routing.setC64Wanted.mockClear();
      let finish: () => void = () => undefined;

      const running = withProbeRouting("192.168.7.9", () => new Promise<void>((resolve) => (finish = resolve)));
      await flush();
      uninstall();
      finish();
      await running;
      await flush();

      expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: false });
      expect(routing.setC64Wanted.mock.calls.filter(([request]) => request.wanted)).toEqual([
        [{ wanted: true, host: "192.168.7.9", settleWithinMs: 4_000 }],
      ]);
    });

    it("releases the temporary routing of a probe when no routing is installed", async () => {
      await withProbeRouting("192.168.7.9", async () => "done");
      await flush();

      expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: false });
    });

    it("probes in Demo Mode through the typed address", async () => {
      connection.state = "DEMO_ACTIVE";
      device.host = "127.0.0.1:41234";
      installC64Routing();
      routing.setC64Wanted.mockClear();

      await withProbeRouting("192.168.7.9", async () => {
        expect(routing.setC64Wanted).toHaveBeenLastCalledWith({
          wanted: true,
          host: "192.168.7.9",
          settleWithinMs: 4_000,
        });
      });
    });

    it("runs the probe without telling the platform anything off Android", async () => {
      platform.current = "ios";

      await withProbeRouting("192.168.7.9", async () => undefined);

      expect(routing.setC64Wanted).not.toHaveBeenCalled();
    });

    it("runs the probe unrouted when the typed text has no usable address", async () => {
      const task = vi.fn(async () => "ran");

      await expect(withProbeRouting("   ", task)).resolves.toBe("ran");

      expect(routing.setC64Wanted).not.toHaveBeenCalled();
    });
  });
});
