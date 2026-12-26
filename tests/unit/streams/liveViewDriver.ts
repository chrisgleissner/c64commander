/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** Live View with real controllers and receivers, fed by the C64s of `simulatedC64.ts` while simulated time passes. */

import { vi } from "vitest";
import type { AudioMirrorPlayer } from "@/lib/streams/audioPlayer";
import { AvMirrorSession } from "@/lib/streams/avMirrorSession";
import { WebSocketStreamReceiver, type StreamReceiverOptions, type WebSocketLike } from "@/lib/streams/streamReceiver";
import { PICTURE, TICK_MS, network, type Stream } from "./simulatedC64";

const STREAMS: Stream[] = ["audio", "video"];

/** Simulated time does not wait for a file, so what Live View loads on demand has to be there before. */
export const loadOnDemandModules = () =>
  Promise.all([
    import("@/lib/screenshot/c64Screenshot"),
    import("@/lib/streams/ethernetPacket"),
    import("@/lib/streams/wifiDatagramRouter"),
    import("@/lib/streams/wifiStreamFailure"),
    import("@/lib/streams/wifiStreamStart"),
  ]);

export const createLiveView = () => {
  const sockets: Partial<Record<Stream, WebSocketLike>> = {};
  const createReceiver = (options: StreamReceiverOptions) =>
    new WebSocketStreamReceiver({
      ...options,
      bridgeUrl: "ws://bridge:1",
      socketFactory: () => {
        const socket = { send: vi.fn(), close: () => delete sockets[options.name] } as unknown as WebSocketLike;
        sockets[options.name] = socket;
        setTimeout(() => socket.onopen?.({} as Event), 0);
        return socket;
      },
    });
  /** What came out of the speaker and the screen since {@link run} was called last. */
  const heard = { chunks: 0, peak: 0 };
  const seen = { pictures: 0, broken: 0 };
  const session = new AvMirrorSession({
    createAudioReceiver: createReceiver,
    createVideoReceiver: createReceiver,
    createPlayer: () =>
      ({
        start: async () => true,
        stop: async () => undefined,
        playChunk: (chunk: Uint8Array) => {
          heard.chunks += 1;
          const samples = new Int16Array(chunk.slice().buffer);
          for (const sample of samples) heard.peak = Math.max(heard.peak, Math.abs(sample));
        },
        bufferedMs: 100,
        underrunCount: 0,
      }) as unknown as AudioMirrorPlayer,
    schedulePresent: (present) => present(),
  });
  session.subscribeFrames((frame) => {
    seen.pictures += 1;
    if (!PICTURE.every((byte, index) => frame[index] === byte)) seen.broken += 1;
  });

  /** Lets time pass, with the packets that the C64s send to this app in it. */
  const run = async (ms: number) => {
    Object.assign(heard, { chunks: 0, peak: 0 });
    Object.assign(seen, { pictures: 0, broken: 0 });
    for (let at = 0; at < ms; at += TICK_MS) {
      for (const stream of STREAMS) {
        for (const device of network.devices.values()) {
          for (const packet of device.tick(stream)) sockets[stream]?.onmessage?.({ data: packet });
        }
      }
      await vi.advanceTimersByTimeAsync(TICK_MS);
    }
  };
  return { session, run, heard, seen };
};
