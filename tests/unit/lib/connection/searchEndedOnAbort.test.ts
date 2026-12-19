/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  state: "DISCOVERING",
  goOffline: vi.fn(async (_trigger: string) => undefined),
  listeners: new Set<() => void>(),
  run: 1,
}));

vi.mock("@/lib/connection/connectionManager", () => ({
  getConnectionSnapshot: () => ({ state: mocks.state }),
  transitionToOfflineNoDemo: (trigger: string) => mocks.goOffline(trigger),
  subscribeConnection: (listener: () => void) => {
    mocks.listeners.add(listener);
    return () => mocks.listeners.delete(listener);
  },
}));
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  getDeviceDiscoveryState: vi.fn(),
  subscribeDeviceDiscovery: vi.fn(),
}));
vi.mock("@/lib/connection/discoveryRun", () => ({
  joinCurrentDiscoveryRun: () => {
    const mine = mocks.run;
    return { id: mine, isCurrent: () => mine === mocks.run };
  },
}));

import { searchUntilAborted } from "@/lib/connection/searchEndedOnAbort";

const settle = (state: string) => {
  mocks.state = state;
  [...mocks.listeners].forEach((listener) => listener());
};

describe("searchUntilAborted", () => {
  beforeEach(() => {
    mocks.state = "DISCOVERING";
    mocks.goOffline.mockClear();
    mocks.listeners.clear();
    mocks.run = 1;
  });

  it("runs the search as it is when nobody can cancel it", async () => {
    const search = vi.fn(async () => undefined);

    await searchUntilAborted(undefined, search);

    expect(search).toHaveBeenCalledTimes(1);
    expect(mocks.goOffline).not.toHaveBeenCalled();
  });

  it("ends the connection when the signal aborts while the search is still running", async () => {
    const controller = new AbortController();
    searchUntilAborted(controller.signal, () => new Promise<void>(() => undefined));

    controller.abort();

    await vi.waitFor(() => expect(mocks.goOffline).toHaveBeenCalledWith("manual"));
  });

  it("leaves a connection alone that is no longer searching when the signal aborts", async () => {
    mocks.state = "REAL_CONNECTED";
    const controller = new AbortController();
    searchUntilAborted(controller.signal, () => new Promise<void>(() => undefined));

    controller.abort();
    await Promise.resolve();
    await Promise.resolve();

    expect(mocks.goOffline).not.toHaveBeenCalled();
  });

  it("ends a search that is still armed after its call returned", async () => {
    const controller = new AbortController();
    const search = searchUntilAborted(controller.signal, async () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));

    controller.abort();
    await search;

    await vi.waitFor(() => expect(mocks.goOffline).toHaveBeenCalledWith("manual"));
  });

  it("leaves a newer search alone when the signal aborts", async () => {
    const controller = new AbortController();
    const search = searchUntilAborted(controller.signal, async () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    mocks.run = 2;

    controller.abort();
    await search;
    await Promise.resolve();

    expect(mocks.goOffline).not.toHaveBeenCalled();
  });

  it("does nothing when the signal aborts after the search finished", async () => {
    const controller = new AbortController();

    const search = searchUntilAborted(controller.signal, async () => undefined);
    settle("REAL_CONNECTED");
    await search;
    mocks.state = "DISCOVERING";
    controller.abort();
    await Promise.resolve();

    expect(mocks.goOffline).not.toHaveBeenCalled();
  });

  it("does not start the search for a signal that was aborted already", async () => {
    const controller = new AbortController();
    controller.abort();
    const search = vi.fn(async () => undefined);

    await searchUntilAborted(controller.signal, search);

    expect(search).not.toHaveBeenCalled();
  });
});
