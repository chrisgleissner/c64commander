/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** On iOS the app cannot receive a stream, so it must never start one: a start takes the stream of another client. */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/c64api", async () => (await import("./simulatedC64")).simulatedApi);
vi.mock("@/lib/logging", () => ({ addLog: vi.fn(), addErrorLog: vi.fn() }));
vi.mock("@/lib/connection/connectionManager", () => ({ getConnectionSnapshot: () => ({ state: "REAL_CONNECTED" }) }));
vi.mock("@/lib/native/platform", async (original) => ({
  ...(await original<typeof import("@/lib/native/platform")>()),
  isNativePlatform: () => true,
}));

import { saveStreamLinkMode } from "@/lib/config/streamLinkSettings";
import { takeC64Screenshot } from "@/lib/screenshot/c64Screenshot";
import { AvMirrorSession } from "@/lib/streams/avMirrorSession";
import { OTHER_CLIENT, network, type SimulatedC64 } from "./simulatedC64";

let c64: SimulatedC64;
beforeEach(() => {
  localStorage.clear();
  [c64] = network.reset("192.0.2.64");
  c64.give("video", "ethernet", `${OTHER_CLIENT}:11000`);
  c64.give("audio", "ethernet", `${OTHER_CLIENT}:11001`);
});

const makeSession = () => new AvMirrorSession({ schedulePresent: (present) => present() });

describe("without a stream transport", () => {
  it("asks for newer firmware when the C64 cannot make a screenshot itself, and sends nothing else", async () => {
    c64.wifiFirmware = false;
    await expect(takeC64Screenshot(makeSession())).rejects.toThrow(/newer firmware/);
    expect(c64.requests).toEqual(["screenshot"]);
  });

  it("does not ask for newer firmware when the C64 has the screenshot call and could not answer it", async () => {
    c64.takeScreenshot = async () => {
      throw Object.assign(new Error("The screenshot did not complete in time"), { c64uHttpStatus: 503 });
    };
    const failure = await takeC64Screenshot(makeSession()).catch((error: Error) => error.message);
    expect(failure).toBe("The C64 could not make the picture. Try again.");
    expect(c64.requests).toEqual([]);
  });

  it.each(["auto", "ethernet", "wifi"] as const)("starts and stops no stream (%s)", async (mode) => {
    saveStreamLinkMode(mode);
    const session = makeSession();
    await session.startVideo();
    await session.startAudio();
    expect(session.getSnapshot()).toMatchObject({ video: { state: "error" }, audio: { state: "error" } });
    await session.stopAll();
    expect(c64.requests).toEqual([]);
  });
});
