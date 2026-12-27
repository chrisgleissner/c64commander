/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it, vi } from "vitest";
import * as logging from "@/lib/logging";
import {
  AudioMirrorController,
  type AudioMirrorDeps,
  type AudioMirrorSnapshot,
} from "@/lib/streams/audioMirrorController";
import type { StreamReceiver, StreamConnectionState } from "@/lib/streams/streamReceiver";
import { getConnectionHelpState, resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";
import { AudioMirrorPlayer } from "@/lib/streams/audioPlayer";
import type { NativeAudioSink } from "@/lib/streams/audioNativeSink";
import {
  WebSocketStreamReceiver,
  UnsupportedStreamReceiver,
  createStreamReceiver,
  type WebSocketLike,
} from "@/lib/streams/streamReceiver";
import { ethernetSoundPacket } from "./wifiStreamTestData";

class FakeReceiver implements StreamReceiver {
  datagram: ((data: Uint8Array, arrivalMs: number) => void) | null = null;
  stateCb: ((s: StreamConnectionState) => void) | null = null;
  readonly destination = "198.51.100.5:11001";
  closed = false;
  private clock = 0;
  onDatagram(handler: (data: Uint8Array, arrivalMs: number) => void) {
    this.datagram = handler;
  }
  onStateChange(handler: (s: StreamConnectionState) => void) {
    this.stateCb = handler;
  }
  close() {
    this.closed = true;
  }
  emitState(s: StreamConnectionState) {
    this.stateCb?.(s);
  }
  emit(bytes: Uint8Array, arrivalMs: number = (this.clock += 4)) {
    this.datagram?.(bytes, arrivalMs);
  }
}

const fakePlayer = (ok = true) => {
  let chunks = 0;
  return {
    start: vi.fn(async () => ok),
    playChunk: vi.fn(() => {
      chunks += 1;
    }),
    stop: vi.fn(async () => {}),
    get scheduledChunks() {
      return chunks;
    },
  } as unknown as AudioMirrorPlayer;
};

const audioPacket = (seq: number) => ethernetSoundPacket(seq);

const fakeNativeSink = (opens = true, arrival?: { lostPackets: number }) => {
  let closed = false;
  // Option C: the sink has no JS write path — the native receive thread feeds the AudioTrack. JS only
  // opens it, polls stats for the governor, and closes it.
  const sink = {
    open: vi.fn(async () => opens),
    getStats: vi.fn(() => ({ bufferedMs: 30, underruns: 2, concealedMs: 12, arrival })),
    close: vi.fn(async () => {
      closed = true;
    }),
    get bufferCapacityMs() {
      return 40;
    },
  } as unknown as NativeAudioSink;
  return {
    sink,
    get closed() {
      return closed;
    },
  };
};

describe("AudioMirrorController", () => {
  /** Step the fake clock and the interval timers together, one watchdog check at a time. */
  const tickSeconds = async (seconds: number) => {
    for (let i = 0; i < seconds; i += 1) await vi.advanceTimersByTimeAsync(1000);
  };

  it("warns when the device refuses to stop its stream, which may still be multicasting", async () => {
    const log = vi.spyOn(logging, "addLog");
    const receiver = new FakeReceiver();
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createPlayer: () => fakePlayer(true),
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream: vi.fn(async () => {
        throw new Error("Device rejected the request");
      }),
      onChange: vi.fn(),
      networkBufferMs: 0,
    });
    try {
      await controller.start();
      await controller.stop();
      expect(log).toHaveBeenCalledWith(
        "warn",
        "Audio Mirror: device stream stop failed; the device may still be streaming",
        expect.objectContaining({ error: "Device rejected the request", stack: expect.any(String) }),
      );
    } finally {
      log.mockRestore();
    }
  });

  it("leaves a live stream alone when asked to abandon a reconnect that is not under way", async () => {
    const receiver = new FakeReceiver();
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createPlayer: () => fakePlayer(true),
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream: vi.fn(async () => ({ errors: [] })),
      onChange: vi.fn(),
      networkBufferMs: 0,
    });
    await controller.start();
    receiver.emitState("open");

    controller.abandonReconnect();

    expect(controller.getSnapshot().state).toBe("live");
    expect(controller.getSnapshot().error).toBeNull();
  });

  it("leaves a live stream alone when told another app has the audio", async () => {
    const receiver = new FakeReceiver();
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createPlayer: () => fakePlayer(true),
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream: vi.fn(async () => ({ errors: [] })),
      onChange: vi.fn(),
      networkBufferMs: 0,
    });
    await controller.start();
    receiver.emitState("open");

    controller.reportStreamingElsewhere();

    expect(controller.getSnapshot().state).toBe("live");
    expect(controller.getSnapshot().error).toBeNull();
  });

  it("says another app has the audio when its owner leaves a lost stream to that app", async () => {
    vi.useFakeTimers();
    try {
      const receiver = new FakeReceiver();
      const controller = new AudioMirrorController({
        createReceiver: () => receiver,
        createPlayer: () => fakePlayer(true),
        startStream: vi.fn(async () => ({ errors: [] })),
        stopStream: vi.fn(async () => ({ errors: [] })),
        onChange: vi.fn(),
        onStreamLost: () => false,
        networkBufferMs: 0,
      });
      await controller.start();
      receiver.emitState("open");
      await tickSeconds(10);

      controller.reportStreamingElsewhere();

      expect(controller.getSnapshot().state).toBe("error");
      expect(controller.getSnapshot().error).toBe(
        "The C64 is sending its sound to another app. Select Listen to take it back.",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  const loseAudio = async (stopStream: () => Promise<unknown>) => {
    const receiver = new FakeReceiver();
    const sink = fakeNativeSink(true);
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createNativeSink: () => sink.sink,
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream,
      onChange: vi.fn(),
      onStreamLost: () => false,
    });
    await controller.start();
    receiver.emitState("open");
    await tickSeconds(10);
    expect(controller.getSnapshot().state).toBe("error");
    return { controller, receiver, sink };
  };

  it("does not stop the device audio stream after leaving it to another app, but releases its own socket and sink", async () => {
    vi.useFakeTimers();
    try {
      const stopStream = vi.fn(async () => ({ errors: [] }));
      const { controller, receiver, sink } = await loseAudio(stopStream);
      controller.reportStreamingElsewhere();

      await controller.stop();

      expect(stopStream).not.toHaveBeenCalled();
      expect(receiver.closed).toBe(true);
      expect(sink.closed).toBe(true);
      expect(controller.getSnapshot().state).toBe("off");
    } finally {
      vi.useRealTimers();
    }
  });

  it("still stops the device audio stream after a loss it has not left to another app", async () => {
    vi.useFakeTimers();
    try {
      const stopStream = vi.fn(async () => ({ errors: [] }));
      const { controller } = await loseAudio(stopStream);

      await controller.stop();

      expect(stopStream).toHaveBeenCalledWith("audio");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops the device audio stream again once Listen takes it back from another app", async () => {
    vi.useFakeTimers();
    try {
      const stopStream = vi.fn(async () => ({ errors: [] }));
      const { controller } = await loseAudio(stopStream);
      controller.reportStreamingElsewhere();
      await controller.start();

      await controller.stop();

      expect(stopStream).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  const loseAudioViaPlayer = async (stopStream: () => Promise<unknown>, onStreamReclaimed = vi.fn()) => {
    const receiver = new FakeReceiver();
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createPlayer: () => fakePlayer(true),
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream,
      onChange: vi.fn(),
      onStreamLost: () => false,
      onStreamReclaimed,
      networkBufferMs: 0,
    });
    await controller.start();
    receiver.emitState("open");
    await tickSeconds(10);
    expect(controller.getSnapshot().state).toBe("error");
    return { controller, receiver, onStreamReclaimed };
  };

  it("takes the device audio stream back when packets arrive after it was left to another app, so Stop ends it", async () => {
    vi.useFakeTimers();
    try {
      const stopStream = vi.fn(async () => ({ errors: [] }));
      const { controller, receiver, onStreamReclaimed } = await loseAudioViaPlayer(stopStream);
      controller.reportStreamingElsewhere();
      expect(controller.getSnapshot().error).not.toBeNull();

      for (const number of [1, 2, 3]) receiver.emit(audioPacket(number));

      expect(controller.getSnapshot().state).toBe("live");
      expect(controller.getSnapshot().error).toBeNull();
      expect(onStreamReclaimed).toHaveBeenCalledTimes(1);
      await controller.stop();
      expect(stopStream).toHaveBeenCalledWith("audio");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a lost audio stream lost when packets arrive although it was not left to another app", async () => {
    vi.useFakeTimers();
    try {
      const { controller, receiver, onStreamReclaimed } = await loseAudioViaPlayer(vi.fn(async () => ({ errors: [] })));

      receiver.emit(audioPacket(1));

      expect(controller.getSnapshot().state).toBe("error");
      expect(onStreamReclaimed).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes the device audio stream back when the native sink counts packets again after it was left to another app", async () => {
    vi.useFakeTimers();
    try {
      const arrival = { packets: 100, lostPackets: 0 };
      const receiver = new FakeReceiver();
      const sink = fakeNativeSink(true, arrival);
      const stopStream = vi.fn(async () => ({ errors: [] }));
      const onStreamReclaimed = vi.fn();
      const controller = new AudioMirrorController({
        createReceiver: () => receiver,
        createNativeSink: () => sink.sink,
        startStream: vi.fn(async () => ({ errors: [] })),
        stopStream,
        onChange: vi.fn(),
        onStreamLost: () => false,
        onStreamReclaimed,
      });
      await controller.start();
      receiver.emitState("open");
      await tickSeconds(10);
      expect(controller.getSnapshot().state).toBe("error");
      controller.reportStreamingElsewhere();

      await tickSeconds(3);
      expect(controller.getSnapshot().state).toBe("error");
      arrival.packets += 50;
      await tickSeconds(1);

      expect(controller.getSnapshot().state).toBe("live");
      expect(onStreamReclaimed).toHaveBeenCalledTimes(1);
      await controller.stop();
      expect(stopStream).toHaveBeenCalledWith("audio");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops polling the native sink for returned packets when the audio is stopped", async () => {
    vi.useFakeTimers();
    try {
      const { controller } = await loseAudio(vi.fn(async () => ({ errors: [] })));
      controller.reportStreamingElsewhere();
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      await controller.stop();

      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends no device stop when the receive socket failed before any start was sent", async () => {
    const stopStream = vi.fn(async () => ({ errors: [] }));
    const startStream = vi.fn(async () => ({ errors: [] }));
    const receiver = new FakeReceiver();
    Object.assign(receiver, {
      ready: async () => {
        throw new Error("bind failed");
      },
    });
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createPlayer: () => fakePlayer(true),
      startStream,
      stopStream,
      onChange: vi.fn(),
    });

    await controller.start();

    expect(startStream).not.toHaveBeenCalled();
    expect(stopStream).not.toHaveBeenCalled();
    expect(controller.getSnapshot().state).toBe("error");
  });

  it("tells connection help the audio stopped arriving only once no restart follows, and clears it on stop", async () => {
    resetConnectionHelpStateForTests();
    vi.useFakeTimers();
    try {
      const receiver = new FakeReceiver();
      const controller = new AudioMirrorController({
        createReceiver: () => receiver,
        createPlayer: () => fakePlayer(true),
        startStream: vi.fn(async () => ({ errors: [] })),
        stopStream: vi.fn(async () => ({ errors: [] })),
        onChange: vi.fn(),
        onStreamLost: () => true,
        networkBufferMs: 0,
      });
      await controller.start();
      receiver.emitState("open");
      await tickSeconds(10);
      expect(getConnectionHelpState().streamStopped).toBe(false);

      controller.abandonReconnect();
      expect(getConnectionHelpState().streamStopped).toBe(true);

      await controller.stop();
      expect(getConnectionHelpState().streamStopped).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells connection help the audio stopped arriving when it goes silent with no restart", async () => {
    resetConnectionHelpStateForTests();
    vi.useFakeTimers();
    try {
      const receiver = new FakeReceiver();
      const controller = new AudioMirrorController({
        createReceiver: () => receiver,
        createPlayer: () => fakePlayer(true),
        startStream: vi.fn(async () => ({ errors: [] })),
        stopStream: vi.fn(async () => ({ errors: [] })),
        onChange: vi.fn(),
        onStreamLost: () => false,
        networkBufferMs: 0,
      });
      await controller.start();
      receiver.emitState("open");
      await tickSeconds(10);
      expect(controller.getSnapshot().error).toBe("The audio stream stopped arriving.");
      expect(getConnectionHelpState().streamStopped).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells its owner how long the audio had been live when it went silent, and shows the reconnecting state", async () => {
    vi.useFakeTimers();
    try {
      const receiver = new FakeReceiver();
      const onStreamLost = vi.fn(() => true);
      const controller = new AudioMirrorController({
        createReceiver: () => receiver,
        createPlayer: () => fakePlayer(true),
        startStream: vi.fn(async () => ({ errors: [] })),
        stopStream: vi.fn(async () => ({ errors: [] })),
        onChange: vi.fn(),
        onStreamLost,
        networkBufferMs: 0,
      });
      await controller.start();
      receiver.emitState("open");
      await tickSeconds(10);

      expect(onStreamLost).toHaveBeenCalledTimes(1);
      const liveForMs = (onStreamLost.mock.calls[0] as unknown as [number])[0];
      expect(liveForMs).toBeGreaterThanOrEqual(8000);
      expect(controller.getSnapshot().reconnecting).toBe(true);
      expect(controller.getSnapshot().error).toBe("Audio lost, reconnecting…");

      controller.abandonReconnect();
      expect(controller.getSnapshot().reconnecting).toBe(false);
      expect(controller.getSnapshot().error).toBe("The audio stream stopped arriving.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("calls the stream lost when audio stops arriving, instead of reading live forever", async () => {
    // Cutting the phone's Wi-Fi after the mirror is live leaves the bound multicast socket open with
    // no error and no close, so the receiver reports nothing and the control keeps reading "Listening".
    vi.useFakeTimers();
    try {
      const receiver = new FakeReceiver();
      const controller = new AudioMirrorController({
        createReceiver: () => receiver,
        createPlayer: () => fakePlayer(true),
        startStream: vi.fn(async () => ({ errors: [] })),
        stopStream: vi.fn(async () => ({ errors: [] })),
        onChange: vi.fn(),
        networkBufferMs: 0,
      });
      await controller.start();
      receiver.emitState("open");
      expect(controller.getSnapshot().state).toBe("live");

      for (let second = 0; second < 6; second += 1) {
        await tickSeconds(1);
        receiver.emit(audioPacket(second));
      }
      expect(controller.getSnapshot().state).toBe("live");

      await tickSeconds(10);

      expect(controller.getSnapshot().state).toBe("error");
      expect(controller.getSnapshot().error).toMatch(/stopped arriving/i);
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts the native socket's own packet tally, since those datagrams never reach JS", async () => {
    // On the shipping native path the plugin owns playback and stops emitting datagrams to JS, so a
    // watchdog stamped only from `onDatagram` would report every healthy native stream as lost.
    vi.useFakeTimers();
    try {
      const receiver = new FakeReceiver();
      const arrival = {
        packets: 0,
        meanGapMs: 4,
        maxGapMs: 8,
        gapsOver20ms: 0,
        gapsOver50ms: 0,
        maxClump: 1,
        lostPackets: 0,
      };
      const sink = {
        open: vi.fn(async () => true),
        getStats: vi.fn(() => ({ bufferedMs: 30, underruns: 0, concealedMs: 0, arrival })),
        close: vi.fn(async () => {}),
        get bufferCapacityMs() {
          return 40;
        },
      } as unknown as NativeAudioSink;
      const controller = new AudioMirrorController({
        createReceiver: () => receiver,
        createNativeSink: () => sink,
        startStream: vi.fn(async () => ({ errors: [] })),
        stopStream: vi.fn(async () => ({ errors: [] })),
        onChange: vi.fn(),
      });
      await controller.start();
      receiver.emitState("open");
      expect(controller.getSnapshot().state).toBe("live");

      // The plugin keeps receiving; no datagram crosses the bridge.
      for (let second = 0; second < 20; second += 1) {
        arrival.packets += 250;
        await tickSeconds(1);
      }
      expect(controller.getSnapshot().state).toBe("live");

      // The socket stops receiving: the tally stops moving.
      await tickSeconds(10);
      expect(controller.getSnapshot().state).toBe("error");
      expect(controller.getSnapshot().error).toMatch(/stopped arriving/i);
    } finally {
      vi.useRealTimers();
    }
  });

  it("connects, goes live, plays batched chunks and reports destination to the device", async () => {
    const receiver = new FakeReceiver();
    const player = fakePlayer(true);
    const startStream = vi.fn(async () => ({ errors: [] }));
    const snapshots: AudioMirrorSnapshot[] = [];
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createPlayer: () => player,
      startStream,
      stopStream: vi.fn(async () => ({ errors: [] })),
      onChange: (s) => snapshots.push(s),
      networkBufferMs: 0, // pass-through: isolate batching/chunk plumbing from jitter buffering
    });

    await controller.start();
    expect(startStream).toHaveBeenCalledWith("audio", "198.51.100.5:11001");
    receiver.emitState("open");
    expect(controller.getSnapshot().state).toBe("live");

    // 8 packets -> one batch flushed -> one chunk played
    for (let i = 0; i < 8; i += 1) receiver.emit(audioPacket(i));
    expect(player.playChunk).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().chunks).toBe(1);
  });

  it("lets no gap be filled from sound that was left out or came too late", async () => {
    const receiver = Object.assign(new FakeReceiver(), { forgetSound: vi.fn() });
    const player = fakePlayer(true);
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createPlayer: () => player,
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream: vi.fn(async () => ({ errors: [] })),
      onChange: () => undefined,
      networkBufferMs: 0,
    });
    await controller.start();
    receiver.emitState("open");
    vi.mocked(player.playChunk).mockReturnValue(true);
    for (let i = 0; i < 8; i += 1) receiver.emit(audioPacket(i));
    expect(receiver.forgetSound).not.toHaveBeenCalled();
    let state = 1;
    const noise = Array.from(
      { length: 384 },
      () => ((state = (Math.imul(state, 48271) + 11) & 0x7fffffff) % 60_000) - 30_000,
    );
    receiver.emit(ethernetSoundPacket(8, noise));
    expect(receiver.forgetSound).toHaveBeenCalledTimes(1);
    vi.mocked(player.playChunk).mockReturnValue(false);
    for (let i = 9; i < 17; i += 1) receiver.emit(audioPacket(i));
    expect(receiver.forgetSound).toHaveBeenCalledTimes(2);
  });

  it("uses the native sink (not WebAudio) when one is offered and opens; JS drives no playback", async () => {
    const receiver = new FakeReceiver();
    const native = fakeNativeSink(true);
    const player = fakePlayer(true);
    const analyzed: number[] = [];
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createPlayer: () => player,
      createNativeSink: () => native.sink,
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream: vi.fn(async () => ({ errors: [] })),
      onChange: vi.fn(),
      renderAudioForAnalysis: (samples) => analyzed.push(samples.length),
    });

    await controller.start();
    receiver.emitState("open");
    // The native plugin plays the audio; the WebAudio player is never created/used. Datagrams still
    // feed the A/V-sync analyzer, and JS tracks seq-gap loss for the health counter.
    for (let i = 0; i < 8; i += 1) receiver.emit(audioPacket(i));
    expect(player.start).not.toHaveBeenCalled();
    expect(player.playChunk).not.toHaveBeenCalled();
    expect(analyzed).toHaveLength(8); // analyzer still fed on the native path

    // The governor headroom signal comes from the native track, not the (absent) player.
    expect(controller.getSignals().audioBufferMs).toBe(30);
    expect(controller.getSignals().audioUnderruns).toBe(2);

    await controller.stop();
    expect(native.sink.close).toHaveBeenCalled();
  });

  it("reports the loss the NATIVE receiver measured, not the packets JS never sees", async () => {
    // The plugin stops emitting audio datagrams once it owns playback, so counting seq gaps from
    // those events yields zero on every shipping build — and "Dropped pkts" read 0 while Wi-Fi was
    // in fact losing about 3% of the audio to the video stream sharing the air. The native side
    // counts loss at the socket, which is the only place it can still be seen.
    const receiver = new FakeReceiver();
    const native = fakeNativeSink(true, { lostPackets: 137 });
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createNativeSink: () => native.sink,
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream: vi.fn(async () => ({ errors: [] })),
      onChange: vi.fn(),
    });
    await controller.start();
    receiver.emitState("open");
    // No datagrams reach JS at all, exactly as in production.
    expect(controller.getSignals().audioLostPackets).toBe(137);
    expect(controller.getSignals().audioConcealed).toBe(12);
    await controller.stop();
  });

  it("counts native audio seq-gap loss for the health counter", async () => {
    const receiver = new FakeReceiver();
    const native = fakeNativeSink(true);
    const snapshots: AudioMirrorSnapshot[] = [];
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createNativeSink: () => native.sink,
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream: vi.fn(async () => ({ errors: [] })),
      onChange: (s) => snapshots.push(s),
    });
    await controller.start();
    receiver.emitState("open");
    for (const number of [0, 1, 2]) receiver.emit(audioPacket(number));
    receiver.emit(audioPacket(5)); // gap: 3 and 4 lost
    expect(controller.getSignals().audioLostPackets).toBe(2);
    await controller.stop();
  });

  it("falls back to the WebAudio player when the native sink cannot open", async () => {
    const receiver = new FakeReceiver();
    const native = fakeNativeSink(false); // open() resolves false
    const player = fakePlayer(true);
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createPlayer: () => player,
      createNativeSink: () => native.sink,
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream: vi.fn(async () => ({ errors: [] })),
      onChange: vi.fn(),
      networkBufferMs: 0,
    });

    await controller.start();
    receiver.emitState("open");
    expect(player.start).toHaveBeenCalled();
    for (let i = 0; i < 8; i += 1) receiver.emit(audioPacket(i));
    expect(player.playChunk).toHaveBeenCalledTimes(1);
  });

  it("errors when audio playback is unavailable", async () => {
    const controller = new AudioMirrorController({
      createReceiver: () => new FakeReceiver(),
      createPlayer: () => fakePlayer(false),
      startStream: vi.fn(),
      stopStream: vi.fn(async () => ({ errors: [] })),
      onChange: vi.fn(),
    });
    await controller.start();
    expect(controller.getSnapshot().state).toBe("error");
  });

  it("stops the device stream and closes the receiver on stop", async () => {
    const receiver = new FakeReceiver();
    const player = fakePlayer(true);
    const stopStream = vi.fn(async () => ({ errors: [] }));
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createPlayer: () => player,
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream,
      onChange: vi.fn(),
    });
    await controller.start();
    await controller.stop();
    expect(stopStream).toHaveBeenCalledWith("audio");
    expect(receiver.closed).toBe(true);
    expect(player.stop).toHaveBeenCalled();
    expect(controller.getSnapshot().state).toBe("off");
  });

  it("enters error state when the device refuses to start streaming", async () => {
    const receiver = new FakeReceiver();
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createPlayer: () => fakePlayer(true),
      startStream: vi.fn(async () => {
        throw new Error("stream busy");
      }),
      stopStream: vi.fn(async () => ({ errors: [] })),
      onChange: vi.fn(),
    });
    await controller.start();
    expect(controller.getSnapshot().state).toBe("error");
  });

  it("reflects a receiver error while live", async () => {
    const receiver = new FakeReceiver();
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createPlayer: () => fakePlayer(true),
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream: vi.fn(async () => ({ errors: [] })),
      onChange: vi.fn(),
    });
    await controller.start();
    receiver.emitState("open");
    receiver.emitState("error");
    expect(controller.getSnapshot().state).toBe("error");
  });
});

class MockSocket implements WebSocketLike {
  binaryType = "";
  onopen: ((e?: unknown) => void) | null = null;
  onclose: ((e?: unknown) => void) | null = null;
  onerror: ((e?: unknown) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  closed = false;
  constructor(readonly url: string) {}
  close() {
    this.closed = true;
  }
}

describe("streamReceiver", () => {
  it("WebSocketStreamReceiver forwards datagrams and connection state", async () => {
    let socket: MockSocket | null = null;
    const receiver = new WebSocketStreamReceiver({
      name: "audio",
      bridgeUrl: "ws://host:8788",
      socketFactory: (url) => (socket = new MockSocket(url)),
    });
    expect(receiver.destination).toBe("239.0.1.65:11001");
    expect(socket!.url).toBe("ws://host:8788/streams/audio");

    const states: string[] = [];
    receiver.onStateChange((s) => states.push(s));
    expect(states).toEqual(["connecting"]);

    const received: Uint8Array[] = [];
    receiver.onDatagram((bytes) => received.push(bytes));
    socket!.onopen?.();
    expect(states).toContain("open");
    await receiver.setLink("ethernet");
    const packet = ethernetSoundPacket(1, [-20000, 3]);
    socket!.onmessage?.({ data: packet.slice().buffer });
    expect(received).toEqual([packet]);
    socket!.onerror?.();
    expect(states).toContain("error");

    receiver.close();
    expect(socket!.closed).toBe(true);
  });

  it("UnsupportedStreamReceiver reports error and no-ops", () => {
    const receiver = new UnsupportedStreamReceiver();
    const states: string[] = [];
    receiver.onStateChange((s) => states.push(s));
    expect(states).toEqual(["error"]);
    expect(receiver.destination).toBe("");
    receiver.close();
  });

  it("createStreamReceiver falls back to unsupported when the socket cannot open", () => {
    const receiver = createStreamReceiver({
      name: "video",
      socketFactory: () => {
        throw new Error("no socket");
      },
    });
    expect(receiver).toBeInstanceOf(UnsupportedStreamReceiver);
  });
});

/**
 * HARD27-019. The eviction is best-effort, and when it fails the mirror keeps working — the native
 * filter drops the foreign packets — so the only symptom left is rough audio the user cannot explain.
 * The card has to name the machine that would not stop.
 */
describe("AudioMirrorController foreign-sender notice", () => {
  const sinkWithSenders = (senders: string[]) =>
    ({
      open: vi.fn(async () => true),
      getStats: vi.fn(() => ({ bufferedMs: 30, underruns: 0, concealedMs: 0, arrival: undefined })),
      close: vi.fn(async () => {}),
      get bufferCapacityMs() {
        return 40;
      },
      get senders() {
        return senders;
      },
    }) as unknown as NativeAudioSink;

  const NOTICE_ONE =
    "Another Ultimate at 192.0.2.15 is also streaming into this group. Live View ignores it, but it shares your Wi-Fi.";

  it("names another machine streaming into the group but never asks it to stop", async () => {
    const stopStreamAt = vi.fn(async () => ({ errors: [] }));
    const isForeignSender = vi.fn(async () => true);
    const receiver = new FakeReceiver();
    const deps = {
      createReceiver: () => receiver,
      createNativeSink: () => sinkWithSenders(["198.51.100.7", "192.0.2.15"]),
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream: vi.fn(async () => ({ errors: [] })),
      expectedSenderHost: () => "198.51.100.7",
      isForeignSender,
      stopStreamAt,
      onChange: vi.fn(),
    };
    const controller = new AudioMirrorController(deps as AudioMirrorDeps);
    await controller.start();
    receiver.emitState("open");

    controller.getSignals();

    await vi.waitFor(() => expect(isForeignSender).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stopStreamAt).not.toHaveBeenCalled();
    expect(isForeignSender.mock.calls.map(([host]) => host)).toEqual(["192.0.2.15"]);
    expect(controller.getSnapshot().foreignSenderNotice).toBe(NOTICE_ONE);
    expect(controller.getSnapshot().error).toBeNull();
    expect(controller.getSnapshot().state).toBe("live");
  });

  it("does not name a sender whose identity could not be established", async () => {
    const receiver = new FakeReceiver();
    const isForeignSender = vi.fn(async () => false);
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createNativeSink: () => sinkWithSenders(["192.0.2.47", "198.51.100.13"]),
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream: vi.fn(async () => ({ errors: [] })),
      expectedSenderHost: () => "192.0.2.46",
      isForeignSender,
      onChange: vi.fn(),
    });
    await controller.start();
    receiver.emitState("open");

    controller.getSignals();

    await vi.waitFor(() => expect(isForeignSender).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.getSnapshot().foreignSenderNotice).toBeNull();
  });

  it("names only the uninvited machine when the selected device also streams from its other address", async () => {
    const receiver = new FakeReceiver();
    const ownOtherAddress = "192.0.2.47";
    const uninvited = "198.51.100.13";
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createNativeSink: () => sinkWithSenders([ownOtherAddress, uninvited]),
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream: vi.fn(async () => ({ errors: [] })),
      expectedSenderHost: () => "192.0.2.46",
      isForeignSender: async (host) => host === uninvited,
      onChange: vi.fn(),
    });
    await controller.start();
    receiver.emitState("open");

    controller.getSignals();

    await vi.waitFor(() => expect(controller.getSnapshot().foreignSenderNotice).toContain(uninvited));
    expect(controller.getSnapshot().foreignSenderNotice).not.toContain(ownOtherAddress);
  });

  it("names an uninvited machine again in a later Live View session", async () => {
    const receiver = new FakeReceiver();
    const isForeignSender = vi.fn(async () => true);
    const controller = new AudioMirrorController({
      createReceiver: () => receiver,
      createNativeSink: () => sinkWithSenders(["198.51.100.7", "192.0.2.15"]),
      startStream: vi.fn(async () => ({ errors: [] })),
      stopStream: vi.fn(async () => ({ errors: [] })),
      expectedSenderHost: () => "198.51.100.7",
      isForeignSender,
      onChange: vi.fn(),
    });
    await controller.start();
    receiver.emitState("open");
    controller.getSignals();
    await vi.waitFor(() => expect(controller.getSnapshot().foreignSenderNotice).toBe(NOTICE_ONE));
    await controller.stop();

    await controller.start();
    expect(controller.getSnapshot().foreignSenderNotice).toBeNull();
    receiver.emitState("open");
    controller.getSignals();

    await vi.waitFor(() => expect(controller.getSnapshot().foreignSenderNotice).toBe(NOTICE_ONE));
    expect(isForeignSender).toHaveBeenCalledTimes(2);
  });
});
