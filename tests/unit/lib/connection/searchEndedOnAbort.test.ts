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
}));

vi.mock("@/lib/connection/connectionManager", () => ({
  getConnectionSnapshot: () => ({ state: mocks.state }),
  transitionToOfflineNoDemo: (trigger: string) => mocks.goOffline(trigger),
}));

import { searchUntilAborted } from "@/lib/connection/searchEndedOnAbort";

describe("searchUntilAborted", () => {
  beforeEach(() => {
    mocks.state = "DISCOVERING";
    mocks.goOffline.mockClear();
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

  it("does nothing when the signal aborts after the search finished", async () => {
    const controller = new AbortController();

    await searchUntilAborted(controller.signal, async () => undefined);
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
