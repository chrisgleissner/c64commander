/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import { parseAudioPacket, bytesToInt16LE } from "@/lib/streams/audioStream";
import { WifiDatagramRouter } from "@/lib/streams/wifiDatagramRouter";
import { WifiPictureDecoder } from "@/lib/streams/wifiPictureDecoder";
import { WifiPictureStream, type PictureWorker } from "@/lib/streams/wifiPictureStream";
import { addLog } from "@/lib/logging";
import { colourNumbers, picturePackets, pictureVectors, soundPackets, tone } from "./wifiStreamTestData";

const WIRED_SOUND_BYTES = 770;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const [vector, other] = pictureVectors().filter(({ code }) => code.length > 200);

const makeRouter = (name: "audio" | "video") => {
  const handlers = { onDatagram: vi.fn(), onFrame: vi.fn(), onPalette: vi.fn() };
  return { router: new WifiDatagramRouter(name, handlers), handlers };
};

afterEach(() => vi.unstubAllGlobals());

describe("WifiDatagramRouter", () => {
  it("hands on Ethernet packets of both streams unchanged", () => {
    const packet = new Uint8Array(780);
    for (const name of ["video", "audio"] as const) {
      const { router, handlers } = makeRouter(name);
      router.route(packet, 5);
      expect(handlers.onDatagram).toHaveBeenCalledWith(packet, 5);
      expect(router.soundStats).toBeNull();
    }
  });

  it("turns the packets of a Wi-Fi picture into one whole frame", () => {
    const { router, handlers } = makeRouter("video");
    picturePackets(vector.code, { seq: 7, frame: 3, lines: 272 }).forEach((packet, index) =>
      router.route(packet, 100 + index),
    );
    expect(handlers.onDatagram).not.toHaveBeenCalled();
    expect(handlers.onFrame).toHaveBeenCalledTimes(1);
    const [frame, height, arrivalMs, dropped, lost] = handlers.onFrame.mock.calls[0];
    expect(sha256(colourNumbers(frame))).toBe(vector.sha256);
    expect([height, arrivalMs, dropped, lost]).toEqual([272, 100, 0, 0]);
    router.close();
  });

  it("reports the colours that come beside the picture", () => {
    const packet = new Uint8Array(12 + 48);
    packet.set([0, 0, 0, 0, 239, 0, 16, 0, 1, 24, 1, 0]);
    packet.set(
      Array.from({ length: 48 }, (_, index) => index * 5),
      12,
    );
    const { router, handlers } = makeRouter("video");
    router.route(packet, 0);
    expect(handlers.onPalette).toHaveBeenCalledTimes(1);
    expect([...handlers.onPalette.mock.calls[0][0]]).toEqual([...packet.subarray(12)]);
  });

  it("cuts Wi-Fi sound into numbered packets of 4 ms and dates them back", () => {
    const { router, handlers } = makeRouter("audio");
    router.setLink("wifi");
    const sound = tone(0, 1152);
    for (let block = 0; block < 3; block++) {
      const packets = soundPackets(block, sound.subarray(block * 768, (block + 1) * 768), { mono: false });
      packets.forEach((packet) => router.route(packet, 100 + 8 * block));
    }
    const parts = handlers.onDatagram.mock.calls.map(([packet, arrivalMs]) => {
      expect(packet).toHaveLength(WIRED_SOUND_BYTES);
      return { ...parseAudioPacket(packet)!, arrivalMs };
    });
    expect(parts.map(({ seq }) => seq)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(parts.slice(0, 2).map(({ arrivalMs }) => arrivalMs)).toEqual([96, 100]);
    expect(parts.flatMap(({ body }) => [...bytesToInt16LE(body)])).toEqual([...sound]);
    expect(router.soundStats).toEqual({ lostPackets: 0, filledPackets: 0, unknownFormat: null });
  });

  it("counts lost Wi-Fi sound in units of 4 ms and fills it", () => {
    const { router, handlers } = makeRouter("audio");
    router.setLink("wifi");
    const sound = tone(0, 1920);
    for (const block of [0, 1, 2, 4]) {
      soundPackets(block, sound.subarray(block * 768, (block + 1) * 768)).forEach((packet) => router.route(packet, 0));
    }
    expect(handlers.onDatagram).toHaveBeenCalledTimes(10);
    expect(router.soundStats).toEqual({ lostPackets: 2, filledPackets: 2, unknownFormat: null });
  });

  it("does not fill what was already heard as silence", () => {
    const { router, handlers } = makeRouter("audio");
    router.setLink("wifi");
    router.setSilenceProbe(() => 8);
    for (const block of [0, 1, 2, 4]) {
      soundPackets(block, tone(block * 384, 384)).forEach((packet) => router.route(packet, 0));
    }
    expect(handlers.onDatagram).toHaveBeenCalledTimes(8);
    expect(router.soundStats?.lostPackets).toBe(2);
  });

  it("starts anew when the link changes", () => {
    const { router, handlers } = makeRouter("audio");
    router.setLink("wifi");
    soundPackets(5, tone(0, 384)).forEach((packet) => router.route(packet, 0));
    router.setLink("ethernet");
    expect(router.soundStats).toBeNull();
    const wired = new Uint8Array(WIRED_SOUND_BYTES);
    router.route(wired, 1);
    expect(handlers.onDatagram).toHaveBeenLastCalledWith(wired, 1);
  });
});

describe("WifiPictureStream", () => {
  class FakeWorker implements PictureWorker {
    onmessage: PictureWorker["onmessage"] = null;
    onerror: PictureWorker["onerror"] = null;
    readonly jobs: Uint8Array[] = [];
    readonly terminate = vi.fn();
    private readonly decoder = new WifiPictureDecoder();
    postMessage(message: Uint8Array): void {
      this.jobs.push(message);
    }
    finish(): void {
      this.onmessage?.({ data: this.decoder.decode(this.jobs.shift()!) });
    }
  }

  const send = (stream: WifiPictureStream, code: Uint8Array, frame: number, seq: number) => {
    const packets = picturePackets(code, { seq, frame, lines: 272 });
    packets.forEach((packet) => stream.ingest(packet, frame));
    return seq + packets.length;
  };

  it("lets only the newest picture wait for a busy worker", () => {
    const worker = new FakeWorker();
    const onPicture = vi.fn();
    const stream = new WifiPictureStream(onPicture, () => worker);
    let seq = 0;
    seq = send(stream, vector.code, 1, seq);
    seq = send(stream, vector.code, 2, seq);
    send(stream, other.code, 3, seq);
    expect(worker.jobs).toHaveLength(1);
    worker.finish();
    worker.finish();
    expect(onPicture.mock.calls.map(([, , arrivalMs]) => arrivalMs)).toEqual([1, 3]);
    expect(onPicture.mock.calls.map(([frame]) => sha256(colourNumbers(frame)))).toEqual([vector.sha256, other.sha256]);
    expect(stream.skipped).toBe(1);
    expect(onPicture.mock.calls[1][4]).toBe(0);
  });

  it("goes on without a worker when the worker fails", () => {
    const worker = new FakeWorker();
    const onPicture = vi.fn();
    const stream = new WifiPictureStream(onPicture, () => worker);
    const seq = send(stream, vector.code, 1, 0);
    worker.onerror?.({ message: "blocked" });
    expect(worker.terminate).toHaveBeenCalled();
    send(stream, other.code, 2, seq);
    expect(onPicture).toHaveBeenCalledTimes(1);
    expect(addLog).toHaveBeenCalledWith("warn", expect.stringContaining("worker failed"), expect.anything());
  });

  it("decodes without a worker where none can be made", () => {
    const onPicture = vi.fn();
    const stream = new WifiPictureStream(onPicture, () => {
      throw new Error("not allowed");
    });
    send(stream, vector.code, 1, 0);
    expect(onPicture).toHaveBeenCalledTimes(1);
  });

  it("shows nothing after it was closed", () => {
    const worker = new FakeWorker();
    const onPicture = vi.fn();
    const stream = new WifiPictureStream(onPicture, () => worker);
    send(stream, vector.code, 1, 0);
    stream.close();
    worker.finish();
    expect(onPicture).not.toHaveBeenCalled();
  });
});
