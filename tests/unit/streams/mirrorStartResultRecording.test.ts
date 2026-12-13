/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import {
  getConnectionHelpState,
  recordStreamStartResult,
  resetConnectionHelpStateForTests,
} from "@/lib/connection/connectionHelpState";
import { AudioMirrorController } from "@/lib/streams/audioMirrorController";
import { VideoMirrorController } from "@/lib/streams/videoMirrorController";
import type { StreamReceiver } from "@/lib/streams/streamReceiver";

const noCable = Object.assign(new Error("HTTP 500"), {
  c64uHttpStatus: 500,
  c64uResponseBodyIsJson: true,
  c64uFirmwareErrors: ["No Operational Network Interface"],
});

const receiver = (): StreamReceiver => ({
  destination: "239.0.1.64:11000",
  onDatagram: vi.fn(),
  onStateChange: vi.fn(),
  close: vi.fn(),
});

const audioController = (startStream: () => Promise<unknown>) =>
  new AudioMirrorController({
    createReceiver: receiver,
    createPlayer: () => ({ start: vi.fn(async () => true), playChunk: vi.fn(), stop: vi.fn(async () => {}) }) as never,
    startStream,
    stopStream: vi.fn(async () => ({})),
    onChange: vi.fn(),
    networkBufferMs: 0,
  });

const videoController = (startStream: () => Promise<unknown>) =>
  new VideoMirrorController({
    createReceiver: receiver,
    startStream,
    stopStream: vi.fn(async () => ({})),
    onChange: vi.fn(),
  });

const controllers = [
  ["audio", audioController],
  ["video", videoController],
] as const;

describe.each(controllers)("the %s mirror reports its stream start to connection help", (name, create) => {
  beforeEach(() => resetConnectionHelpStateForTests());

  it("records the error when the device refuses to start the stream", async () => {
    await create(async () => {
      throw noCable;
    }).start();

    expect(getConnectionHelpState().streamStartError).toBe(noCable);
  });

  it("clears its own earlier failure once its stream starts", async () => {
    recordStreamStartResult(name, noCable);

    await create(async () => ({})).start();

    expect(getConnectionHelpState().streamStartError).toBeUndefined();
  });
});

describe("the two mirrors keep separate stream start results", () => {
  beforeEach(() => resetConnectionHelpStateForTests());

  it("keeps the video failure when the audio stream then starts", async () => {
    await videoController(async () => {
      throw noCable;
    }).start();
    await audioController(async () => ({})).start();

    expect(getConnectionHelpState().streamStartError).toBe(noCable);
  });

  it("keeps the audio failure when the video stream then starts", async () => {
    await audioController(async () => {
      throw noCable;
    }).start();
    await videoController(async () => ({})).start();

    expect(getConnectionHelpState().streamStartError).toBe(noCable);
  });
});
