/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import { StreamLinkRouter } from "@/lib/streams/streamLinkRouter";
import {
  ethernetSoundPacket,
  picturePackets,
  pictureVectors,
  soundPackets,
  tone,
  paddedWifiSound,
} from "./wifiStreamTestData";

const WIRED_SOUND_BYTES = 770;

const makeRouter = (name: "audio" | "video") => {
  const handlers = { onDatagram: vi.fn(), onFrame: vi.fn(), onPalette: vi.fn() };
  return { router: new StreamLinkRouter(name, handlers), handlers };
};

const sendSound = (router: StreamLinkRouter, blocks: number[]) =>
  blocks.forEach((block) => soundPackets(block, tone(block * 384, 384)).forEach((packet) => router.route(packet, 0)));

describe("StreamLinkRouter", () => {
  it.each([
    ["video", 780],
    ["audio", 770],
  ] as const)("hands on the Ethernet packets of the %s stream unchanged", async (name, length) => {
    const packet = new Uint8Array(length);
    const { router, handlers } = makeRouter(name);
    router.route(packet, 4);
    expect(handlers.onDatagram).not.toHaveBeenCalled();
    await router.setLink("ethernet");
    router.route(packet, 5);
    expect(handlers.onDatagram).toHaveBeenCalledWith(packet, 5);
    expect(router.soundStats).toBeNull();
  });

  it("leaves out sound that has not the form of its link", async () => {
    const { router, handlers } = makeRouter("audio");
    await router.setLink("ethernet");
    sendSound(router, [0, 1]);
    router.route(paddedWifiSound(2), 0);
    router.route(new Uint8Array(WIRED_SOUND_BYTES - 1), 0);
    expect(handlers.onDatagram).not.toHaveBeenCalled();
    await router.setLink("wifi");
    router.route(ethernetSoundPacket(3, [-20000, 20000]), 0);
    expect(handlers.onDatagram).not.toHaveBeenCalled();
    expect(router.soundStats).toBeNull();
    for (const seq of [2, 3, 4]) {
      const pcm = ethernetSoundPacket(seq, [-20_000, 20_000]);
      pcm[2] = 0x10; // This would signal an unknown encoding to the Wi-Fi decoder.
      router.route(pcm, 0);
    }
    expect(handlers.onDatagram).not.toHaveBeenCalled();
    [5, 6, 7].forEach((block) => router.route(paddedWifiSound(block), 0));
    expect(handlers.onDatagram).toHaveBeenCalledTimes(6);
  });

  it("leaves out pictures of the other link, whatever their length", async () => {
    const { router, handlers } = makeRouter("video");
    const ofWifi = new Uint8Array(780);
    ofWifi[10] = 2;
    await router.setLink("ethernet");
    router.route(ofWifi, 0);
    picturePackets(pictureVectors()[0].code, { seq: 0, frame: 0, lines: 272 }).forEach((p) => router.route(p, 0));
    expect(handlers.onDatagram).not.toHaveBeenCalled();
    await router.setLink("wifi");
    router.route(new Uint8Array(780), 0);
    expect(handlers.onDatagram).not.toHaveBeenCalled();
    expect(handlers.onFrame).not.toHaveBeenCalled();
  });

  it("unpacks sound as soon as it was told that the stream comes over Wi-Fi", async () => {
    const { router, handlers } = makeRouter("audio");
    await router.setLink("wifi");
    // Three numbers in a row prove a stream. The packets that waited for that are not lost.
    sendSound(router, [0, 1]);
    expect(handlers.onDatagram).not.toHaveBeenCalled();
    sendSound(router, [2]);
    expect(handlers.onDatagram).toHaveBeenCalledTimes(6);
    expect(handlers.onDatagram.mock.calls[0][0]).toHaveLength(WIRED_SOUND_BYTES);
    expect(router.soundStats).toEqual({ lostPackets: 0, filledPackets: 0, unknownFormat: null });
  });

  it("starts anew when the link changes", async () => {
    const { router, handlers } = makeRouter("audio");
    await router.setLink("wifi");
    sendSound(router, [5]);
    await router.setLink("ethernet");
    expect(router.soundStats).toBeNull();
    const wired = new Uint8Array(WIRED_SOUND_BYTES);
    router.route(wired, 1);
    expect(handlers.onDatagram).toHaveBeenLastCalledWith(wired, 1);
  });

  it("stays with Ethernet when the link changes back while the Wi-Fi code loads", async () => {
    const { router, handlers } = makeRouter("audio");
    const toWifi = router.setLink("wifi");
    await router.setLink("ethernet");
    await toWifi;
    const wired = new Uint8Array(WIRED_SOUND_BYTES);
    router.route(wired, 1);
    expect(handlers.onDatagram).toHaveBeenCalledWith(wired, 1);
  });

  it("makes no decoder after it was closed", async () => {
    const { router } = makeRouter("audio");
    const toWifi = router.setLink("wifi");
    router.close();
    await toWifi;
    await router.setLink("wifi");
    sendSound(router, [0]);
    expect(router.soundStats).toBeNull();
  });
});
