/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** While a stream changes its link, packets of both links arrive. Read in the wrong format, they are noise. */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/c64api", async () => (await import("./simulatedC64")).simulatedApi);
vi.mock("@/lib/logging", () => ({ addLog: vi.fn(), addErrorLog: vi.fn() }));
vi.mock("@/lib/connection/connectionManager", () => ({ getConnectionSnapshot: () => ({ state: "REAL_CONNECTED" }) }));
vi.mock("@/lib/streams/wifiStreamDestination", async () => {
  const { APP } = await import("./simulatedC64");
  return { wifiStreamDestination: async (destination: string) => `${APP}:${destination.split(":")[1]}` };
});

import { saveStreamLinkMode } from "@/lib/config/streamLinkSettings";
import { createLiveView, loadOnDemandModules } from "./liveViewDriver";
import { TONE_LEVEL, network, type SimulatedC64, type Stream } from "./simulatedC64";

const LOST_MS = 9_000;
const RESTART_MS = 8_000;
let c64: SimulatedC64;

beforeAll(loadOnDemandModules);
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  [c64] = network.reset("192.0.2.64");
});
afterEach(() => vi.useRealTimers());

type LiveView = ReturnType<typeof createLiveView>;

const start = async (view: LiveView, stream: Stream) => {
  void (stream === "audio" ? view.session.startAudio() : view.session.startVideo());
  await view.run(1_000);
};

/** Nothing but the sound and the picture of the C64 may come out, and `link` has to carry it in the end. */
const expectClean = (view: LiveView, stream: Stream, link: "ethernet" | "wifi" | null) => {
  // The sound that fills a gap can be a little louder than the sound around it.
  expect(view.heard.peak).toBeLessThanOrEqual(1.5 * TONE_LEVEL);
  expect(view.seen.broken).toBe(0);
  expect(view.session.getSnapshot().links[stream].link).toBe(link);
};

describe.each(["audio", "video"] as const)("%s", (stream) => {
  const arrived = (view: LiveView) => (stream === "audio" ? view.heard.chunks : view.seen.pictures);

  it.each([
    ["at once", 0],
    ["late", 400],
  ])("restarts a lost Wi-Fi stream without noise when the C64 has no Ethernet and answers %s", async (_when, ms) => {
    c64.ethernet = "down";
    const view = createLiveView();
    await start(view, stream);
    expect(arrived(view)).toBeGreaterThan(5);
    c64.wifiSilent = true;
    await view.run(LOST_MS);
    c64.wifiSilent = false;
    c64.answerMs = ms;
    await view.run(RESTART_MS);
    expect(arrived(view)).toBeGreaterThan(20);
    expectClean(view, stream, "wifi");
  });

  it("restarts a lost Wi-Fi stream without noise while the C64 cannot find the app over Ethernet", async () => {
    c64.ethernet = "unresolved";
    const view = createLiveView();
    await start(view, stream);
    c64.wifiSilent = true;
    await view.run(LOST_MS);
    c64.wifiSilent = false;
    await view.run(RESTART_MS);
    expect(arrived(view)).toBeGreaterThan(20);
    expectClean(view, stream, "wifi");
  });

  it("moves a lost Wi-Fi stream to a cable that was plugged in, without noise", async () => {
    c64.ethernet = "down";
    const view = createLiveView();
    await start(view, stream);
    c64.wifiSilent = true;
    await view.run(LOST_MS);
    c64.wifiSilent = false;
    c64.ethernet = "up";
    c64.answerMs = 200;
    await view.run(RESTART_MS);
    expect(arrived(view)).toBeGreaterThan(20);
    expectClean(view, stream, "ethernet");
    expect(Object.keys(c64.receivers())).toEqual([`${stream}/ethernet`]);
  });

  it("moves a lost Ethernet stream to Wi-Fi without noise, also when its stop fails", async () => {
    const view = createLiveView();
    await start(view, stream);
    expectClean(view, stream, "ethernet");
    c64.ethernet = "silent";
    await view.run(LOST_MS);
    c64.ethernet = "up";
    c64.lostStops = 1;
    saveStreamLinkMode("wifi");
    await view.run(1_500);
    expectClean(view, stream, "wifi");
    expect(Object.keys(c64.receivers())).toHaveLength(2);
    await view.run(RESTART_MS);
    expect(arrived(view)).toBeGreaterThan(20);
    expectClean(view, stream, "wifi");
    expect(view.session.getSnapshot().soundFormatNotice).toBeNull();
    expect(Object.keys(c64.receivers())).toEqual([`${stream}/wifi`]);
  });

  it("starts again without noise after a stop that did not reach the C64", async () => {
    c64.ethernet = "down";
    const view = createLiveView();
    await start(view, stream);
    c64.lostStops = 1;
    await (stream === "audio" ? view.session.stopAudio() : view.session.stopVideo());
    c64.ethernet = "up";
    c64.answerMs = 300;
    await start(view, stream);
    expectClean(view, stream, "ethernet");
    await view.run(1_000);
    expect(arrived(view)).toBeGreaterThan(5);
    expectClean(view, stream, "ethernet");
  });

  it("follows the choice of a link back and forth without noise", async () => {
    const view = createLiveView();
    await start(view, stream);
    for (const link of ["wifi", "ethernet", "wifi"] as const) {
      saveStreamLinkMode(link);
      c64.lostStops = 1;
      void view.session.applyLinkMode();
      await view.run(3_000);
      expect(arrived(view)).toBeGreaterThan(5);
      expectClean(view, stream, link);
    }
  });
});
