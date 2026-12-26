/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = {
  startStream: vi.fn(),
  startWifiStream: vi.fn(),
  stopStream: vi.fn(),
  listStreams: vi.fn(),
  getDeviceHost: vi.fn(() => "192.0.2.64"),
};
const connection = { state: "REAL_CONNECTED" };
const stopStreamAtHost = vi.fn();
const destinationOf = vi.fn();

vi.mock("@/lib/c64api", () => ({ getC64API: () => api }));
vi.mock("@/lib/connection/connectionManager", () => ({ getConnectionSnapshot: () => connection }));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));
vi.mock("@/lib/streams/foreignSenderStop", () => ({
  stopStreamAtHost: (...args: unknown[]) => stopStreamAtHost(...args),
}));
vi.mock("@/lib/streams/wifiStreamDestination", () => ({
  wifiStreamDestination: (...args: unknown[]) => destinationOf(...args),
}));
vi.mock("@/lib/streams/unicastStart", async (original) => ({
  ...(await original<typeof import("@/lib/streams/unicastStart")>()),
  makeUnicastPathReady: vi.fn(async () => undefined),
  startStreamResolvingHost: (start: () => Promise<unknown>) => start(),
}));

import { saveStreamLinkMode, saveWifiStreamOptions } from "@/lib/config/streamLinkSettings";
import { DeviceStreamControl, type DeviceStreamLinkState } from "@/lib/streams/deviceStreamControl";
import { getLeftoverDeviceStreamsForTests } from "@/lib/streams/leftoverDeviceStreams";
import { StreamInUseError, WifiStreamError } from "@/lib/streams/streamLinkErrors";
import { describeStreamStartFailure } from "@/lib/streams/streamStartFailure";
import type { StreamReceiver } from "@/lib/streams/streamReceiver";

const PHONE = "192.0.2.20:11000";

const refusal = (status: number, message: string) =>
  Object.assign(new Error(message), {
    c64uHttpStatus: status,
    c64uFirmwareErrors: [message],
    c64uResponseBodyIsJson: true,
  });
const NO_ETHERNET = refusal(503, "Wired Ethernet link is down or has no IP address");
const own = (link: "ethernet" | "wifi") => expect.objectContaining({ link, target: PHONE });
const wifiStream = (ip: string) => ({ stream: "video", interface: "wifi", source_ip: "192.0.2.65", ip });

const setUp = () => {
  const states: DeviceStreamLinkState[] = [];
  const receiver = {
    setLink: vi.fn(async () => undefined),
    setExpectedSource: vi.fn(async () => undefined),
  };
  const control = new DeviceStreamControl(
    () => "192.0.2.64",
    (_stream, state) => states.push(state),
  );
  control.attach("video", receiver as unknown as StreamReceiver);
  return { control, receiver, states };
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  connection.state = "REAL_CONNECTED";
  api.startStream.mockReset().mockResolvedValue({ errors: [] });
  api.startWifiStream.mockReset().mockResolvedValue(undefined);
  api.stopStream.mockReset().mockResolvedValue({ errors: [] });
  api.listStreams.mockReset().mockResolvedValue([]);
  api.getDeviceHost.mockReset().mockReturnValue("192.0.2.64");
  destinationOf.mockReset().mockResolvedValue(PHONE);
});

describe("the choice of the link", () => {
  it("takes Ethernet by default and asks nothing about Wi-Fi", async () => {
    const { control, receiver } = setUp();
    await control.start("video", "239.0.1.64:11000");
    expect(api.startStream).toHaveBeenCalledWith("video", "239.0.1.64:11000");
    expect(api.startWifiStream).not.toHaveBeenCalled();
    expect(api.listStreams).not.toHaveBeenCalled();
    expect(receiver.setLink).toHaveBeenCalledWith("ethernet");
    expect(control.linkOf("video")).toBe("ethernet");
  });

  it.each([
    ["has no Ethernet link", NO_ETHERNET],
    ["has no Ethernet link and older firmware", refusal(500, "No Operational Network Interface")],
    ["cannot find this app from its Ethernet port", refusal(404, "Network Host Resolve Error")],
  ])("turns to Wi-Fi when the C64 %s", async (_name, error) => {
    api.startStream.mockRejectedValue(error);
    const { control, receiver } = setUp();
    await control.start("video", PHONE);
    expect(receiver.setLink.mock.calls).toEqual([["ethernet"], ["wifi"]]);
    expect(api.startWifiStream).toHaveBeenCalledWith("video", PHONE, {
      channelMode: "auto",
      sampleRate: 48000,
      frameInterval: 1,
      palette: false,
    });
    expect(control.linkOf("video")).toBe("wifi");
  });

  it("does not turn to Wi-Fi for a failure that says nothing about Ethernet", async () => {
    api.startStream.mockRejectedValue(new Error("timed out"));
    const { control } = setUp();
    await expect(control.start("video", PHONE)).rejects.toThrow("timed out");
    expect(api.startWifiStream).not.toHaveBeenCalled();
  });

  it("stays on Ethernet when the user chose it", async () => {
    saveStreamLinkMode("ethernet");
    api.startStream.mockRejectedValue(NO_ETHERNET);
    const { control } = setUp();
    await expect(control.start("video", PHONE)).rejects.toBe(NO_ETHERNET);
    expect(api.startWifiStream).not.toHaveBeenCalled();
  });

  it("goes straight to Wi-Fi with the chosen options when the user chose it", async () => {
    saveStreamLinkMode("wifi");
    const options = { channelMode: "mono", sampleRate: 24000, frameInterval: 5, palette: true } as const;
    saveWifiStreamOptions(options);
    const { control } = setUp();
    await control.start("video", PHONE);
    expect(api.startStream).not.toHaveBeenCalled();
    expect(api.startWifiStream).toHaveBeenCalledWith("video", PHONE, options);
  });

  it("keeps the simulated device on its own path", async () => {
    saveStreamLinkMode("wifi");
    connection.state = "DEMO_ACTIVE";
    const { control } = setUp();
    await control.start("video", PHONE);
    expect(api.startStream).toHaveBeenCalled();
    expect(api.startWifiStream).not.toHaveBeenCalled();
  });

  it("goes back to Ethernet when a lost Wi-Fi stream is restarted with a cable, and ends the Wi-Fi stream", async () => {
    const { control } = setUp();
    api.startStream.mockRejectedValueOnce(NO_ETHERNET);
    await control.start("video", PHONE);
    api.listStreams.mockResolvedValue([wifiStream(PHONE)]);
    await control.start("video", PHONE);
    expect(control.linkOf("video")).toBe("ethernet");
    expect(api.stopStream.mock.calls).toEqual([["video", { link: "wifi" }]]);
  });

  it("starts over Wi-Fi even when the stop of the Ethernet stream fails", async () => {
    const { control } = setUp();
    await control.start("video", PHONE);
    api.startStream.mockRejectedValue(NO_ETHERNET);
    api.stopStream.mockRejectedValue(new Error("no route"));
    await control.start("video", PHONE);
    expect(api.stopStream).toHaveBeenCalledWith("video");
    expect(control.linkOf("video")).toBe("wifi");
  });
});

describe("a Wi-Fi start", () => {
  beforeEach(() => saveStreamLinkMode("wifi"));

  it("expects the packets from the Wi-Fi address of the C64", async () => {
    api.listStreams.mockResolvedValueOnce([]).mockResolvedValueOnce([wifiStream(PHONE)]);
    const { control, receiver } = setUp();
    await control.start("video", PHONE);
    expect(receiver.setExpectedSource).toHaveBeenCalledWith("192.0.2.65");
  });

  it("keeps running when the address of the sender cannot be set", async () => {
    api.listStreams.mockResolvedValue([wifiStream(PHONE)]);
    const { control, receiver } = setUp();
    receiver.setExpectedSource.mockRejectedValue(new Error("closed"));
    await control.start("video", PHONE);
    expect(control.linkOf("video")).toBe("wifi");
  });

  it("does not take a stream from another receiver", async () => {
    api.listStreams.mockResolvedValue([wifiStream("192.0.2.99:11000")]);
    const { control, states } = setUp();
    const error = await control.start("video", PHONE).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(StreamInUseError);
    expect((error as StreamInUseError).receiver).toBe("192.0.2.99");
    expect(api.startWifiStream).not.toHaveBeenCalled();
    expect(states.at(-1)).toEqual({ link: null, heldBy: "192.0.2.99" });
    await control.stop("video", null);
    expect(api.stopStream).not.toHaveBeenCalled();
    expect(states.at(-1)?.heldBy).toBe("192.0.2.99");
  });

  const refusedBy = async (receiver: string) => {
    api.listStreams.mockResolvedValue([wifiStream(receiver)]);
    const { control } = setUp();
    await expect(control.start("video", PHONE)).rejects.toBeInstanceOf(StreamInUseError);
    return control;
  };

  it("takes the stream once after the user agreed, and asks again the next time", async () => {
    const control = await refusedBy("192.0.2.99:11000");
    control.allowTakeOver("video");
    await control.start("video", PHONE);
    expect(api.startWifiStream).toHaveBeenCalledTimes(1);
    await expect(control.start("video", PHONE)).rejects.toBeInstanceOf(StreamInUseError);
  });

  it("asks again when another receiver has the stream than the one the user agreed to", async () => {
    const control = await refusedBy("192.0.2.99:11000");
    api.listStreams.mockResolvedValue([wifiStream("192.0.2.98:11000")]);
    control.allowTakeOver("video");
    await expect(control.start("video", PHONE)).rejects.toMatchObject({ receiver: "192.0.2.98" });
    expect(api.startWifiStream).not.toHaveBeenCalled();
  });

  it("asks again when the user has selected another C64 since", async () => {
    const control = await refusedBy("192.0.2.99:11000");
    api.getDeviceHost.mockReturnValue("192.0.2.70");
    control.allowTakeOver("video");
    await expect(control.start("video", PHONE)).rejects.toBeInstanceOf(StreamInUseError);
  });

  it("needs a new agreement after a takeover that failed, and says that the other stream has ended", async () => {
    const control = await refusedBy("192.0.2.99:11000");
    // The C64 ends the running stream before it starts the new one.
    api.startWifiStream.mockImplementationOnce(async () => {
      api.listStreams.mockResolvedValue([]);
      throw refusal(500, "Internal error");
    });
    control.allowTakeOver("video");
    const failure = await control.start("video", PHONE).catch((cause: unknown) => cause);
    expect(failure).toMatchObject({ refusal: "other", endedReceiver: "192.0.2.99" });
    expect(await describeStreamStartFailure(failure, "video")).toBe(
      "The C64 ended the stream to 192.0.2.99, but could not send its picture here. Try again.",
    );
    api.listStreams.mockResolvedValue([wifiStream("192.0.2.99:11000")]);
    await expect(control.start("video", PHONE)).rejects.toBeInstanceOf(StreamInUseError);
  });

  it("does not claim that the other stream has ended when the C64 still sends it", async () => {
    const control = await refusedBy("192.0.2.99:11000");
    api.startWifiStream.mockRejectedValue(refusal(503, "WiFi link is down or has no IP address"));
    control.allowTakeOver("video");
    await expect(control.start("video", PHONE)).rejects.toMatchObject({
      refusal: "not-connected",
      endedReceiver: null,
    });
  });

  it("drops the question when the app turns to another C64", async () => {
    const control = await refusedBy("192.0.2.99:11000");
    await control.stop("video", "192.0.2.64");
    control.allowTakeOver("video");
    await expect(control.start("video", PHONE)).rejects.toBeInstanceOf(StreamInUseError);
  });

  it("drops the question when the stream starts over Ethernet or fails there", async () => {
    api.listStreams.mockResolvedValue([wifiStream("192.0.2.99:11000")]);
    const { control, states } = setUp();
    await control.start("video", PHONE).catch(() => undefined);
    saveStreamLinkMode("ethernet");
    api.startStream.mockRejectedValue(NO_ETHERNET);
    await control.start("video", PHONE).catch(() => undefined);
    expect(states.at(-1)).toEqual({ link: null, heldBy: null });
  });

  it("starts again without asking what it started itself", async () => {
    const { control } = setUp();
    await control.start("video", PHONE);
    api.listStreams.mockResolvedValue([wifiStream(PHONE)]);
    destinationOf.mockResolvedValue("192.0.2.20:12000");
    await control.start("video", "192.0.2.20:12000");
    expect(api.startWifiStream).toHaveBeenCalledTimes(2);
  });

  it("asks before it takes the stream from another program on the same device", async () => {
    const control = await refusedBy("192.0.2.20:12000");
    await expect(control.start("video", PHONE)).rejects.toMatchObject({ receiver: "192.0.2.20:12000" });
  });

  it("does not start blindly when the list of streams gets no answer, and tries Ethernet again the next time", async () => {
    saveStreamLinkMode("auto");
    api.startStream.mockRejectedValueOnce(NO_ETHERNET);
    api.listStreams.mockRejectedValue(new Error("timed out"));
    const { control } = setUp();
    await expect(control.start("video", PHONE)).rejects.toBeInstanceOf(WifiStreamError);
    expect(api.startWifiStream).not.toHaveBeenCalled();
    await control.start("video", PHONE);
    expect(control.linkOf("video")).toBe("ethernet");
  });

  it("tries Ethernet again after a Wi-Fi start without an answer", async () => {
    saveStreamLinkMode("auto");
    api.startStream.mockRejectedValueOnce(NO_ETHERNET);
    api.startWifiStream.mockRejectedValue(new Error("timed out"));
    const { control } = setUp();
    await expect(control.start("video", PHONE)).rejects.toBeInstanceOf(WifiStreamError);
    await control.start("video", PHONE);
    expect(control.linkOf("video")).toBe("ethernet");
  });

  it.each(["list", "start"])("says that the C64 refused the password (%s)", async (step) => {
    const call = step === "list" ? api.listStreams : api.startWifiStream;
    call.mockRejectedValue(refusal(403, "Forbidden"));
    const { control } = setUp();
    const failure = await control.start("video", PHONE).catch((cause: unknown) => cause);
    expect(failure).toMatchObject({ refusal: "password" });
    expect(await describeStreamStartFailure(failure, "video")).toContain("network password");
    expect(await describeStreamStartFailure(refusal(401, "Unauthorized"), "video")).toContain("network password");
  });

  describe("the stop of a stream", () => {
    const started = async () => {
      const { control } = setUp();
      await control.start("video", PHONE);
      return control;
    };

    it("ends the stream of this app", async () => {
      const control = await started();
      api.listStreams.mockResolvedValue([wifiStream(PHONE)]);
      await control.stop("video", null);
      expect(api.stopStream.mock.calls).toEqual([["video", { link: "wifi" }]]);
    });

    it.each(["192.0.2.99:11000", "192.0.2.20:12000"])("leaves the stream that %s has taken over", async (receiver) => {
      const control = await started();
      api.listStreams.mockResolvedValue([wifiStream(receiver)]);
      await control.stop("video", null);
      expect(api.stopStream).not.toHaveBeenCalled();
      expect(control.linkOf("video")).toBeNull();
      expect(getLeftoverDeviceStreamsForTests()).toEqual({});
    });

    it("leaves the stream of another receiver when this app turns to Ethernet", async () => {
      const control = await started();
      saveStreamLinkMode("auto");
      api.listStreams.mockResolvedValue([wifiStream("192.0.2.99:11000")]);
      await control.start("video", PHONE);
      expect(control.linkOf("video")).toBe("ethernet");
      expect(api.stopStream).not.toHaveBeenCalled();
    });

    it("keeps the record of the stream when the C64 does not say whose stream runs", async () => {
      const control = await started();
      api.listStreams.mockRejectedValue(new Error("timed out"));
      await expect(control.stop("video", null)).rejects.toThrow("timed out");
      expect(api.stopStream).not.toHaveBeenCalled();
      expect(getLeftoverDeviceStreamsForTests()).toEqual({ video: "192.0.2.64", wifi: { video: PHONE } });
    });
  });

  it.each([
    [refusal(404, "Could not read start_wifi"), "firmware"],
    [refusal(501, "The FPGA has no WiFi stream block"), "hardware"],
    [refusal(503, "WiFi link is down or has no IP address"), "not-connected"],
    [refusal(404, "Network Host Resolve Error"), "unreachable"],
    [refusal(500, "Out of memory"), "other"],
  ])("names the reason of a refusal and asks only once (%s)", async (error, reason) => {
    api.listStreams.mockRejectedValue(refusal(404, "no such path"));
    api.startWifiStream.mockRejectedValue(error);
    const { control } = setUp();
    const failure = await control.start("video", PHONE).catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(WifiStreamError);
    expect(failure).toMatchObject({ refusal: reason, noEthernet: false });
    expect(api.startWifiStream).toHaveBeenCalledTimes(1);
    await control.stop("video", null);
    expect(api.stopStream).not.toHaveBeenCalled();
  });

  it("keeps the answer of the Ethernet port that cannot find this app when the C64 refuses Wi-Fi too", async () => {
    saveStreamLinkMode("auto");
    const { control } = setUp();
    const ethernet = refusal(404, "Network Host Resolve Error");
    api.startStream.mockRejectedValue(ethernet);
    api.startWifiStream.mockRejectedValue(refusal(404, "Could not read start_wifi"));
    await expect(control.start("video", PHONE)).rejects.toBe(ethernet);
  });

  it("says that Ethernet was tried first", async () => {
    saveStreamLinkMode("auto");
    api.startStream.mockRejectedValue(NO_ETHERNET);
    api.startWifiStream.mockRejectedValue(refusal(404, "no such command"));
    const { control } = setUp();
    await expect(control.start("video", PHONE)).rejects.toMatchObject({ refusal: "firmware", noEthernet: true });
  });

  it("stops on Wi-Fi when the start got no answer", async () => {
    api.startWifiStream.mockRejectedValue(new Error("timed out"));
    const { control } = setUp();
    await expect(control.start("video", PHONE)).rejects.toBeInstanceOf(WifiStreamError);
    api.listStreams.mockResolvedValue([wifiStream(PHONE)]);
    await control.stop("video", null);
    expect(api.stopStream).toHaveBeenCalledWith("video", { link: "wifi" });
  });

  it.each([
    ["is unknown", async () => null],
    ["cannot be read", async () => Promise.reject(new Error("no route"))],
  ])("does not start when the address of this app %s", async (_name, answer) => {
    destinationOf.mockImplementation(answer);
    const { control } = setUp();
    await expect(control.start("video", "239.0.1.64:11000")).rejects.toMatchObject({ refusal: "no-address" });
    expect(api.startWifiStream).not.toHaveBeenCalled();
  });
});

describe("a stop", () => {
  it("goes to the link in use and clears it", async () => {
    saveStreamLinkMode("wifi");
    const { control, states } = setUp();
    await control.start("video", PHONE);
    api.listStreams.mockResolvedValue([wifiStream(PHONE)]);
    await control.stop("video", null);
    expect(api.stopStream).toHaveBeenCalledWith("video", { link: "wifi" });
    expect(states.at(-1)).toEqual({ link: null, heldBy: null });
    expect(localStorage.getItem("c64u_leftover_streams")).toBeNull();
  });

  it("reaches a device that is not selected any more, on its link", async () => {
    saveStreamLinkMode("wifi");
    const { control } = setUp();
    await control.start("video", PHONE);
    api.getDeviceHost.mockReturnValue("192.0.2.70");
    await control.stop("video", "192.0.2.64");
    expect(stopStreamAtHost.mock.calls).toEqual([["192.0.2.64", "video", own("wifi")]]);
  });

  it("is sent again by address when a device switch dropped it", async () => {
    const { control } = setUp();
    await control.start("video", PHONE);
    api.stopStream.mockImplementation(async () => {
      api.getDeviceHost.mockReturnValue("192.0.2.70");
      throw new Error("queue reset");
    });
    await control.stop("video", "192.0.2.64");
    expect(stopStreamAtHost.mock.calls).toEqual([["192.0.2.64", "video", own("ethernet")]]);
  });

  it("reports a failure on the selected device", async () => {
    const { control } = setUp();
    await control.start("video", PHONE);
    api.stopStream.mockRejectedValue(new Error("refused"));
    await expect(control.stop("video", "192.0.2.64")).rejects.toThrow("refused");
  });
});

describe("a stop that fails", () => {
  const TOTAL_MS = 10 * 60_000;
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const startedOver = async (link: "wifi" | "ethernet") => {
    saveStreamLinkMode(link);
    const { control } = setUp();
    await control.start("video", PHONE);
    api.listStreams.mockResolvedValue([wifiStream(PHONE)]);
    return control;
  };

  it.each(["wifi", "ethernet"] as const)("is repeated until the C64 answers (%s)", async (link) => {
    const control = await startedOver(link);
    api.stopStream.mockRejectedValue(new Error("timed out"));
    await expect(control.stop("video", null)).rejects.toThrow("timed out");
    stopStreamAtHost.mockReset().mockRejectedValueOnce(new Error("timed out")).mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(TOTAL_MS);
    expect(stopStreamAtHost.mock.calls).toEqual(Array(2).fill(["192.0.2.64", "video", own(link)]));
    expect(getLeftoverDeviceStreamsForTests()).toEqual({});
    expect(control.linkOf("video")).toBeNull();
  });

  it("is given up after a few attempts and left to the next launch", async () => {
    const control = await startedOver("wifi");
    api.listStreams.mockRejectedValue(new Error("timed out"));
    stopStreamAtHost.mockReset().mockRejectedValue(new Error("timed out"));
    await expect(control.stop("video", null)).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(TOTAL_MS);
    expect(stopStreamAtHost).toHaveBeenCalledTimes(4);
    expect(getLeftoverDeviceStreamsForTests()).toEqual({ video: "192.0.2.64", wifi: { video: PHONE } });
  });

  it("does not end the stream that the user has started since", async () => {
    const control = await startedOver("wifi");
    api.stopStream.mockRejectedValueOnce(new Error("timed out"));
    await expect(control.stop("video", null)).rejects.toThrow("timed out");
    stopStreamAtHost.mockReset();
    await control.start("video", PHONE);
    await vi.advanceTimersByTimeAsync(TOTAL_MS);
    expect(stopStreamAtHost).not.toHaveBeenCalled();
    expect(control.linkOf("video")).toBe("wifi");
  });

  it("is repeated for the link that a lost stream was left on", async () => {
    const control = await startedOver("wifi");
    saveStreamLinkMode("ethernet");
    api.stopStream.mockRejectedValueOnce(new Error("timed out"));
    stopStreamAtHost.mockReset().mockResolvedValue(undefined);
    await control.start("video", PHONE);
    await vi.advanceTimersByTimeAsync(TOTAL_MS);
    expect(stopStreamAtHost.mock.calls).toEqual([["192.0.2.64", "video", own("wifi")]]);
    expect(control.linkOf("video")).toBe("ethernet");
    expect(getLeftoverDeviceStreamsForTests()).toEqual({ video: "192.0.2.64", ethernet: { video: PHONE } });
  });

  it("is not sent for a stream that was never started", async () => {
    saveStreamLinkMode("wifi");
    api.listStreams.mockRejectedValue(new Error("timed out"));
    const { control } = setUp();
    await expect(control.start("video", PHONE)).rejects.toBeInstanceOf(WifiStreamError);
    await control.stop("video", null);
    expect(api.stopStream).not.toHaveBeenCalled();
  });
});

describe("a stream that this app left running", () => {
  const TOTAL_MS = 10 * 60_000;
  const OTHER = "192.0.2.99:11000";
  const cutCable = () => {
    api.startStream.mockRejectedValue(NO_ETHERNET);
    api.listStreams.mockResolvedValue([wifiStream(OTHER)]);
  };
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is still stopped after a restart that found the Wi-Fi stream in use", async () => {
    const { control, states } = setUp();
    await control.start("video", PHONE);
    cutCable();
    await expect(control.start("video", PHONE)).rejects.toBeInstanceOf(StreamInUseError);
    expect(states.at(-1)).toEqual({ link: null, heldBy: "192.0.2.99" });
    expect(getLeftoverDeviceStreamsForTests()).toMatchObject({ video: "192.0.2.64" });
    await control.stop("video", null);
    expect(api.stopStream.mock.calls).toEqual([["video"]]);
    expect(states.at(-1)?.heldBy).toBe("192.0.2.99");
    expect(getLeftoverDeviceStreamsForTests()).toEqual({});
  });

  it("is stopped on both links when the start on the other one got no answer", async () => {
    saveStreamLinkMode("wifi");
    const { control } = setUp();
    await control.start("video", PHONE);
    saveStreamLinkMode("ethernet");
    api.startStream.mockRejectedValue(new Error("timed out"));
    api.listStreams.mockResolvedValue([wifiStream(PHONE)]);
    await expect(control.start("video", PHONE)).rejects.toThrow("timed out");
    await control.stop("video", null);
    expect(api.stopStream.mock.calls).toEqual(expect.arrayContaining([["video"], ["video", { link: "wifi" }]]));
    expect(api.stopStream).toHaveBeenCalledTimes(2);
  });

  it.each(["ethernet", "wifi"] as const)("gets no stop on another C64 (%s)", async (link) => {
    saveStreamLinkMode(link);
    const { control } = setUp();
    await control.start("video", PHONE);
    api.stopStream.mockRejectedValue(new Error("timed out"));
    api.listStreams.mockResolvedValue([wifiStream(PHONE)]);
    await expect(control.stop("video", "192.0.2.64")).rejects.toThrow("timed out");
    api.stopStream.mockReset().mockResolvedValue({ errors: [] });
    api.getDeviceHost.mockReturnValue("192.0.2.70");
    api.startStream.mockRejectedValue(NO_ETHERNET);
    api.startWifiStream.mockRejectedValue(refusal(404, "no such command"));
    api.listStreams.mockResolvedValue([]);
    await control.start("video", PHONE).catch(() => undefined);
    await control.stop("video", null);
    expect(api.stopStream).not.toHaveBeenCalled();
    stopStreamAtHost.mockReset().mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(TOTAL_MS);
    expect(stopStreamAtHost.mock.calls.map(([host]) => host)).toEqual(["192.0.2.64"]);
  });

  it("does not take the link away from the stream of the next C64 when its stop succeeds at last", async () => {
    const { control, states } = setUp();
    await control.start("video", PHONE);
    api.stopStream.mockRejectedValueOnce(new Error("timed out"));
    await expect(control.stop("video", "192.0.2.64")).rejects.toThrow("timed out");
    api.getDeviceHost.mockReturnValue("192.0.2.70");
    await control.start("video", PHONE);
    stopStreamAtHost.mockReset().mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(TOTAL_MS);
    expect(stopStreamAtHost).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toEqual({ link: "ethernet", heldBy: null });
    expect(getLeftoverDeviceStreamsForTests()).toMatchObject({ video: "192.0.2.70" });
  });

  it("is stopped at its own C64 when the app has turned to another one", async () => {
    const { control } = setUp();
    await control.start("video", PHONE);
    api.getDeviceHost.mockReturnValue("192.0.2.70");
    await control.stop("video", null);
    expect(api.stopStream).not.toHaveBeenCalled();
    expect(stopStreamAtHost.mock.calls.map(([host]) => host)).toEqual(["192.0.2.64"]);
  });

  it("is stopped at its own C64 although a refused start has ended the repeated stops", async () => {
    const { control } = setUp();
    await control.start("video", PHONE);
    api.stopStream.mockRejectedValue(new Error("timed out"));
    await expect(control.stop("video", null)).rejects.toThrow("timed out");
    saveStreamLinkMode("ethernet");
    api.startStream.mockRejectedValue(NO_ETHERNET);
    await expect(control.start("video", PHONE)).rejects.toBe(NO_ETHERNET);
    api.getDeviceHost.mockReturnValue("192.0.2.70");
    stopStreamAtHost.mockReset().mockResolvedValue(undefined);
    await control.stop("video", null);
    expect(stopStreamAtHost.mock.calls.map(([host]) => host)).toEqual(["192.0.2.64"]);
  });

  it("is left to the client that has it now", async () => {
    const { control } = setUp();
    await control.start("video", PHONE);
    control.leaveToOtherClient("video");
    expect(getLeftoverDeviceStreamsForTests()).toEqual({});
    cutCable();
    await expect(control.start("video", PHONE)).rejects.toBeInstanceOf(StreamInUseError);
    await control.stop("video", null);
    expect(api.stopStream).not.toHaveBeenCalled();
    control.noteReclaimed("video");
    expect(getLeftoverDeviceStreamsForTests()).toMatchObject({ video: "192.0.2.64" });
    await control.stop("video", null);
    expect(api.stopStream.mock.calls).toEqual([["video"]]);
  });
});

describe("Automatic, when Ethernet brought no packet", () => {
  it("starts over Wi-Fi once without asking Ethernet first", async () => {
    const { control } = setUp();
    await control.start("video", PHONE);
    control.skipEthernet("video");
    await control.start("video", PHONE);
    expect(api.startStream).toHaveBeenCalledTimes(1);
    expect(api.stopStream.mock.calls).toEqual([["video"]]);
    expect(control.linkOf("video")).toBe("wifi");
    await control.start("video", PHONE);
    expect(control.linkOf("video")).toBe("ethernet");
  });

  it.each([
    ["has no Wi-Fi streams", refusal(404, "no such command")],
    ["is not on Wi-Fi", refusal(503, "WiFi link is down or has no IP address")],
  ])("asks Ethernet again when the C64 %s", async (_name, error) => {
    api.startWifiStream.mockRejectedValue(error);
    const { control } = setUp();
    control.skipEthernet("video");
    await control.start("video", PHONE);
    expect(control.linkOf("video")).toBe("ethernet");
  });

  it("does not take the stream of another receiver", async () => {
    api.listStreams.mockResolvedValue([wifiStream("192.0.2.99:11000")]);
    const { control } = setUp();
    control.skipEthernet("video");
    await expect(control.start("video", PHONE)).rejects.toBeInstanceOf(StreamInUseError);
    expect(api.startWifiStream).not.toHaveBeenCalled();
  });

  it.each(["another C64", "Ethernet only"])("has no say over %s", async (change) => {
    const { control } = setUp();
    control.skipEthernet("video");
    if (change === "Ethernet only") saveStreamLinkMode("ethernet");
    else api.getDeviceHost.mockReturnValue("192.0.2.70");
    await control.start("video", PHONE);
    expect(control.linkOf("video")).toBe("ethernet");
  });
});
