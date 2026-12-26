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
import { soundPackets, tone } from "./wifiStreamTestData";

const WIRED_SOUND_BYTES = 770;

const makeRouter = (name: "audio" | "video") => {
  const handlers = { onDatagram: vi.fn(), onFrame: vi.fn(), onPalette: vi.fn() };
  return { router: new StreamLinkRouter(name, handlers), handlers };
};

const sendSound = (router: StreamLinkRouter, blocks: number[]) =>
  blocks.forEach((block) => soundPackets(block, tone(block * 384, 384)).forEach((packet) => router.route(packet, 0)));

describe("StreamLinkRouter", () => {
  it.each(["video", "audio"] as const)("hands on the Ethernet packets of the %s stream unchanged", (name) => {
    const packet = new Uint8Array(780);
    const { router, handlers } = makeRouter(name);
    router.route(packet, 5);
    expect(handlers.onDatagram).toHaveBeenCalledWith(packet, 5);
    expect(router.soundStats).toBeNull();
  });

  it("unpacks sound as soon as it was told that the stream comes over Wi-Fi", async () => {
    const { router, handlers } = makeRouter("audio");
    await router.setLink("wifi");
    sendSound(router, [0]);
    expect(handlers.onDatagram).toHaveBeenCalledTimes(2);
    expect(handlers.onDatagram.mock.calls[0][0]).toHaveLength(WIRED_SOUND_BYTES);
    expect(router.soundStats).toEqual({ lostPackets: 0, filledPackets: 0, unknownFormat: null });
  });

  it("asks how long the output was silent before it fills a gap", async () => {
    const { router, handlers } = makeRouter("audio");
    await router.setLink("wifi");
    router.setSilenceProbe(() => 8);
    sendSound(router, [0, 1, 2, 4]);
    expect(handlers.onDatagram).toHaveBeenCalledTimes(8);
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
