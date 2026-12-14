/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { LocalSidEngine, type LocalSidAudioSink, type LocalSidWorkerLike } from "@/lib/playback/localSidEngine";
import type { LocalSidMainToWorker, LocalSidWorkerToMain } from "@/lib/playback/localSidWorkerProtocol";
import type { AudioScheduleSink, AudioScheduleSource } from "@/lib/playback/localSidChunkScheduler";
import { __resetPhoneAudioOwnership } from "@/lib/audio/phoneAudioOwnership";
import { savePlaybackCrossfadeMs, saveSidEmulationEngine } from "@/lib/config/appSettings";

const romState = vi.hoisted(() => ({ available: true }));

vi.mock("@/lib/roms/romStore", () => ({
  loadStoredRoms: () => (romState.available ? { kernal: new Uint8Array(8192), basic: new Uint8Array(8192) } : {}),
  // The engine now picks its emulation from whether the images are actually in hand, so the stub has
  // to answer that too — a mock that reports no ROMs would silently downgrade every test to SIDLite.
  hasCompleteRomSet: () => romState.available,
}));

/**
 * The engine's cached-seek path, end to end.
 *
 * The cache had a unit test for its own slice arithmetic, which is not the same
 * thing: what the pre-render actually buys is `seekTo` short-circuiting to the
 * buffer and `pump` draining it into the scheduler, with no worker round-trip.
 * None of that was covered, so a seek that silently fell back to re-rendering —
 * the exact regression the feature exists to prevent — would still have passed.
 */

const SAMPLE_RATE = 44100;
const CHANNELS = 2;

class FakeWorker implements LocalSidWorkerLike {
  readonly sent: LocalSidMainToWorker[] = [];
  terminated = false;
  private handler: ((event: MessageEvent<LocalSidWorkerToMain>) => void) | null = null;
  postMessage(message: LocalSidMainToWorker): void {
    this.sent.push(message);
  }
  addEventListener(type: "message" | "error" | "messageerror", handler: unknown): void {
    if (type === "message") this.handler = handler as (event: MessageEvent<LocalSidWorkerToMain>) => void;
  }
  terminate(): void {
    this.terminated = true;
  }
  emit(message: LocalSidWorkerToMain): void {
    this.handler?.({ data: message } as MessageEvent<LocalSidWorkerToMain>);
  }
  ofType<T extends LocalSidMainToWorker["type"]>(type: T) {
    return this.sent.filter((m) => m.type === type);
  }
}

class TestSource implements AudioScheduleSource {
  onended: (() => void) | null = null;
  start(): void {}
  stop(): void {}
}

/** Records every buffer the scheduler hands to Web Audio. */
const makeSink = () => {
  const written: Float32Array[] = [];
  let currentTime = 0;
  const sink: AudioScheduleSink = {
    get currentTime() {
      return currentTime;
    },
    get sampleRate() {
      return SAMPLE_RATE;
    },
    createBuffer: (channels: number, frames: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(frames));
      return {
        getChannelData: (c: number) => data[c]!,
        // Captured on creation so the assertions can read what was scheduled.
        __data: data,
      } as unknown as AudioBuffer;
    },
    createSource: (buffer: AudioBuffer) => {
      written.push((buffer as unknown as { __data: Float32Array[] }).__data[0]!);
      return new TestSource();
    },
  };
  return { sink, written, advance: (seconds: number) => (currentTime += seconds) };
};

describe("seeking inside a pre-rendered tune", () => {
  let worker: FakeWorker;
  let warmWorker: FakeWorker;
  let written: Float32Array[];

  const makeEngine = () => {
    worker = new FakeWorker();
    // A fresh worker per request. The engine now runs three: playback, the current tune's pre-render,
    // and a separate one for neighbour lead-ins so the two renders never compete. Handing all three
    // the same fake would have each overwrite the last one's message handler.
    let handedOut = 0;
    const factory = () => {
      handedOut += 1;
      if (handedOut === 1) return worker;
      warmWorker = new FakeWorker();
      return warmWorker;
    };
    const { sink, written: w } = makeSink();
    written = w;
    return new LocalSidEngine({
      workerFactory: factory,
      chunkSeconds: 0.5,
      targetBufferSeconds: 1.0,
      audioSinkFactory: (): LocalSidAudioSink => ({ sink, resume: vi.fn(), close: vi.fn() }),
    });
  };

  /** A rendered tune whose samples encode their own index, so slices are identifiable. */
  const renderedPcm = (seconds: number) => {
    const pcm = new Int16Array(SAMPLE_RATE * seconds * CHANNELS);
    for (let i = 0; i < pcm.length; i += 1) pcm[i] = (i % 30000) - 15000;
    return pcm;
  };

  const openAndCache = async (engine: LocalSidEngine, seconds = 4) => {
    const play = engine.play(new ArrayBuffer(8), 0, {});
    worker.emit({ type: "ready", moduleLoadMs: 1 });
    await Promise.resolve();
    worker.emit({ type: "opened", id: 1, sampleRate: SAMPLE_RATE, channels: CHANNELS, tuneInfo: {} } as never);
    await play;
    engine.prerender("tune#0", new ArrayBuffer(8), 0, seconds);
    const prerenderId = engine as unknown as { prerenderId: number };
    // PCM arrives as slices now, so the cache can grow while the render runs and a seek into the
    // part already rendered is instant.
    worker.emit({
      type: "prerender-chunk",
      id: prerenderId.prerenderId,
      pcm: renderedPcm(seconds),
      sampleRate: SAMPLE_RATE,
      channels: CHANNELS,
      seconds,
    } as never);
    worker.emit({
      type: "prerendered",
      id: prerenderId.prerenderId,
      sampleRate: SAMPLE_RATE,
      channels: CHANNELS,
      seconds,
    } as never);
  };

  /** Open a tune and warm only its opening — what `warmLeadIn` leaves behind. */
  const openAndWarm = async (engine: LocalSidEngine, seconds = 4, onEnded?: () => void) => {
    const play = engine.play(new ArrayBuffer(8), 0, onEnded ? { onEnded } : {}, "tune#0");
    worker.emit({ type: "ready", moduleLoadMs: 1 });
    await Promise.resolve();
    worker.emit({ type: "opened", id: 1, sampleRate: SAMPLE_RATE, channels: CHANNELS, tuneInfo: {} } as never);
    await play;
    engine.warmLeadIn("tune#0", new ArrayBuffer(8), 0, seconds);
    // Lead-ins render on their own thread with their own ids, so they cannot be mistaken for the
    // current tune's pre-render — or cancel it.
    const warmId = (engine as unknown as { warmId: number }).warmId;
    warmWorker.emit({
      type: "prerender-chunk",
      id: warmId,
      pcm: renderedPcm(seconds),
      sampleRate: SAMPLE_RATE,
      channels: CHANNELS,
      seconds,
    } as never);
    warmWorker.emit({
      type: "prerendered",
      id: warmId,
      sampleRate: SAMPLE_RATE,
      channels: CHANNELS,
      seconds,
    } as never);
  };

  beforeEach(() => {
    __resetPhoneAudioOwnership();
    localStorage.clear();
    romState.available = true;
  });

  it("does not start a cached BASIC intro after ROMs are revoked, even with a reused cache key", async () => {
    saveSidEmulationEngine("sidlite");
    const engine = makeEngine();
    await openAndWarm(engine);
    romState.available = false;
    const basic = new Uint8Array(0x7c);
    basic.set([0x52, 0x53, 0x49, 0x44, 0, 2]);
    basic[0x77] = 2;
    const before = written.length;
    const play = engine.play(basic.buffer, 0, {}, "tune#0");
    await Promise.resolve();
    await Promise.resolve();
    const opened = worker.ofType("open").at(-1)!;
    worker.emit({
      type: "opened",
      id: opened.id,
      romRequired: true,
      sampleRate: SAMPLE_RATE,
      channels: CHANNELS,
      tuneInfo: null,
    });
    expect((await play).romRequired).toBe(true);
    expect(written.length).toBe(before);
    expect(engine.isActive()).toBe(false);
    engine.dispose();
  });

  it("stops an optimistic cached intro when the renderer refuses the tune", async () => {
    const engine = makeEngine();
    await openAndWarm(engine);
    const play = engine.play(new ArrayBuffer(8), 0, {}, "tune#0");
    await Promise.resolve();
    await Promise.resolve();
    expect(written.length).toBeGreaterThan(0);
    const opened = worker.ofType("open").at(-1)!;
    worker.emit({
      type: "opened",
      id: opened.id,
      romRequired: true,
      sampleRate: SAMPLE_RATE,
      channels: CHANNELS,
      tuneInfo: null,
    });
    expect((await play).romRequired).toBe(true);
    expect(engine.isActive()).toBe(false);
    engine.dispose();
  });

  // A tune playing on the C64 is rendered here in case the network goes and it has to carry on on this phone.
  describe("rendering a tune that is playing on the C64", () => {
    const workers: FakeWorker[] = [];
    const makeTrackedEngine = () => {
      workers.length = 0;
      const { sink, written: w } = makeSink();
      written = w;
      return new LocalSidEngine({
        workerFactory: () => {
          const created = new FakeWorker();
          workers.push(created);
          return created;
        },
        chunkSeconds: 0.5,
        targetBufferSeconds: 1.0,
        audioSinkFactory: (): LocalSidAudioSink => ({ sink, resume: vi.fn(), close: vi.fn() }),
      });
    };

    it("starts the render before any tune has opened here, and a later open seeks inside it at once", async () => {
      const engine = makeTrackedEngine();
      engine.prerender("tune#0", new ArrayBuffer(8), 0, 30);
      const renderThread = workers[0]!;
      expect(renderThread.ofType("prerender")).toHaveLength(1);
      const prerenderId = (engine as unknown as { prerenderId: number }).prerenderId;
      renderThread.emit({
        type: "prerender-chunk",
        id: prerenderId,
        pcm: renderedPcm(30),
        sampleRate: SAMPLE_RATE,
        channels: CHANNELS,
        seconds: 30,
      } as never);

      const play = engine.play(new ArrayBuffer(8), 0, {}, "tune#0");
      const playback = workers[1]!;
      playback.emit({ type: "ready", moduleLoadMs: 1 });
      await Promise.resolve();
      playback.emit({ type: "opened", id: 1, sampleRate: SAMPLE_RATE, channels: CHANNELS, tuneInfo: {} } as never);
      await play;
      await engine.seekTo(20);

      expect(engine.getStats().positionSeconds).toBeCloseTo(20, 1);
      expect(written.length).toBeGreaterThan(0);
      // Past the 30 s rendered so far the tune follows the render that is still running. Sending the live
      // renderer there instead is a seek that re-renders the tune from the start, which the Pixel 4 took
      // long enough over for its acknowledgement to time out.
      expect(playback.ofType("seek")).toHaveLength(0);
      expect((engine as unknown as { followingPrerender: boolean }).followingPrerender).toBe(true);
    });

    // Chess II rendered 75 s before a tune on another device replaced its render; played again and carried on to
    // the phone, it handed off to the live renderer at 75 s: "lead-in hand-off was not acknowledged".
    it("renders a tune again whose earlier render was given up for another tune", () => {
      const engine = makeTrackedEngine();
      engine.prerender("tune#0", new ArrayBuffer(8), 0, 30);
      workers[0]!.emit({
        type: "prerender-chunk",
        id: (engine as unknown as { prerenderId: number }).prerenderId,
        pcm: renderedPcm(10),
        sampleRate: SAMPLE_RATE,
        channels: CHANNELS,
        seconds: 10,
      } as never);
      engine.prerender("other#0", new ArrayBuffer(8), 0, 30);

      engine.prerender("tune#0", new ArrayBuffer(8), 0, 30);

      expect(workers.flatMap((thread) => thread.ofType("prerender"))).toHaveLength(3);
      expect((engine as unknown as { prerenderKey: string | null }).prerenderKey).toBe("tune#0");
    });

    it("keeps a render that is already running for the same tune", async () => {
      const engine = makeEngine();
      const play = engine.play(new ArrayBuffer(8), 0, {}, "tune#0");
      worker.emit({ type: "ready", moduleLoadMs: 1 });
      await Promise.resolve();
      worker.emit({ type: "opened", id: 1, sampleRate: SAMPLE_RATE, channels: CHANNELS, tuneInfo: {} } as never);
      await play;
      engine.prerender("tune#0", new ArrayBuffer(8), 0, 30);
      const renderThread = warmWorker;

      engine.prerender("tune#0", new ArrayBuffer(8), 0, 30);

      expect(renderThread.terminated).toBe(false);
      expect(renderThread.ofType("prerender")).toHaveLength(1);
    });
  });

  it("serves a seek from the buffer instead of asking the worker to re-render", async () => {
    const engine = makeEngine();
    await openAndCache(engine);
    const seeksBefore = worker.ofType("seek").length;
    const rendersBefore = worker.ofType("render").length;

    await engine.seekTo(2);

    // The whole point: no engine round-trip. libsidplayfp cannot rewind, so a
    // worker seek here costs ~150 ms of CPU per second of audio replayed.
    expect(worker.ofType("seek")).toHaveLength(seeksBefore);
    expect(worker.ofType("render")).toHaveLength(rendersBefore);
    // And audio was actually queued, rather than the engine going quiet.
    expect(written.length).toBeGreaterThan(0);
  });

  it("reports the position it was asked for, not one read back from the engine", async () => {
    const engine = makeEngine();
    await openAndCache(engine);

    await engine.seekTo(2);

    expect(engine.getStats().positionSeconds).toBeCloseTo(2, 1);
  });

  it("ends the tune when a seek lands at its end, instead of going silent forever", async () => {
    // The cache is exhausted on the first pump, before anything is scheduled.
    // Waiting for chunks that will never exist left the engine silent, still
    // "active", and never firing onEnded.
    const onEnded = vi.fn();
    const engine = makeEngine();
    worker = new FakeWorker();
    const { sink } = makeSink();
    const e2 = new LocalSidEngine({
      workerFactory: () => worker,
      chunkSeconds: 0.5,
      targetBufferSeconds: 1.0,
      audioSinkFactory: (): LocalSidAudioSink => ({ sink, resume: vi.fn(), close: vi.fn() }),
    });
    const play = e2.play(new ArrayBuffer(8), 0, { onEnded });
    worker.emit({ type: "ready", moduleLoadMs: 1 });
    await Promise.resolve();
    worker.emit({ type: "opened", id: 1, sampleRate: SAMPLE_RATE, channels: CHANNELS, tuneInfo: {} } as never);
    await play;
    e2.prerender("tune#0", new ArrayBuffer(8), 0, 4);
    const e2Id = (e2 as unknown as { prerenderId: number }).prerenderId;
    worker.emit({
      type: "prerender-chunk",
      id: e2Id,
      pcm: renderedPcm(4),
      sampleRate: SAMPLE_RATE,
      channels: CHANNELS,
      seconds: 4,
    } as never);
    worker.emit({ type: "prerendered", id: e2Id, sampleRate: SAMPLE_RATE, channels: CHANNELS, seconds: 4 } as never);

    await e2.seekTo(4);

    expect(onEnded).toHaveBeenCalledTimes(1);
    void engine;
  });

  it("asks the worker for a seek past the end of a cached lead-in", async () => {
    // The regression that broke fast-forward, rewind and the progress bar all at once. A warmed track
    // only has its opening in memory, and the seek path treated any cache hit as the whole tune: the
    // cursor clamped to the end of the cached span, so every seek past it resumed from the seam
    // rather than where the listener asked.
    const engine = makeEngine();
    await openAndWarm(engine, 4);
    const seeksBefore = worker.ofType("seek").length;

    const seek = engine.seekTo(30);
    await Promise.resolve();
    const posted = worker.ofType("seek").at(-1) as { id: number; positionSeconds: number } | undefined;
    worker.emit({ type: "seeked", id: posted!.id } as never);
    await seek;

    expect(worker.ofType("seek").length).toBeGreaterThan(seeksBefore);
    expect(posted).toMatchObject({ positionSeconds: 30 });
  });

  it("caches a lead-in as a partial, so it is usable but never mistaken for the whole tune", async () => {
    const engine = makeEngine();
    await openAndWarm(engine, 4);

    expect(engine.debugState()).toMatchObject({ cachedTunes: 1 });
    // Marked partial: a seek past it must go to the worker, and running off its end must hand over to
    // live rendering rather than end the song.
    const cache = (engine as unknown as { renderCache: { get(k: string): { partial?: boolean } | undefined } })
      .renderCache;
    expect(cache.get("tune#0")).toMatchObject({ partial: true });
  });

  it("keeps playing past a lead-in instead of treating its end as the end of the tune", async () => {
    // Running out of cached PCM used to fire "ended". For a warmed track that would cut the song off
    // after a few seconds.
    const engine = makeEngine();
    const ended = vi.fn();
    await openAndWarm(engine, 4, ended);

    void engine.seekTo(3.9);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();

    expect(ended).not.toHaveBeenCalled();
    // And it asked the worker to continue from the seam rather than stopping.
    expect(worker.ofType("seek").length).toBeGreaterThan(0);
  });

  // The hand-off seek re-renders the tune from its start and the worker cannot be interrupted. Sent the
  // moment a two-minute lead-in began, it kept the worker busy for most of a minute, so a skip in that
  // time had to replace the worker and the next tune reached the speaker seconds late.
  it("sends the live renderer to a long lead-in's seam only when the lead-in is close to running out", async () => {
    const engine = makeEngine();
    await openAndWarm(engine, 120);
    await engine.seekTo(1);

    expect(worker.ofType("seek")).toHaveLength(0);

    const internals = engine as unknown as { cachedCursor: number; pump: () => void };
    internals.cachedCursor = 70 * SAMPLE_RATE * CHANNELS;
    internals.pump();

    expect(worker.ofType("seek")).toEqual([expect.objectContaining({ positionSeconds: 120 })]);
  });

  it("does not let warming a neighbour cancel the current tune's pre-render", async () => {
    // `prerender` abandons whatever it finds in flight, so warming the next track used to kill the
    // full pre-render of the one playing — and that pre-render is what makes seeking inside it
    // instant. Losing it sent every seek to the worker, which cannot rewind, so it re-rendered from
    // the start with audio gated shut: silence and thousands of underruns after every seek.
    const engine = makeEngine();
    const play = engine.play(new ArrayBuffer(8), 0, {}, "tune#0");
    worker.emit({ type: "ready", moduleLoadMs: 1 });
    await Promise.resolve();
    worker.emit({ type: "opened", id: 1, sampleRate: SAMPLE_RATE, channels: CHANNELS, tuneInfo: {} } as never);
    await play;

    engine.prerender("tune#0", new ArrayBuffer(8), 0, 30);
    const currentId = (engine as unknown as { prerenderId: number }).prerenderId;

    engine.warmLeadIn("next#0", new ArrayBuffer(8), 0, 4);

    // Still the same pre-render in flight — the neighbour waited its turn.
    expect((engine as unknown as { prerenderId: number }).prerenderId).toBe(currentId);

    // And it completes as a WHOLE tune, so seeking inside it stays instant.
    worker.emit({
      type: "prerender-chunk",
      id: currentId,
      pcm: renderedPcm(30),
      sampleRate: SAMPLE_RATE,
      channels: CHANNELS,
      seconds: 30,
    } as never);
    worker.emit({
      type: "prerendered",
      id: currentId,
      sampleRate: SAMPLE_RATE,
      channels: CHANNELS,
      seconds: 30,
    } as never);
    const seeksBefore = worker.ofType("seek").length;

    await engine.seekTo(20);

    expect(worker.ofType("seek")).toHaveLength(seeksBefore);
  });

  it("stops serving from the cache once playback is torn down", async () => {
    const engine = makeEngine();
    await openAndCache(engine);
    await engine.seekTo(1);

    engine.stopPlayback();

    // A stale cache cursor surviving a stop would let the next tune play the
    // previous one's audio.
    expect(engine.isActive()).toBe(false);
  });

  it("keeps the listener's volume across a crossfade", async () => {
    // `fadeIn` cancels whatever `setGain` scheduled, so a fade to a hardcoded 1
    // undid the level the listener had chosen: the volume control worked until
    // the next crossfade, then jumped back to full.
    const gains: number[] = [];
    const fades: Array<{ ms: number; to: number | undefined }> = [];
    worker = new FakeWorker();
    const { sink } = makeSink();
    const engine = new LocalSidEngine({
      workerFactory: () => worker,
      audioSinkFactory: (): LocalSidAudioSink => ({
        sink,
        resume: vi.fn(),
        close: vi.fn(),
        setGain: (value: number) => gains.push(value),
        fadeIn: (ms: number, to?: number) => fades.push({ ms, to }),
      }),
    });
    engine.setVolume(0.3);

    savePlaybackCrossfadeMs(600);
    const play = engine.play(new ArrayBuffer(8), 0, {}, undefined, undefined, "playlist-advance");
    worker.emit({ type: "ready", moduleLoadMs: 1 });
    await Promise.resolve();
    worker.emit({ type: "opened", id: 1, sampleRate: SAMPLE_RATE, channels: CHANNELS, tuneInfo: {} } as never);
    await play;

    expect(gains).toContain(0.3);
    expect(fades).toHaveLength(1);
    expect(fades[0]!.to).toBeCloseTo(0.3, 5);
  });

  it("does not report a failed pre-render as failed playback", async () => {
    // The pre-render runs on its own worker for a tune that is very likely
    // playing perfectly. Reporting its failure as a playback error told the
    // user, and the logs, that a working tune had failed.
    const onError = vi.fn();
    const engine = makeEngine();
    const play = engine.play(new ArrayBuffer(8), 0, { onError });
    worker.emit({ type: "ready", moduleLoadMs: 1 });
    await Promise.resolve();
    worker.emit({ type: "opened", id: 1, sampleRate: SAMPLE_RATE, channels: CHANNELS, tuneInfo: {} } as never);
    await play;

    worker.emit({ type: "error", id: 99, code: "prerender", message: "ROMs required" } as never);

    expect(onError).not.toHaveBeenCalled();
  });
});
