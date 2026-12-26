/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const connection = vi.hoisted(() => ({
  state: "REAL_CONNECTED",
  lastTransitionAtMs: 1,
  deviceInfo: { firmware_version: "3.14" },
}));
vi.mock("@/lib/c64api", async () => (await import("./simulatedC64")).simulatedApi);
vi.mock("@/lib/logging", () => ({ addLog: vi.fn(), addErrorLog: vi.fn() }));
vi.mock("@/lib/connection/connectionManager", () => ({ getConnectionSnapshot: () => ({ ...connection }) }));
vi.mock("@/lib/streams/wifiStreamDestination", async () => {
  const { APP } = await import("./simulatedC64");
  return { wifiStreamDestination: async (destination: string) => `${APP}:${Number(destination.split(":")[1]) + 10}` };
});
vi.mock("@/lib/screenshot/framePng", async (original) => ({
  ...(await original<typeof import("@/lib/screenshot/framePng")>()),
  frameToPngBlob: async () => new Blob(["png"]),
}));

import { saveStreamLinkMode } from "@/lib/config/streamLinkSettings";
import { takeC64Screenshot } from "@/lib/screenshot/c64Screenshot";
import { createLiveView, loadOnDemandModules } from "./liveViewDriver";
import { scenarios } from "./olderFirmwareScenarios";
import { network, type SimulatedC64 } from "./simulatedC64";

const recorded: Record<string, string[][]> = JSON.parse(
  readFileSync(join(process.cwd(), "tests/fixtures/streams/ethernetOnlyRequests.json"), "utf8"),
);

/** What this app asks an older C64 beside what it asked before: once each, and never again. */
const without = (requests: string[], ...once: string[]) => {
  for (const request of once) expect(requests.filter((other) => other === request).length).toBeLessThanOrEqual(1);
  return requests.filter((request) => !once.includes(request));
};

let devices: SimulatedC64[];
beforeAll(loadOnDemandModules);
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  connection.lastTransitionAtMs += 1;
  devices = network.reset("192.0.2.64", "192.0.2.65");
  for (const device of devices) device.wifiFirmware = false;
});
afterEach(() => vi.useRealTimers());

describe("a C64 with Ethernet streams only gets the requests that it got before Wi-Fi streams existed", () => {
  it("has a recording of every scenario", () => {
    expect(Object.keys(recorded)).toEqual(Object.keys(scenarios));
  });

  it.each(Object.keys(scenarios))("when it %s", async (name) => {
    const view = createLiveView();
    const [c64, other] = devices;
    await scenarios[name]({ view, c64, other, photo: () => takeC64Screenshot(view.session) });
    expect(devices.map(({ requests }) => without(requests, "list", "screenshot"))).toEqual(recorded[name]);
  });
});

describe("the missing list of streams", () => {
  const lists = () => devices[0].requests.filter((request) => request === "list").length;
  const startWithoutEthernet = async (view: ReturnType<typeof createLiveView>) => {
    void view.session.startVideo();
    await view.run(200);
  };

  it.each([
    ["an outage", () => (connection.lastTransitionAtMs += 1)],
    ["a firmware change", () => (connection.deviceInfo = { firmware_version: "3.15" })],
  ])("is asked for once, and again after %s", async (_what, happen) => {
    devices[0].ethernet = "down";
    const view = createLiveView();
    await startWithoutEthernet(view);
    await startWithoutEthernet(view);
    expect(lists()).toBe(1);
    expect(devices[0].requests.some((request) => request.startsWith("start_wifi"))).toBe(false);
    happen();
    devices[0].wifiFirmware = true;
    await startWithoutEthernet(view);
    expect(view.session.getSnapshot().links.video.link).toBe("wifi");
  });
});

describe("a stream that is lost again after an outage", () => {
  const loseTwice = async () => {
    saveStreamLinkMode("ethernet");
    const view = createLiveView();
    void view.session.startVideo();
    await view.run(2_000);
    devices[0].ethernet = "silent";
    await view.run(11_000);
    connection.lastTransitionAtMs += 1;
    await view.run(11_000);
    return view;
  };

  it("still belongs to this app, and ends with its stop, when the C64 lists it as such", async () => {
    devices[0].wifiFirmware = true;
    const view = await loseTwice();
    expect(view.session.getSnapshot().video.error ?? "").not.toContain("another");
    void view.session.stopVideo();
    await view.run(200);
    expect(devices[0].receivers()).toEqual({});
  });

  it("is left to another client when the C64 cannot tell who has it", async () => {
    const view = await loseTwice();
    expect(view.session.getSnapshot().video.error).toContain("another");
  });
});
