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
}));
vi.mock("@/lib/c64api", () => ({ getC64API: () => api }));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import { saveStreamLinkMode } from "@/lib/config/streamLinkSettings";
import { StreamInUseError } from "@/lib/streams/streamLinkErrors";
import { recordDeviceStreamStarted } from "@/lib/streams/leftoverDeviceStreams";
import { startStreamTo, stopStreamOnEveryLink } from "@/lib/streams/streamToAddress";

const TARGET = "192.0.2.8:11000";
const refused = (status: number, message: string) =>
  Object.assign(new Error(message), { c64uHttpStatus: status, c64uFirmwareErrors: [message] });
const NO_ETHERNET = refused(503, "Wired Ethernet link is down or has no IP address");
const overWifi = (ip: string) => ({ stream: "video", interface: "wifi", source_ip: "192.0.2.65", ip });

beforeEach(() => {
  localStorage.clear();
  api.startStream.mockReset().mockResolvedValue({ errors: [] });
  api.startWifiStream.mockReset().mockResolvedValue(undefined);
  api.stopStream.mockReset().mockResolvedValue({ errors: [] });
  api.listStreams.mockReset().mockResolvedValue([]);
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
    await expect(startStreamTo("video", "239.0.1.64:11000")).rejects.toThrow("one receiver only");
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

describe("stopStreamOnEveryLink", () => {
  it("stops both links when a Wi-Fi stream runs to the same receiver", async () => {
    api.listStreams.mockResolvedValue([overWifi(TARGET)]);
    await stopStreamOnEveryLink("video", TARGET);
    expect(api.stopStream.mock.calls).toEqual([["video"], ["video", { link: "wifi" }]]);
  });

  it("stops the Wi-Fi stream of Live View", async () => {
    recordDeviceStreamStarted("video", "192.0.2.64", { link: "wifi", target: "192.0.2.20:11000" });
    api.listStreams.mockResolvedValue([overWifi("192.0.2.20:11000")]);
    await stopStreamOnEveryLink("video", TARGET);
    expect(api.stopStream).toHaveBeenCalledWith("video", { link: "wifi" });
  });

  it("leaves the Wi-Fi stream of another receiver until the user was told about that receiver", async () => {
    api.listStreams.mockResolvedValue([overWifi("192.0.2.99:11000")]);
    await expect(stopStreamOnEveryLink("video", TARGET)).rejects.toMatchObject({ receiver: "192.0.2.99" });
    await expect(stopStreamOnEveryLink("video", TARGET, "192.0.2.98")).rejects.toBeInstanceOf(StreamInUseError);
    expect(api.stopStream.mock.calls).toEqual([["video"], ["video"]]);
    await stopStreamOnEveryLink("video", TARGET, "192.0.2.99");
    expect(api.stopStream).toHaveBeenLastCalledWith("video", { link: "wifi" });
  });

  it("reports that the C64 does not say who has the Wi-Fi stream", async () => {
    api.listStreams.mockRejectedValue(new Error("timed out"));
    await expect(stopStreamOnEveryLink("video", TARGET)).rejects.toThrow("timed out");
    expect(api.stopStream.mock.calls).toEqual([["video"]]);
  });

  it("stops the Ethernet stream on firmware that cannot list its streams", async () => {
    api.listStreams.mockRejectedValue(refused(404, "no such path"));
    await stopStreamOnEveryLink("audio", TARGET);
    await stopStreamOnEveryLink("debug", TARGET);
    expect(api.stopStream.mock.calls).toEqual([["audio"], ["debug"]]);
  });
});
