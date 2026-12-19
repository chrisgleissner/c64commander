/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const discardDeviceDiscovery = vi.hoisted(() => vi.fn());
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({ discardDeviceDiscovery }));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import { awaitSearchOwnedByRun, beginNewDiscoveryRun, supersedeDiscoveryRuns } from "@/lib/connection/discoveryRun";

const pending = () => {
  let finish: (value: string) => void = () => undefined;
  const promise = new Promise<string>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
};

describe("search ownership of a connection run", () => {
  beforeEach(() => discardDeviceDiscovery.mockClear());

  it("discards a search the run started when something else takes over the connection", async () => {
    const search = pending();
    const awaited = awaitSearchOwnedByRun(search.promise, { joined: false });
    beginNewDiscoveryRun();
    expect(discardDeviceDiscovery).toHaveBeenCalledTimes(1);
    search.finish("done");
    await awaited;
  });

  it("leaves a search the run only joined to whoever started it", async () => {
    const search = pending();
    const awaited = awaitSearchOwnedByRun(search.promise, { joined: true });
    beginNewDiscoveryRun();
    supersedeDiscoveryRuns();
    expect(discardDeviceDiscovery).not.toHaveBeenCalled();
    search.finish("done");
    await awaited;
  });

  it("keeps the search while a pick from it has not connected, and discards it when the connection is claimed after that", async () => {
    const search = pending();
    const awaited = awaitSearchOwnedByRun(search.promise, { joined: false });
    beginNewDiscoveryRun({ keepSearch: true });
    expect(discardDeviceDiscovery).not.toHaveBeenCalled();
    beginNewDiscoveryRun();
    expect(discardDeviceDiscovery).toHaveBeenCalledTimes(1);
    search.finish("done");
    await awaited;
  });
});
