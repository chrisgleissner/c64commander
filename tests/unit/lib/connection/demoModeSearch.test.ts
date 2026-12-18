/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDemoModeSearch } from "@/lib/connection/demoModeSearch";
import {
  NETWORK_SWITCH_SCAN_MIN_GAP_MS,
  resetNetworkSwitchScanLimitForTests,
} from "@/lib/connection/networkSwitchScanLimit";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const candidate = (id: string): DeviceDiscoveryCandidate => ({
  id,
  address: `192.168.1.${id.length}`,
  host: null,
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  firmwareVersion: null,
  fpgaVersion: null,
  coreVersion: null,
  hostname: id,
  uniqueId: null,
  requiresPassword: false,
  alreadySavedDeviceId: null,
  confidence: "verified",
  lastSeenAt: "2026-01-01T00:00:00.000Z",
});

const MINUTE = 60_000;

describe("createDemoModeSearch", () => {
  let results: DeviceDiscoveryCandidate[][];
  let deliberate: boolean;
  let allowed: boolean;
  let shownIds: string[];
  const search = vi.fn();
  const announce = vi.fn();

  const create = () =>
    createDemoModeSearch({
      chosenDeliberately: () => deliberate,
      mayRun: () => allowed,
      isShownElsewhere: (found) => shownIds.includes(found.id),
      search: () => search(),
      announce,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    resetNetworkSwitchScanLimitForTests();
    sessionStorage.clear();
    results = [];
    deliberate = false;
    allowed = true;
    shownIds = [];
    search.mockReset();
    search.mockImplementation(async () => results.shift() ?? []);
    announce.mockReset();
  });

  afterEach(() => vi.useRealTimers());

  it("searches at once when asked to, then restarts the gaps from the shortest", async () => {
    const demo = create();
    demo.enter();
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(search).toHaveBeenCalledTimes(2);

    demo.searchNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(search).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(search).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(search).toHaveBeenCalledTimes(4);
  });

  it("does not search on a network switch when Demo Mode was chosen on purpose, and keeps its own gaps", async () => {
    deliberate = true;
    const demo = create();
    demo.enter();

    demo.searchNow();
    await vi.advanceTimersByTimeAsync(0);

    expect(search).not.toHaveBeenCalled();
  });

  it("searches for a second network switch at the end of the 30 s gap instead of dropping it", async () => {
    const demo = create();
    demo.enter();

    demo.searchNow();
    await vi.advanceTimersByTimeAsync(0);
    demo.searchNow();
    await vi.advanceTimersByTimeAsync(NETWORK_SWITCH_SCAN_MIN_GAP_MS - 1);
    expect(search).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("counts the 30 s gap from the end of a search that takes 20 s, not from its start", async () => {
    search.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve([]), 20_000)));
    const demo = create();
    demo.enter();

    demo.searchNow();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(search).toHaveBeenCalledTimes(1);
    demo.searchNow();
    await vi.advanceTimersByTimeAsync(NETWORK_SWITCH_SCAN_MIN_GAP_MS - 1_000);
    expect(search).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("does not use up the gap when searching was not allowed at the switch", async () => {
    const demo = create();
    demo.enter();
    allowed = false;
    demo.searchNow();
    await vi.advanceTimersByTimeAsync(0);

    allowed = true;
    demo.searchNow();
    await vi.advanceTimersByTimeAsync(0);

    expect(search).toHaveBeenCalledTimes(1);
  });

  it("makes no deferred search after Demo Mode ended", async () => {
    const demo = create();
    demo.enter();
    demo.searchNow();
    await vi.advanceTimersByTimeAsync(0);
    demo.searchNow();
    demo.leave();
    await vi.advanceTimersByTimeAsync(NETWORK_SWITCH_SCAN_MIN_GAP_MS);

    expect(search).toHaveBeenCalledTimes(1);
  });

  it("does not start a second search while one is running", async () => {
    let finish: (found: DeviceDiscoveryCandidate[]) => void = () => undefined;
    search.mockImplementationOnce(() => new Promise<DeviceDiscoveryCandidate[]>((resolve) => (finish = resolve)));
    const demo = create();
    demo.enter();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(search).toHaveBeenCalledTimes(1);

    demo.searchNow();
    demo.searchNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(search).toHaveBeenCalledTimes(1);

    finish([]);
    await vi.advanceTimersByTimeAsync(0);
  });

  it("makes no search before 30 s and one at 30 s", async () => {
    create().enter();

    await vi.advanceTimersByTimeAsync(29_999);
    expect(search).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("announces nothing when searching stopped being allowed while the search ran, and tries again within 30 s", async () => {
    results = [[candidate("c64-a")], [candidate("c64-a")]];
    search.mockImplementationOnce(async () => {
      allowed = false;
      return results.shift() ?? [];
    });
    create().enter();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(search).toHaveBeenCalledTimes(1);
    expect(announce).not.toHaveBeenCalled();

    allowed = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(search).toHaveBeenCalledTimes(2);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it("does not count a search whose result was dropped as a run, so the next gap after it is still the first one", async () => {
    results = [[candidate("c64-a")], [candidate("c64-a")], [candidate("c64-a"), candidate("c64-b")]];
    search.mockImplementationOnce(async () => {
      allowed = false;
      return results.shift() ?? [];
    });
    create().enter();
    await vi.advanceTimersByTimeAsync(30_000);
    allowed = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(search).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(search).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(search).toHaveBeenCalledTimes(3);
  });

  it("retries within 30 s when a search came due while searching was not allowed, after a long gap", async () => {
    create().enter();
    await vi.advanceTimersByTimeAsync(30_000);
    allowed = false;
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(search).toHaveBeenCalledTimes(1);

    allowed = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("announces nothing for a C64 that a picker or the wizard shows, and announces it once it is no longer shown", async () => {
    results = [[candidate("c64-a")], [candidate("c64-a")]];
    shownIds = ["c64-a"];
    create().enter();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(announce).not.toHaveBeenCalled();

    shownIds = [];
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it("announces the C64s that nothing shows when another one is shown", async () => {
    results = [[candidate("c64-a"), candidate("c64-b")]];
    shownIds = ["c64-a"];
    create().enter();

    await vi.advanceTimersByTimeAsync(30_000);

    expect(announce.mock.calls[0][0].map((found: DeviceDiscoveryCandidate) => found.id)).toEqual(["c64-b"]);
  });

  it("searches again after 5 minutes when Demo Mode was only accepted, then after 10", async () => {
    create().enter();
    await vi.advanceTimersByTimeAsync(30_000);

    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(search).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(search).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(search).toHaveBeenCalledTimes(3);
  });

  it("waits 30 minutes between searches when the user chose Demo Mode", async () => {
    deliberate = true;
    create().enter();
    await vi.advanceTimersByTimeAsync(30_000);

    await vi.advanceTimersByTimeAsync(30 * MINUTE - 1);
    expect(search).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("announces a found C64 once and never again in the same session", async () => {
    results = [[candidate("a")], [candidate("a")], [candidate("a"), candidate("b")]];
    create().enter();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce.mock.calls[0][0].map((found: DeviceDiscoveryCandidate) => found.id)).toEqual(["a"]);

    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(announce).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(announce).toHaveBeenCalledTimes(2);
    expect(announce.mock.calls[1][0].map((found: DeviceDiscoveryCandidate) => found.id)).toEqual(["b"]);
  });

  it("does not announce a C64 again after the search is entered anew", async () => {
    results = [[candidate("a")], [candidate("a")]];
    const first = create();
    first.enter();
    await vi.advanceTimersByTimeAsync(30_000);
    first.leave();

    const second = create();
    second.enter();
    await vi.advanceTimersByTimeAsync(30_000);

    expect(search).toHaveBeenCalledTimes(2);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it("announces nothing when nothing is found", async () => {
    create().enter();
    await vi.advanceTimersByTimeAsync(30_000);

    expect(announce).not.toHaveBeenCalled();
  });

  it("skips a search while it may not run and makes it at the next opportunity", async () => {
    allowed = false;
    create().enter();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(search).not.toHaveBeenCalled();

    allowed = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("stops searching when Demo Mode ends and starts over with 30 s when it begins again", async () => {
    const demoSearch = create();
    demoSearch.enter();
    await vi.advanceTimersByTimeAsync(30_000);
    demoSearch.leave();

    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(search).toHaveBeenCalledTimes(1);

    demoSearch.enter();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("drops the result of a search that finished after Demo Mode ended", async () => {
    let finish: (found: DeviceDiscoveryCandidate[]) => void = () => undefined;
    search.mockImplementationOnce(() => new Promise<DeviceDiscoveryCandidate[]>((resolve) => (finish = resolve)));
    const demoSearch = create();
    demoSearch.enter();
    await vi.advanceTimersByTimeAsync(30_000);

    demoSearch.leave();
    finish([candidate("a")]);
    await vi.advanceTimersByTimeAsync(0);

    expect(announce).not.toHaveBeenCalled();
  });

  it("keeps searching after a search fails", async () => {
    search.mockRejectedValueOnce(new Error("scan failed"));
    create().enter();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(announce).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("does not run two enters as two schedules", async () => {
    const demoSearch = create();
    demoSearch.enter();
    demoSearch.enter();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(search).toHaveBeenCalledTimes(1);
  });
});
