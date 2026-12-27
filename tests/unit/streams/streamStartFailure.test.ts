/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import { AudioMirrorController } from "@/lib/streams/audioMirrorController";
import { VideoMirrorController } from "@/lib/streams/videoMirrorController";
import { describeReceiverOpenFailure, describeStreamStartFailure } from "@/lib/streams/streamStartFailure";
import { StreamInUseError, WifiStreamError, type WifiStreamRefusal } from "@/lib/streams/streamLinkErrors";
import type { StreamReceiver } from "@/lib/streams/streamReceiver";

const ETHERNET_MESSAGE =
  "The C64's Ethernet port is not connected. Connect a cable, or allow Wi-Fi in the Live View settings.";

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { c64uHttpStatus: status });

const forbiddenWords = /\b(HTTP|REST|FTP|Telnet|IP|host|socket|timeout|timed out|error|404|403|500|WebView)\b/i;

const receiver = (): StreamReceiver => ({
  destination: "239.0.1.65:11001",
  onDatagram: vi.fn(),
  onStateChange: vi.fn(),
  close: vi.fn(),
});

describe("describeStreamStartFailure", () => {
  it("says the Ethernet port is not connected when the device reports no operational network interface", async () => {
    expect(await describeStreamStartFailure(httpError(500), "audio")).toBe(ETHERNET_MESSAGE);
  });

  it("keeps the general message for any other refusal", async () => {
    expect(await describeStreamStartFailure(httpError(404), "video")).toBe(
      "Could not tell the device to start streaming video.",
    );
    expect(await describeStreamStartFailure(new Error("timeout"), "audio")).toBe(
      "Could not tell the device to start streaming audio.",
    );
    expect(await describeStreamStartFailure(null, "audio")).toBe("Could not tell the device to start streaming audio.");
  });
});

describe("describeStreamStartFailure for a stream over Wi-Fi", () => {
  const refusals: [WifiStreamRefusal, boolean, RegExp][] = [
    ["firmware", false, /Update the firmware, or use an Ethernet cable/],
    ["firmware", true, /no Ethernet connection.*update the firmware/],
    ["hardware", false, /cannot send Live View over Wi-Fi\. Use an Ethernet cable/],
    ["hardware", true, /no Ethernet connection.*Connect an Ethernet cable/],
    ["not-connected", false, /not on Wi-Fi/],
    ["not-connected", true, /neither an Ethernet nor a Wi-Fi connection/],
    ["unreachable", true, /both are on the same network/],
    ["no-address", false, /does not know its own address/],
    ["other", false, /Could not tell the C64 to send its picture over Wi-Fi/],
  ];

  it.each(refusals)("says what helps when the refusal is %s (no Ethernet: %s)", async (refusal, noEthernet, text) => {
    const message = await describeStreamStartFailure(new WifiStreamError(refusal, noEthernet, httpError(500)), "video");
    expect(message).toMatch(text);
    expect(message.match(forbiddenWords)).toBeNull();
  });

  it("names the device that has the stream", async () => {
    expect(await describeStreamStartFailure(new StreamInUseError("audio", "192.0.2.9", "wifi"), "audio")).toBe(
      "The C64 is sending its sound over Wi-Fi to another device (192.0.2.9), and it can send to only one at a time.",
    );
  });
});

describe("a stream start refused because the device has no Ethernet link", () => {
  it("is explained on the audio mirror", async () => {
    const controller = new AudioMirrorController({
      createReceiver: receiver,
      createPlayer: () =>
        ({ start: vi.fn(async () => true), playChunk: vi.fn(), stop: vi.fn(async () => {}) }) as never,
      startStream: vi.fn(async () => {
        throw httpError(500);
      }),
      stopStream: vi.fn(async () => ({ errors: [] })),
      onChange: vi.fn(),
    });

    await controller.start();

    expect(controller.getSnapshot()).toMatchObject({ state: "error", error: ETHERNET_MESSAGE });
  });

  it("is explained on the video mirror", async () => {
    const controller = new VideoMirrorController({
      createReceiver: receiver,
      renderFrame: vi.fn(),
      startStream: vi.fn(async () => {
        throw httpError(500);
      }),
      stopStream: vi.fn(async () => ({ errors: [] })),
      onChange: vi.fn(),
    });

    await controller.start();

    expect(controller.getSnapshot()).toMatchObject({ state: "error", error: ETHERNET_MESSAGE });
  });
});

describe("describeReceiverOpenFailure", () => {
  it.each(["audio", "video"] as const)(
    "explains the %s failure in plain words and never repeats the native text",
    (stream) => {
      const text = describeReceiverOpenFailure(stream);
      expect(text).toBe(
        `The app could not get ready to receive the ${stream} stream. Try again, or close and reopen the app.`,
      );
      expect(text).not.toMatch(forbiddenWords);
    },
  );
});
