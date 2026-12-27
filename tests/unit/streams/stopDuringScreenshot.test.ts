/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** Live View is switched off, or the app is hidden, while a screenshot waits for a picture of the stream. */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/c64api", async () => (await import("./simulatedC64")).simulatedApi);
vi.mock("@/lib/logging", () => ({ addLog: vi.fn(), addErrorLog: vi.fn() }));
vi.mock("@/lib/connection/connectionManager", () => ({ getConnectionSnapshot: () => ({ state: "REAL_CONNECTED" }) }));
vi.mock("@/lib/streams/wifiStreamDestination", async () => {
  const { APP } = await import("./simulatedC64");
  return { wifiStreamDestination: async (destination: string) => `${APP}:${Number(destination.split(":")[1]) + 10}` };
});
vi.mock("@/lib/screenshot/framePng", async (original) => ({
  ...(await original<typeof import("@/lib/screenshot/framePng")>()),
  frameToPngBlob: async () => new Blob(["png"]),
}));

import { FIRST_FRAME_TIMEOUT_MS, takeC64Screenshot } from "@/lib/screenshot/c64Screenshot";
import { AvMirrorBackgroundPolicy } from "@/lib/streams/avMirrorBackgroundPolicy";
import { FRESH_FRAME_MS } from "@/lib/streams/avMirrorSession";
import { createLiveView, loadOnDemandModules } from "./liveViewDriver";
import { network, type SimulatedC64 } from "./simulatedC64";

let c64: SimulatedC64;
beforeAll(loadOnDemandModules);
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  [c64] = network.reset("192.0.2.64");
  c64.wifiFirmware = false;
});
afterEach(() => vi.useRealTimers());

/** Watch is on, no picture arrives any more, and a screenshot waits for one. */
const waitingScreenshot = async () => {
  const view = createLiveView();
  void view.session.startVideo();
  await view.run(500);
  expect(view.session.videoLive).toBe(true);
  c64.ethernet = "silent";
  await view.run(FRESH_FRAME_MS + 100);
  const result = { picture: null as string | null };
  void takeC64Screenshot(view.session).then(
    ({ filename }) => (result.picture = filename),
    (error: Error) => (result.picture = error.message),
  );
  await view.run(500);
  expect(result.picture).toBeNull();
  return { ...view, result };
};

describe("while a screenshot waits for a picture", () => {
  it("shows Live View as off at once when the user stops it, and still takes the picture", async () => {
    const { session, run, result } = await waitingScreenshot();
    void session.stopVideo();
    expect(session.getSnapshot().video).toMatchObject({ state: "off", error: null, fps: 0 });
    expect(session.videoLive).toBe(false);
    await run(100);
    expect(session.videoLive).toBe(false);
    c64.ethernet = "up";
    await run(500);
    expect(result.picture).toMatch(/\.png$/);
    expect(c64.receivers()).toEqual({});
    expect(session.getSnapshot().video.state).toBe("off");
    expect(c64.requests.filter((request) => request === "stop video")).toHaveLength(1);
  });

  it("ends the stream when no picture comes after the user stopped Live View", async () => {
    const { session, run, result } = await waitingScreenshot();
    void session.stopVideo();
    await run(FIRST_FRAME_TIMEOUT_MS);
    expect(result.picture).toContain("No picture arrived");
    expect(c64.receivers()).toEqual({});
    expect(session.getSnapshot().video.state).toBe("off");
  });

  it("goes on with Live View when the user starts it again", async () => {
    const { session, run } = await waitingScreenshot();
    await session.toggleVideo();
    await session.toggleVideo();
    expect(session.videoLive).toBe(true);
    c64.ethernet = "up";
    await run(1_000);
    expect(session.videoLive).toBe(true);
    expect(Object.keys(c64.receivers())).toEqual(["video/ethernet"]);
  });

  it("stops the stream when the app is hidden, and brings Live View back when it is shown", async () => {
    const { session, run, seen } = await waitingScreenshot();
    const policy = new AvMirrorBackgroundPolicy(session);
    void policy.handleHidden();
    await run(200);
    expect(session.videoLive).toBe(false);
    expect(c64.receivers()).toEqual({});
    c64.ethernet = "up";
    void policy.handleVisible();
    await run(1_000);
    expect(session.videoLive).toBe(true);
    expect(seen.pictures).toBeGreaterThan(3);
    expect(Object.keys(c64.receivers())).toEqual(["video/ethernet"]);
  });
});
