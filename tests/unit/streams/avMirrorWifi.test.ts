/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Live View over Wi-Fi from the start request to the shown picture and the played sound: the session and its
 * controllers are real, and a socket hands them the packets of a Wi-Fi stream.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  startStream: vi.fn(),
  startWifiStream: vi.fn(),
  stopStream: vi.fn(),
  listStreams: vi.fn(),
  takeScreenshot: vi.fn(),
  getInfo: vi.fn(async () => ({})),
  getDeviceHost: () => "192.0.2.64",
}));
vi.mock("@/lib/c64api", () => ({ getC64API: () => api, C64API: class {} }));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn(), addErrorLog: vi.fn() }));
vi.mock("@/lib/connection/connectionManager", () => ({ getConnectionSnapshot: () => ({ state: "REAL_CONNECTED" }) }));
vi.mock("@/lib/streams/wifiStreamDestination", () => ({
  wifiStreamDestination: vi.fn(async (destination: string) => `192.0.2.20:${Number(destination.split(":")[1]) + 10}`),
}));

vi.mock("@/lib/screenshot/framePng", async (original) => ({
  ...(await original<object>()),
  frameToPngBlob: async () => new Blob(["png"]),
}));

import { saveStreamLinkMode } from "@/lib/config/streamLinkSettings";
import { takeC64Screenshot } from "@/lib/screenshot/c64Screenshot";
import { AvMirrorSession, FRESH_FRAME_MS } from "@/lib/streams/avMirrorSession";
import { DEVICE_VIC_PALETTE_ID, activeVicPalette, setActiveVicPalette } from "@/lib/streams/vicPalette";
import type { AudioMirrorPlayer } from "@/lib/streams/audioPlayer";
import { WebSocketStreamReceiver, type StreamReceiverOptions, type WebSocketLike } from "@/lib/streams/streamReceiver";
import { encodingOf, picturePackets, pictureVectors, soundPackets, tone } from "./wifiStreamTestData";

const refused = (status: number, message: string) =>
  Object.assign(new Error(message), {
    c64uHttpStatus: status,
    c64uFirmwareErrors: [message],
    c64uResponseBodyIsJson: true,
  });

const setUp = () => {
  const sockets: Partial<Record<"audio" | "video", WebSocketLike>> = {};
  const createReceiver = (options: StreamReceiverOptions) =>
    new WebSocketStreamReceiver({
      ...options,
      bridgeUrl: "ws://bridge:1",
      socketFactory: () => {
        const socket = {
          close: vi.fn(),
          // The bridge repeats the source that it lets through from now on.
          send: (text: string) => void socket.onmessage?.({ data: text }),
        } as unknown as WebSocketLike;
        return (sockets[options.name] = socket);
      },
    });
  const played: Uint8Array[] = [];
  const player = {
    start: async () => true,
    stop: async () => undefined,
    playChunk: (chunk: Uint8Array) => played.push(chunk),
    bufferedMs: 100,
    underrunCount: 0,
  };
  const session = new AvMirrorSession({
    createAudioReceiver: createReceiver,
    createVideoReceiver: createReceiver,
    createPlayer: () => player as unknown as AudioMirrorPlayer,
    schedulePresent: (present) => present(),
  });
  /** Opens the socket, and waits until the receiver has loaded what it needs for the stream. */
  const open = async (stream: "audio" | "video") => {
    sockets[stream]!.onopen?.();
    await vi.dynamicImportSettled();
  };
  const feed = (stream: "audio" | "video", packets: Uint8Array[]) =>
    packets.forEach((packet) => sockets[stream]!.onmessage?.({ data: packet }));
  return { session, open, feed, played };
};

const [picture] = pictureVectors();

/** What the C64 sends. */
let running: { stream: string; interface: string; source_ip: string; ip: string; encoding?: string }[] = [];
const give = (stream: string, link: "ethernet" | "wifi", ip: string) => {
  const source_ip = link === "wifi" ? "192.0.2.65" : "192.0.2.64";
  const others = running.filter((entry) => entry.stream !== stream || entry.interface !== link);
  running = [...others, { stream, interface: link, source_ip, ip, encoding: encodingOf(stream, link) }];
};
const startsOverEthernet = async (stream: string, ip: string) => give(stream, "ethernet", ip);

beforeEach(() => {
  localStorage.clear();
  api.startStream.mockReset().mockRejectedValue(refused(503, "Wired Ethernet link is down or has no IP address"));
  running = [];
  api.listStreams.mockReset().mockImplementation(async () => running);
  api.startWifiStream.mockReset().mockImplementation(async (stream: string, ip: string) => give(stream, "wifi", ip));
  api.stopStream.mockReset().mockImplementation(async (stream: string, options?: { link?: string }) => {
    running = running.filter((entry) => entry.stream !== stream || entry.interface !== (options?.link ?? "ethernet"));
  });
});

describe("Live View over Wi-Fi", () => {
  it("shows the picture of a C64 without Ethernet and says which link is in use", async () => {
    const { session, open, feed } = setUp();
    const frames: number[] = [];
    session.subscribeFrames((_frame, height) => frames.push(height));
    await session.startVideo();
    await open("video");
    feed("video", picturePackets(picture.code, { seq: 0, frame: 0, lines: 272 }));
    expect(frames).toEqual([272]);
    expect(session.getSnapshot()).toMatchObject({
      video: { state: "live", standard: "PAL" },
      links: { video: { link: "wifi", heldBy: null }, audio: { link: null } },
    });
    await session.stopVideo();
    expect(api.stopStream.mock.calls).toEqual([["video", { link: "wifi" }]]);
    expect(session.getSnapshot().links.video.link).toBeNull();
  });

  it("counts a picture lost over Wi-Fi once, and the next one as whole", async () => {
    const { session, open, feed } = setUp();
    await session.startVideo();
    await open("video");
    const big = pictureVectors().find(({ code }) => code.length > 1440)!.code;
    let seq = 0;
    for (const frame of [0, 1, 2]) {
      const packets = picturePackets(big, { seq, frame, lines: 272 });
      seq += packets.length;
      feed("video", frame === 1 ? packets.slice(1) : packets);
    }
    expect(session.getStatsSnapshot().live).toMatchObject({
      completeFrames: 2,
      partialConcealed: 0,
      repeatedFrames: 1,
      framesLost: 1,
      droppedPackets: 1,
    });
  });

  it("plays the sound and reports what was lost and filled", async () => {
    const { session, open, feed, played } = setUp();
    await session.startAudio();
    await open("audio");
    for (let block = 0; block < 60; block++) {
      if (block !== 30) feed("audio", soundPackets(block, tone(block * 384, 384)));
    }
    expect(played.length).toBeGreaterThan(0);
    expect(session.getStatsSnapshot().live).toMatchObject({ audioLostPackets: 2, audioConcealed: 2 });
  });

  it("says that a sound format is unknown and asks for an update", async () => {
    const { session, open, feed } = setUp();
    await session.startAudio();
    await open("audio");
    const [packet] = soundPackets(0, tone(0, 384));
    packet[2] |= 0x10;
    feed(
      "audio",
      [0, 1, 2].map((number) => Uint8Array.from([number, ...packet.subarray(1)])),
    );
    session.tick(1000);
    expect(session.getSnapshot().soundFormatNotice).toMatch(/Update the app/);
    feed("audio", soundPackets(3, tone(0, 384)));
    session.tick(1250);
    expect(session.getSnapshot().soundFormatNotice).toBeNull();
  });

  it("asks before it takes the stream from another device", async () => {
    give("video", "wifi", "192.0.2.99:11000");
    const { session, open } = setUp();
    await session.startVideo();
    expect(session.getSnapshot()).toMatchObject({
      video: { state: "error", error: expect.stringContaining("192.0.2.99") },
      links: { video: { heldBy: "192.0.2.99" } },
    });
    expect(api.startWifiStream).not.toHaveBeenCalled();
    await session.takeOver("video");
    await open("video");
    expect(session.getSnapshot()).toMatchObject({ video: { state: "live" }, links: { video: { heldBy: null } } });
  });

  it("leaves the stream alone that another device has taken, when Live View stops or pauses", async () => {
    const { session, open } = setUp();
    await session.startVideo();
    await open("video");
    give("video", "wifi", "192.0.2.99:11000");
    await session.stopAll();
    expect(api.stopStream).not.toHaveBeenCalled();
    expect(session.getSnapshot().video.state).toBe("off");
    await session.startVideo();
    expect(session.getSnapshot().links.video.heldBy).toBe("192.0.2.99");
    expect(api.startWifiStream).toHaveBeenCalledTimes(1);
  });

  const noAnswer = () => new Error("timed out");
  it.each([
    ["the list gets no answer", "list", noAnswer()],
    ["the list is refused", "list", refused(403, "Forbidden")],
    ["the start gets no answer", "start", noAnswer()],
    ["the password is wrong", "start", refused(403, "Forbidden")],
    ["the firmware has no such stream", "start", refused(404, "Could not read start_wifi")],
    ["the hardware has no such stream", "start", refused(501, "The FPGA has no WiFi stream block")],
    ["the Wi-Fi link is down", "start", refused(503, "WiFi link is down or has no IP address")],
    ["the phone is not found", "start", refused(404, "Network Host Resolve Error")],
    ["the start fails inside the C64", "start", refused(500, "Internal Error")],
  ])("sends few requests when %s, and tries Ethernet again at the next start", async (_name, step, error) => {
    vi.useFakeTimers();
    try {
      const { session } = setUp();
      (step === "list" ? api.listStreams : api.startWifiStream).mockRejectedValue(error);
      api.stopStream.mockRejectedValue(noAnswer());
      const starting = session.startVideo();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      await starting;
      expect(session.getSnapshot().video.state).toBe("error");
      expect(api.startStream).toHaveBeenCalledTimes(step === "list" ? 0 : 1);
      const requests = () =>
        [api.startWifiStream, api.stopStream, api.listStreams].reduce((sum, call) => sum + call.mock.calls.length, 0);
      expect(requests()).toBeLessThanOrEqual(16);
      const settled = requests();
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(requests()).toBe(settled);

      api.listStreams.mockReset().mockImplementation(async () => running);
      api.startStream.mockReset().mockImplementation(startsOverEthernet);
      const again = session.startVideo();
      await vi.advanceTimersByTimeAsync(1_000);
      await again;
      expect(session.getSnapshot().links.video.link).toBe("ethernet");
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves running streams to the link the user chooses", async () => {
    api.startStream.mockReset().mockImplementation(startsOverEthernet);
    const { session, open } = setUp();
    await session.startVideo();
    await open("video");
    expect(session.getSnapshot().links.video.link).toBe("ethernet");
    saveStreamLinkMode("ethernet");
    await session.applyLinkMode();
    expect(api.stopStream).not.toHaveBeenCalled();
    saveStreamLinkMode("wifi");
    await session.applyLinkMode();
    expect(api.stopStream.mock.calls).toEqual([["video", {}]]);
    expect(session.getSnapshot().links.video.link).toBe("wifi");
    expect(session.getSnapshot().links.audio.link).toBeNull();
  });

  it("starts only the Wi-Fi stream again whose options changed", async () => {
    const { session, open } = setUp();
    await session.startVideo();
    await open("video");
    await session.startAudio();
    await open("audio");
    api.startWifiStream.mockClear();
    await session.applyWifiOptions("audio");
    expect(api.startWifiStream.mock.calls.map(([stream]) => stream)).toEqual(["audio"]);
  });

  it("paints with the colors that come beside the picture while the app follows the C64", async () => {
    setActiveVicPalette(DEVICE_VIC_PALETTE_ID);
    localStorage.setItem("c64u_vic_palette", DEVICE_VIC_PALETTE_ID);
    const [ownBlack] = activeVicPalette().rgb;
    const { session, open, feed } = setUp();
    await session.startVideo();
    await open("video");
    const packet = new Uint8Array(60);
    packet.set([0, 0, 0, 0, 239, 0, 16, 0, 1, 24, 1, 0, 1, 2, 3]);
    feed("video", [packet]);
    expect(activeVicPalette().rgb[0]).toEqual([1, 2, 3]);
    await session.stopVideo();
    await session.startVideo();
    expect(activeVicPalette().rgb[0]).toEqual(ownBlack);
  });

  describe("when the C64 accepts an Ethernet stream that never arrives", () => {
    const LOSS_MS = 12_000;
    beforeEach(() => {
      vi.useFakeTimers();
      api.startStream.mockReset().mockImplementation(startsOverEthernet);
    });
    afterEach(() => vi.useRealTimers());
    const watch = async (stream: "audio" | "video") => {
      const made = setUp();
      await (stream === "video" ? made.session.startVideo() : made.session.startAudio());
      await made.open(stream);
      await vi.advanceTimersByTimeAsync(LOSS_MS);
      return made;
    };

    it.each(["video", "audio"] as const)("turns to Wi-Fi and ends the Ethernet stream (%s)", async (stream) => {
      const { session, open } = await watch(stream);
      expect(api.startWifiStream).toHaveBeenCalledTimes(1);
      expect(api.stopStream.mock.calls).toEqual([[stream, {}]]);
      await open(stream);
      expect(session.getSnapshot().links[stream].link).toBe("wifi");
    });

    it("asks before it takes the stream from another receiver", async () => {
      give("video", "wifi", "192.0.2.99:11000");
      const { session } = await watch("video");
      expect(api.startWifiStream).not.toHaveBeenCalled();
      expect(session.getSnapshot().links.video.heldBy).toBe("192.0.2.99");
      expect(api.stopStream.mock.calls).toEqual([["video", {}]]);
    });

    it("sends few requests when Wi-Fi is refused and Ethernet stays silent", async () => {
      api.startWifiStream.mockRejectedValue(refused(404, "Could not read start_wifi"));
      const { session, open } = await watch("video");
      for (let i = 0; i < 20; i++) {
        if (session.getSnapshot().video.state !== "error") await open("video");
        await vi.advanceTimersByTimeAsync(LOSS_MS);
      }
      expect(session.getSnapshot().video.state).toBe("error");
      expect(api.startWifiStream).toHaveBeenCalledTimes(1);
      expect(api.startStream).toHaveBeenCalledTimes(3);
    });

    it("stays on Ethernet when the user chose it", async () => {
      saveStreamLinkMode("ethernet");
      await watch("video");
      expect(api.startWifiStream).not.toHaveBeenCalled();
    });

    it("stays on Ethernet when packets arrived before the stream was lost", async () => {
      const { session, open, feed } = setUp();
      await session.startVideo();
      await open("video");
      feed("video", [new Uint8Array(780)]);
      await vi.advanceTimersByTimeAsync(LOSS_MS);
      expect(api.startStream).toHaveBeenCalledTimes(2);
      expect(api.startWifiStream).not.toHaveBeenCalled();
    });
  });
});

describe("a screenshot from the stream", () => {
  const PICTURE_MS = 500;
  beforeEach(() => {
    vi.useFakeTimers();
    saveStreamLinkMode("wifi");
    api.takeScreenshot.mockReset().mockRejectedValue(refused(503, "The screenshot did not complete in time"));
  });
  afterEach(() => vi.useRealTimers());

  const show = (made: ReturnType<typeof setUp>, frame: number) =>
    made.feed("video", picturePackets(picture.code, { seq: frame, frame, lines: 272 }));

  /** Takes a screenshot without waiting for it, because the packets have to come in between. */
  const take = async (made: ReturnType<typeof setUp>) => {
    const result = { done: false, error: null as string | null };
    void takeC64Screenshot(made.session).then(
      () => (result.done = true),
      (error: Error) => (result.error = error.message),
    );
    await vi.advanceTimersByTimeAsync(PICTURE_MS);
    return result;
  };

  it("does not show a picture from before the stream was lost", async () => {
    const made = setUp();
    await made.session.startVideo();
    await made.open("video");
    show(made, 0);
    api.startWifiStream.mockRejectedValue(refused(503, "WiFi link is down or has no IP address"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(made.session.getSnapshot().video.state).toBe("error");
    api.startWifiStream.mockImplementation(async (stream: string, ip: string) => give(stream, "wifi", ip));
    const result = await take(made);
    expect(result.done).toBe(false);
    await made.open("video");
    show(made, 7);
    await vi.advanceTimersByTimeAsync(PICTURE_MS);
    expect(result.done).toBe(true);
    // Watch was on, so the picture that has come back stays.
    expect(made.session.getSnapshot().video.state).toBe("live");
  });

  it("does not show an old picture of a stream that has just stalled", async () => {
    const made = setUp();
    await made.session.startVideo();
    await made.open("video");
    show(made, 0);
    await vi.advanceTimersByTimeAsync(FRESH_FRAME_MS + 1);
    const result = await take(made);
    expect(result.done).toBe(false);
    show(made, 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(result.done).toBe(true);
  });

  it("leaves Live View off after a refusal, also when the user changes a setting later", async () => {
    const made = setUp();
    give("video", "wifi", "192.0.2.99:11000");
    expect((await take(made)).error).toContain("192.0.2.99");
    expect(made.session.getSnapshot()).toMatchObject({ video: { state: "off", error: null } });
    running = [];
    api.startStream.mockReset().mockImplementation(startsOverEthernet);
    saveStreamLinkMode("auto");
    await made.session.applyLinkMode();
    expect(api.startStream).not.toHaveBeenCalled();
    expect(api.startWifiStream).not.toHaveBeenCalled();
  });

  it("does not show its stream as Live View, and ends it", async () => {
    const made = setUp();
    const states: string[] = [];
    made.session.subscribe((snapshot) => states.push(snapshot.video.state));
    const result = await take(made);
    await made.open("video");
    expect(made.session.videoLive).toBe(false);
    show(made, 0);
    await vi.advanceTimersByTimeAsync(PICTURE_MS);
    expect(result.done).toBe(true);
    expect(new Set(states)).toEqual(new Set(["off"]));
    expect(api.stopStream.mock.calls).toEqual([["video", { link: "wifi" }]]);
  });

  it("does not stop the picture that the user turned on meanwhile", async () => {
    const made = setUp();
    const result = await take(made);
    await made.open("video");
    await made.session.toggleVideo();
    expect(made.session.getSnapshot().video.state).toBe("live");
    show(made, 0);
    await vi.advanceTimersByTimeAsync(PICTURE_MS);
    expect(result.done).toBe(true);
    expect(made.session.getSnapshot().video.state).toBe("live");
    expect(api.startWifiStream).toHaveBeenCalledTimes(1);
    expect(api.stopStream).not.toHaveBeenCalled();
    await made.session.stopVideo();
    expect(api.stopStream).toHaveBeenCalledTimes(1);
  });
});
