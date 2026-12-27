/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  startStream: vi.fn(),
  startWifiStream: vi.fn(),
  stopStream: vi.fn(),
  listStreams: vi.fn(),
  getDeviceHost: () => "192.0.2.64",
}));
vi.mock("@/lib/c64api", () => ({ getC64API: () => api }));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import { saveStreamLinkMode } from "@/lib/config/streamLinkSettings";
import { StreamInUseError } from "@/lib/streams/streamLinkErrors";
import { recordDeviceStreamStarted } from "@/lib/streams/leftoverDeviceStreams";
import { forgetStreamListsForTests } from "@/lib/streams/streamHolder";
import { encodingOf } from "./wifiStreamTestData";
import { startStreamTo, stopStreamOnEveryLink } from "@/lib/streams/streamToAddress";

const TARGET = "192.0.2.8:11000";
const refused = (status: number, message: string) =>
  Object.assign(new Error(message), { c64uHttpStatus: status, c64uFirmwareErrors: [message] });
const NO_ETHERNET = refused(503, "Wired Ethernet link is down or has no IP address");
const overEthernet = (ip: string, stream = "video") => ({
  stream,
  interface: "ethernet",
  source_ip: "192.0.2.64",
  ip,
  encoding: encodingOf(stream, "ethernet"),
});
const overWifi = (ip: string, stream = "video") => ({
  stream,
  interface: "wifi",
  source_ip: "192.0.2.65",
  ip,
  encoding: encodingOf(stream, "wifi"),
});

/** The list of the C64: what others receive, and then what it was told to send. */
const listing = (others: ReturnType<typeof overEthernet>[]) =>
  api.listStreams.mockImplementation(async () => [
    ...others,
    ...api.startStream.mock.calls.map(([stream, ip]) => overEthernet(ip, stream)),
    ...api.startWifiStream.mock.calls.map(([stream, ip]) => overWifi(ip, stream)),
  ]);

beforeEach(() => {
  localStorage.clear();
  forgetStreamListsForTests();
  api.startStream.mockReset().mockResolvedValue({ errors: [] });
  api.startWifiStream.mockReset().mockResolvedValue(undefined);
  api.stopStream.mockReset().mockResolvedValue({ errors: [] });
  api.listStreams.mockReset();
  listing([]);
});

describe("startStreamTo", () => {
  it("prefers Ethernet and says so", async () => {
    await expect(startStreamTo("video", TARGET)).resolves.toBe("ethernet");
    expect(api.startWifiStream).not.toHaveBeenCalled();
  });

  it("turns to Wi-Fi without Ethernet, with the options of the user", async () => {
    api.startStream.mockRejectedValue(NO_ETHERNET);
    localStorage.setItem("c64u_stream_wifi_sample_rate", "24000");
    await expect(startStreamTo("audio", TARGET)).resolves.toBe("wifi");
    expect(api.startWifiStream).toHaveBeenCalledWith("audio", TARGET, expect.objectContaining({ sampleRate: 24000 }));
  });

  it("keeps the answer of the Ethernet port that cannot find the receiver when the C64 refuses Wi-Fi too", async () => {
    const ethernet = refused(404, "Network Host Resolve Error");
    api.startStream.mockRejectedValue(ethernet);
    api.startWifiStream.mockRejectedValue(refused(404, "Could not read start_wifi"));
    await expect(startStreamTo("video", TARGET)).rejects.toBe(ethernet);
  });

  it("sends the debug stream over Ethernet only", async () => {
    saveStreamLinkMode("wifi");
    await expect(startStreamTo("debug", TARGET)).resolves.toBe("ethernet");
    api.startStream.mockRejectedValue(NO_ETHERNET);
    await expect(startStreamTo("debug", TARGET)).rejects.toBe(NO_ETHERNET);
    expect(api.startWifiStream).not.toHaveBeenCalled();
  });

  it("reports the refusal of Ethernet when the user chose it", async () => {
    saveStreamLinkMode("ethernet");
    api.startStream.mockRejectedValue(NO_ETHERNET);
    await expect(startStreamTo("video", TARGET)).rejects.toBe(NO_ETHERNET);
  });

  it("asks for the address of one receiver when the target is a group", async () => {
    saveStreamLinkMode("wifi");
    await expect(startStreamTo("video", "239.0.1.64:11000")).rejects.toThrow("one device only");
    expect(api.startWifiStream).not.toHaveBeenCalled();
  });

  it("does not take the stream from another receiver", async () => {
    saveStreamLinkMode("wifi");
    api.listStreams.mockResolvedValue([overWifi("192.0.2.99:11000")]);
    await expect(startStreamTo("video", TARGET)).rejects.toMatchObject({ receiver: "192.0.2.99" });
    api.listStreams.mockResolvedValue([overWifi("192.0.2.8:12000")]);
    await expect(startStreamTo("video", TARGET)).rejects.toMatchObject({ receiver: "192.0.2.8:12000" });
    api.listStreams.mockResolvedValue([overWifi(TARGET)]);
    await expect(startStreamTo("video", TARGET)).resolves.toBe("wifi");
  });

  it("names the reason when Wi-Fi is refused too", async () => {
    api.startStream.mockRejectedValue(NO_ETHERNET);
    api.startWifiStream.mockRejectedValue(refused(501, "The FPGA has no WiFi stream block"));
    await expect(startStreamTo("video", TARGET)).rejects.toMatchObject({ refusal: "hardware", noEthernet: true });
  });
});

describe("startStreamTo, while another receiver has a stream", () => {
  const OTHER = "192.0.2.99:11000";

  it("sends over the link that is free", async () => {
    listing([overEthernet(OTHER)]);
    await expect(startStreamTo("video", TARGET)).resolves.toBe("wifi");
    expect(api.startStream).not.toHaveBeenCalled();
  });

  it("asks about both receivers when no link is free", async () => {
    api.listStreams.mockResolvedValue([overEthernet(OTHER), overWifi("192.0.2.98:11000")]);
    await expect(startStreamTo("video", TARGET)).rejects.toMatchObject({
      receiver: "192.0.2.99",
      link: "ethernet",
      details: { otherReceiver: "192.0.2.98" },
    });
    expect(api.startStream).not.toHaveBeenCalled();
    expect(api.startWifiStream).not.toHaveBeenCalled();
  });

  it.each([
    ["debug", "video"],
    ["video", "debug"],
  ] as const)("does not start %s over the running %s stream", async (stream, sending) => {
    saveStreamLinkMode("ethernet");
    api.listStreams.mockResolvedValue([overEthernet(OTHER, sending)]);
    await expect(startStreamTo(stream, TARGET)).rejects.toMatchObject({ receiver: "192.0.2.99", sending });
    expect(api.startStream).not.toHaveBeenCalled();
  });

  it("lets sound and debug data run side by side", async () => {
    listing([overEthernet(OTHER, "debug")]);
    await expect(startStreamTo("audio", TARGET)).resolves.toBe("ethernet");
  });

  it("joins the group that gets the stream already", async () => {
    api.listStreams.mockResolvedValue([overEthernet("239.0.1.64:11000")]);
    await expect(startStreamTo("video", "239.0.1.64:11000")).resolves.toBe("ethernet");
    expect(api.startStream).not.toHaveBeenCalled();
  });

  it("says who was faster when another start came between the question and the start", async () => {
    saveStreamLinkMode("ethernet");
    api.listStreams.mockResolvedValueOnce([]).mockResolvedValue([overEthernet(OTHER)]);
    await expect(startStreamTo("video", TARGET)).rejects.toMatchObject({ receiver: "192.0.2.99" });
  });
});

describe("stopStreamOnEveryLink", () => {
  it("stops the stream on both links when it runs to the same receiver", async () => {
    api.listStreams.mockResolvedValue([overEthernet(TARGET), overWifi(TARGET)]);
    await stopStreamOnEveryLink("video", TARGET);
    expect(api.stopStream.mock.calls).toEqual([
      ["video", {}],
      ["video", { link: "wifi" }],
    ]);
  });

  it.each([
    ["wifi", overWifi, { link: "wifi" }],
    ["ethernet", overEthernet, {}],
  ] as const)("stops the stream of Live View (%s)", async (link, over, options) => {
    recordDeviceStreamStarted("video", "192.0.2.64", { link, target: "192.0.2.20:11000" });
    api.listStreams.mockResolvedValue([over("192.0.2.20:11000")]);
    await stopStreamOnEveryLink("video", TARGET);
    expect(api.stopStream.mock.calls).toEqual([["video", options]]);
  });

  it.each([
    ["wifi", "ethernet", overWifi, { link: "wifi" }],
    ["ethernet", "wifi", overEthernet, {}],
  ] as const)(
    "leaves the stream of another receiver until the user was told about that receiver (%s)",
    async (link, otherLink, over, options) => {
      const receiver = "192.0.2.99";
      api.listStreams.mockResolvedValue([over(`${receiver}:11000`)]);
      await expect(stopStreamOnEveryLink("video", TARGET)).rejects.toMatchObject({ receiver, link });
      for (const named of [
        { receiver: "192.0.2.98", link },
        { receiver, link: otherLink },
      ]) {
        await expect(stopStreamOnEveryLink("video", TARGET, named)).rejects.toBeInstanceOf(StreamInUseError);
      }
      expect(api.stopStream).not.toHaveBeenCalled();
      await stopStreamOnEveryLink("video", TARGET, { receiver, link });
      expect(api.stopStream.mock.calls).toEqual([["video", options]]);
    },
  );

  it("ends the debug stream that stands in the way of the picture only after it was named", async () => {
    api.listStreams.mockResolvedValue([overEthernet("192.0.2.99:11002", "debug")]);
    await stopStreamOnEveryLink("video", TARGET);
    expect(api.stopStream).not.toHaveBeenCalled();
    await stopStreamOnEveryLink("video", TARGET, { receiver: "192.0.2.99", link: "ethernet" });
    expect(api.stopStream.mock.calls).toEqual([["debug", {}]]);
  });

  it("stops nothing when the C64 does not say who has its streams", async () => {
    api.listStreams.mockRejectedValue(new Error("timed out"));
    await expect(stopStreamOnEveryLink("video", TARGET)).rejects.toThrow("timed out");
    expect(api.stopStream).not.toHaveBeenCalled();
  });

  it("stops the Ethernet stream on firmware that cannot list its streams", async () => {
    api.listStreams.mockRejectedValue(refused(404, "no such path"));
    await stopStreamOnEveryLink("audio", TARGET);
    await stopStreamOnEveryLink("debug", TARGET);
    expect(api.stopStream.mock.calls).toEqual([["audio"], ["debug"]]);
  });
});
