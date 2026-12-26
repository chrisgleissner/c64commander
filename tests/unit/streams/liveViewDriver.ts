/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** Live View with real controllers and receivers, fed by the C64s of `simulatedC64.ts` while simulated time passes. */

import { vi } from "vitest";
import { AudioMirrorPlayer, type MinimalAudioContext } from "@/lib/streams/audioPlayer";
import { AvMirrorSession } from "@/lib/streams/avMirrorSession";
import { WebSocketStreamReceiver, type StreamReceiverOptions, type WebSocketLike } from "@/lib/streams/streamReceiver";
import { forgetStreamListsForTests } from "@/lib/streams/streamHolder";
import { PICTURE, TICK_MS, network, type Datagram, type Link, type Stream } from "./simulatedC64";

/** The ports of the bridge: one for each stream and link. */
export const PORTS: Record<Stream, Record<Link, number>> = {
  video: { ethernet: 11000, wifi: 11010 },
  audio: { ethernet: 11001, wifi: 11011 },
};
const STREAMS: Stream[] = ["audio", "video"];

/** Simulated time does not wait for a file, so what Live View loads on demand has to be there before. */
export const loadOnDemandModules = () =>
  Promise.all([
    import("@/lib/screenshot/c64Screenshot"),
    import("@/lib/streams/ethernetPacket"),
    import("@/lib/streams/wifiDatagramRouter"),
    import("@/lib/streams/wifiStreamFailure"),
    import("@/lib/streams/streamStartCheck"),
  ]);

/** An audio output that notes the loudest sample, in units of 16 bits. */
export const speaker = (heard: { chunks: number; peak: number }): MinimalAudioContext => {
  const startedAt = performance.now();
  return {
    get currentTime() {
      return (performance.now() - startedAt) / 1000;
    },
    destination: {} as AudioNode,
    createBuffer: (channels: number, length: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { getChannelData: (channel: number) => data[channel] } as unknown as AudioBuffer;
    },
    createBufferSource: () => {
      const source = {
        buffer: null as AudioBuffer | null,
        connect: () => undefined,
        start: () => {
          heard.chunks += 1;
          for (const channel of [0, 1]) {
            for (const sample of source.buffer!.getChannelData(channel)) {
              if (!(Math.abs(sample) * 32768 <= heard.peak)) heard.peak = Math.abs(sample) * 32768;
            }
          }
        },
      };
      return source as unknown as AudioBufferSourceNode;
    },
    close: async () => undefined,
    resume: async () => undefined,
  };
};

/** The bridge of the web server for one client, with the sender that the client has named. */
interface Bridge {
  socket: WebSocketLike;
  source: string | null;
  link: Link;
  isUnseen: boolean;
  refused: number;
}

export const createLiveView = () => {
  forgetStreamListsForTests();
  const bridges: Partial<Record<Stream, Bridge>> = {};
  const createReceiver = (options: StreamReceiverOptions) =>
    new WebSocketStreamReceiver({
      ...options,
      bridgeUrl: "ws://bridge:1",
      socketFactory: () => {
        const socket = {
          send: (text: string) => {
            Object.assign(bridge, { isUnseen: true, refused: 0 }, JSON.parse(text));
            socket.onmessage?.({ data: JSON.stringify({ source: bridge.source }) });
          },
          close: () => {
            if (bridges[options.name] === bridge) delete bridges[options.name];
          },
        } as unknown as WebSocketLike;
        const bridge: Bridge = { socket, source: null, link: "ethernet", isUnseen: true, refused: 0 };
        bridges[options.name] = bridge;
        setTimeout(() => socket.onopen?.({} as Event), 0);
        return socket;
      },
    });
  /** What came out of the speaker and the screen since {@link run} was called last. */
  const heard = { chunks: 0, peak: 0 };
  const seen = { pictures: 0, broken: 0 };
  const receive = (name: Stream, { sender, to, packet }: Datagram) => {
    const bridge = bridges[name];
    if (!bridge || Number(to.split(":")[1]) !== PORTS[name][bridge.link]) return;
    if (sender === bridge.source) bridge.isUnseen = false;
    else if (bridge.source !== null && !bridge.isUnseen) {
      bridge.refused += 1;
      if (bridge.refused === 100)
        bridge.socket.onmessage?.({ data: JSON.stringify({ refused: sender, packets: 100 }) });
      return;
    }
    bridge.socket.onmessage?.({ data: packet });
  };
  const session = new AvMirrorSession({
    createAudioReceiver: createReceiver,
    createVideoReceiver: createReceiver,
    createPlayer: () => new AudioMirrorPlayer(() => speaker(heard)),
    schedulePresent: (present) => present(),
  });
  session.subscribeFrames((frame) => {
    seen.pictures += 1;
    if (!PICTURE.every((byte, index) => frame[index] === byte)) seen.broken += 1;
  });

  const extra: [Stream, Datagram][] = [];
  /** Adds a packet to those that arrive when time passes next. */
  const deliver = (stream: Stream, datagram: Datagram) => void extra.push([stream, datagram]);

  /** Lets time pass, with the packets that the C64s send to this app in it. */
  const run = async (ms: number) => {
    Object.assign(heard, { chunks: 0, peak: 0 });
    Object.assign(seen, { pictures: 0, broken: 0 });
    for (const [stream, datagram] of extra.splice(0)) receive(stream, datagram);
    for (let at = 0; at < ms; at += TICK_MS) {
      for (const stream of STREAMS) {
        for (const device of network.devices.values()) {
          for (const datagram of device.tick(stream)) receive(stream, datagram);
        }
      }
      await vi.advanceTimersByTimeAsync(TICK_MS);
    }
  };
  return { session, run, heard, seen, deliver };
};
