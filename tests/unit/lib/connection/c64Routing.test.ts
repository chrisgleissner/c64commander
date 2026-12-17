/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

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

const routing = vi.hoisted(() => ({
  setC64Wanted: vi.fn(),
  getRouting: vi.fn(),
  addListener: vi.fn(),
  emit: null as null | ((value: { bound: boolean }) => void),
  remove: vi.fn(),
}));
vi.mock("@/lib/native/networkRouting", () => ({ NetworkRouting: routing }));

const addLog = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logging", () => ({
  addLog,
  buildErrorLogDetails: (error: Error) => ({ error: error.message }),
}));

import { installC64Routing, isC64Wanted } from "@/lib/connection/c64Routing";
import { isAppBoundToLocalNetwork, setAppBoundToLocalNetwork } from "@/lib/network/internetRequest";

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
    routing.setC64Wanted.mockReset().mockResolvedValue(undefined);
    routing.getRouting.mockReset().mockResolvedValue({ bound: false });
    routing.remove.mockReset();
    routing.addListener.mockReset().mockImplementation(async (_name, listener) => {
      routing.emit = listener;
      return { remove: routing.remove };
    });
    addLog.mockReset();
    setAppBoundToLocalNetwork(false);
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

    expect(routing.setC64Wanted).toHaveBeenCalledExactlyOnceWith({ wanted: true });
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
    expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: true });

    connection.state = "DEMO_ACTIVE";
    connection.pinned = true;
    tellAll(connection.listeners);
    expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: false });

    connection.pinned = false;
    tellAll(connection.listeners);
    expect(routing.setC64Wanted).toHaveBeenLastCalledWith({ wanted: true });
    expect(routing.setC64Wanted).toHaveBeenCalledTimes(4);
  });

  it("does nothing on a platform that is not Android", () => {
    platform.current = "ios";

    const uninstall = installC64Routing();
    uninstall();

    expect(routing.setC64Wanted).not.toHaveBeenCalled();
    expect(routing.addListener).not.toHaveBeenCalled();
    expect(routing.getRouting).not.toHaveBeenCalled();
  });

  it("follows the platform's report of the binding, at start and on every change", async () => {
    routing.getRouting.mockResolvedValue({ bound: true });
    installC64Routing();
    await flush();
    expect(isAppBoundToLocalNetwork()).toBe(true);

    routing.emit?.({ bound: false });
    expect(isAppBoundToLocalNetwork()).toBe(false);

    routing.emit?.({ bound: true });
    expect(isAppBoundToLocalNetwork()).toBe(true);
  });

  it("forgets the binding and stops listening when it is uninstalled", async () => {
    const uninstall = installC64Routing();
    await flush();
    routing.emit?.({ bound: true });

    uninstall();

    expect(isAppBoundToLocalNetwork()).toBe(false);
    expect(routing.remove).toHaveBeenCalledTimes(1);
    expect(mode.listeners.size).toBe(0);
    expect(connection.listeners.size).toBe(0);
  });

  it("removes a listener that arrives after it was uninstalled", async () => {
    const uninstall = installC64Routing();
    uninstall();
    await flush();

    expect(routing.remove).toHaveBeenCalledTimes(1);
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

  it("logs when the binding cannot be read or listened for, and assumes none", async () => {
    routing.getRouting.mockRejectedValue(new Error("no plugin"));
    routing.addListener.mockRejectedValue(new Error("no events"));

    installC64Routing();
    await flush();

    expect(addLog).toHaveBeenCalledWith(
      "warn",
      expect.stringContaining("Could not read the network routing"),
      expect.objectContaining({ error: "no plugin" }),
    );
    expect(addLog).toHaveBeenCalledWith(
      "warn",
      expect.stringContaining("Could not listen for network routing changes"),
      expect.objectContaining({ error: "no events" }),
    );
    expect(isAppBoundToLocalNetwork()).toBe(false);
  });
});
