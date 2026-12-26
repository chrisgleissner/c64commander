/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** The user agrees to take the Wi-Fi stream from another device after Ethernet brought nothing. */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/c64api", async () => (await import("./simulatedC64")).simulatedApi);
vi.mock("@/lib/logging", () => ({ addLog: vi.fn(), addErrorLog: vi.fn() }));
vi.mock("@/lib/connection/connectionManager", () => ({ getConnectionSnapshot: () => ({ state: "REAL_CONNECTED" }) }));
vi.mock("@/lib/streams/wifiStreamDestination", async () => {
  const { APP } = await import("./simulatedC64");
  return { wifiStreamDestination: async (destination: string) => `${APP}:${Number(destination.split(":")[1]) + 10}` };
});

import { createLiveView, loadOnDemandModules } from "./liveViewDriver";
import { APP, OTHER_CLIENT, network, type SimulatedC64 } from "./simulatedC64";

let c64: SimulatedC64;
beforeAll(loadOnDemandModules);
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  [c64] = network.reset("192.0.2.64");
  c64.ethernet = "silent";
});
afterEach(() => vi.useRealTimers());

describe.each(["audio", "video"] as const)("take over (%s)", (stream) => {
  const askedAfterSilence = async () => {
    c64.give(stream, "wifi", `${OTHER_CLIENT}:11000`);
    const view = createLiveView();
    void (stream === "audio" ? view.session.startAudio() : view.session.startVideo());
    await view.run(12_000);
    expect(view.session.getSnapshot().links[stream].heldBy).toBe(OTHER_CLIENT);
    c64.requests.length = 0;
    return view;
  };

  it("goes straight to Wi-Fi and stays there", async () => {
    const view = await askedAfterSilence();
    void view.session.takeOver(stream);
    await view.run(12_000);
    expect(c64.requests.filter((request) => request.startsWith("start"))).toEqual([
      expect.stringContaining(`start_wifi ${stream} ${APP}`),
    ]);
    expect(view.session.getSnapshot()).toMatchObject({
      [stream]: { state: "live" },
      links: { [stream]: { link: "wifi", heldBy: null } },
    });
  });

  it("asks about a third device that has the stream by now", async () => {
    const view = await askedAfterSilence();
    c64.give(stream, "wifi", "192.0.2.98:11000");
    void view.session.takeOver(stream);
    await view.run(1_000);
    expect(c64.requests).toEqual(["list"]);
    expect(view.session.getSnapshot().links[stream].heldBy).toBe("192.0.2.98");
  });

  it("says why Wi-Fi did not start and sends nothing over Ethernet", async () => {
    const view = await askedAfterSilence();
    c64.wifi = "down";
    void view.session.takeOver(stream);
    await view.run(1_000);
    expect(c64.requests.some((request) => request.startsWith("start "))).toBe(false);
    expect(view.session.getSnapshot()[stream].state).toBe("error");
  });
});
