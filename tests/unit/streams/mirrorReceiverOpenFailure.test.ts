/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const addLogMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logging", () => ({ addLog: addLogMock }));

import { AudioMirrorController } from "@/lib/streams/audioMirrorController";
import { VideoMirrorController } from "@/lib/streams/videoMirrorController";
import type { StreamReceiver } from "@/lib/streams/streamReceiver";

const receiverThatCannotBind = (): StreamReceiver => ({
  destination: "239.0.1.64:11000",
  onDatagram: vi.fn(),
  onStateChange: vi.fn(),
  ready: vi.fn(async () => {
    throw new Error("bind failed: EADDRINUSE");
  }),
  close: vi.fn(),
});

const forbiddenWords = /\b(HTTP|REST|FTP|Telnet|IP|host|socket|timeout|timed out|error|404|403|500|WebView)\b/i;

const expectPlainMessageAndRawLog = (error: string | null | undefined, stream: "audio" | "video") => {
  expect(error).toBe(
    `The app could not get ready to receive the ${stream} stream. Try again, or close and reopen the app.`,
  );
  expect(error).not.toContain("EADDRINUSE");
  expect(error).not.toMatch(forbiddenWords);
  expect(addLogMock).toHaveBeenCalledWith(
    "warn",
    `${stream === "audio" ? "Audio" : "Video"} Mirror: receive socket failed`,
    { error: "bind failed: EADDRINUSE" },
  );
};

describe("a Live View receive socket the app cannot open", () => {
  beforeEach(() => addLogMock.mockClear());

  it("says the app could not get ready for video, in plain words, and logs the native cause", async () => {
    const startStream = vi.fn(async () => ({}));
    const controller = new VideoMirrorController({
      createReceiver: receiverThatCannotBind,
      startStream,
      stopStream: vi.fn(async () => ({})),
      onChange: vi.fn(),
    });

    await controller.start();

    const { state, error } = controller.getSnapshot();
    expect(state).toBe("error");
    expect(error).not.toMatch(/tell the device/);
    expectPlainMessageAndRawLog(error, "video");
    expect(startStream).not.toHaveBeenCalled();
  });

  it("says the app could not get ready for audio, in plain words, and logs the native cause", async () => {
    const startStream = vi.fn(async () => ({}));
    const controller = new AudioMirrorController({
      createReceiver: receiverThatCannotBind,
      createPlayer: () =>
        ({ start: vi.fn(async () => true), playChunk: vi.fn(), stop: vi.fn(async () => {}) }) as never,
      startStream,
      stopStream: vi.fn(async () => ({})),
      onChange: vi.fn(),
      networkBufferMs: 0,
    });

    await controller.start();

    const { state, error } = controller.getSnapshot();
    expect(state).toBe("error");
    expect(error).not.toMatch(/tell the device/);
    expectPlainMessageAndRawLog(error, "audio");
    expect(startStream).not.toHaveBeenCalled();
  });
});
