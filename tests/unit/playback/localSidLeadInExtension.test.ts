/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it, vi } from "vitest";

import { LocalSidEngine, type LocalSidWorkerLike } from "@/lib/playback/localSidEngine";
import type { LocalSidMainToWorker, LocalSidWorkerToMain } from "@/lib/playback/localSidWorkerProtocol";

vi.mock("@/lib/roms/romStore", () => ({
  loadStoredRoms: () => ({ kernal: new Uint8Array(8192), basic: new Uint8Array(8192) }),
  hasCompleteRomSet: () => true,
}));

const SAMPLE_RATE = 100;
const CHANNELS = 2;

class FakeWorker implements LocalSidWorkerLike {
  readonly sent: LocalSidMainToWorker[] = [];
  private handler: ((event: MessageEvent<LocalSidWorkerToMain>) => void) | null = null;
  postMessage(message: LocalSidMainToWorker): void {
    this.sent.push(message);
  }
  addEventListener(type: string, handler: unknown): void {
    if (type === "message") this.handler = handler as (event: MessageEvent<LocalSidWorkerToMain>) => void;
  }
  terminate(): void {}
  emit(message: LocalSidWorkerToMain): void {
    this.handler?.({ data: message } as MessageEvent<LocalSidWorkerToMain>);
  }
  prerenders() {
    return this.sent.filter((m) => m.type === "prerender") as Extract<LocalSidMainToWorker, { type: "prerender" }>[];
  }
}

/** An engine whose only worker traffic is lead-in warming, so its one worker is the warm thread. */
const makeWarmOnlyEngine = () => {
  const built: FakeWorker[] = [];
  const engine = new LocalSidEngine({
    workerFactory: () => {
      const worker = new FakeWorker();
      built.push(worker);
      return worker as unknown as LocalSidWorkerLike;
    },
  });
  return { engine, warmWorker: () => built[0]! };
};

/** Answer the warm thread's latest request with `seconds` of audio. */
const finishWarm = (worker: FakeWorker, seconds: number) => {
  const { id } = worker.prerenders().at(-1)!;
  worker.emit({
    type: "prerender-chunk",
    id,
    pcm: new Int16Array(SAMPLE_RATE * seconds * CHANNELS),
    sampleRate: SAMPLE_RATE,
    channels: CHANNELS,
    seconds,
  } as never);
  worker.emit({ type: "prerendered", id, sampleRate: SAMPLE_RATE, channels: CHANNELS, seconds } as never);
};

const cachedSeconds = (engine: LocalSidEngine, key: string) =>
  (engine as unknown as { renderCache: { coveredSeconds: (k: string) => number } }).renderCache.coveredSeconds(key) ||
  null;

describe("LocalSidEngine — extending a warmed lead-in", () => {
  it("renders a longer lead-in over a short one already cached, and keeps the longer one", () => {
    const { engine, warmWorker } = makeWarmOnlyEngine();
    engine.warmLeadIn("next", new ArrayBuffer(8), 0, 3);
    finishWarm(warmWorker(), 3);

    engine.warmLeadIn("next", new ArrayBuffer(8), 0, 15);

    expect(
      warmWorker()
        .prerenders()
        .map((m) => m.seconds),
    ).toEqual([3, 15]);
    finishWarm(warmWorker(), 15);
    expect(cachedSeconds(engine, "next")).toBe(15);
  });

  it("queues the longer lead-in behind the short one still rendering, rather than dropping it", () => {
    const { engine, warmWorker } = makeWarmOnlyEngine();
    engine.warmLeadIn("next", new ArrayBuffer(8), 0, 3);
    engine.warmLeadIn("previous", new ArrayBuffer(8), 0, 3);
    engine.warmLeadIn("next", new ArrayBuffer(8), 0, 15);
    engine.warmLeadIn("previous", new ArrayBuffer(8), 0, 15);

    finishWarm(warmWorker(), 3);
    finishWarm(warmWorker(), 3);
    finishWarm(warmWorker(), 15);

    expect(
      warmWorker()
        .prerenders()
        .map((m) => m.seconds),
    ).toEqual([3, 3, 15, 15]);
    expect(cachedSeconds(engine, "next")).toBe(15);
  });

  it("renders nothing for a lead-in no longer than the one already cached or rendering", () => {
    const { engine, warmWorker } = makeWarmOnlyEngine();
    engine.warmLeadIn("next", new ArrayBuffer(8), 0, 15);
    engine.warmLeadIn("next", new ArrayBuffer(8), 0, 3);
    finishWarm(warmWorker(), 15);
    engine.warmLeadIn("next", new ArrayBuffer(8), 0, 3);
    engine.warmLeadIn("next", new ArrayBuffer(8), 0, 15);

    expect(
      warmWorker()
        .prerenders()
        .map((m) => m.seconds),
    ).toEqual([15]);
    expect(cachedSeconds(engine, "next")).toBe(15);
  });

  it("does not replace a longer render that landed while a short lead-in was rendering", () => {
    const { engine, warmWorker } = makeWarmOnlyEngine();
    engine.warmLeadIn("next", new ArrayBuffer(8), 0, 3);
    (engine as unknown as { renderCache: { set: (key: string, tune: object) => void } }).renderCache.set("next", {
      renderer: "residfp",
      partial: false,
      pcm: new Int16Array(SAMPLE_RATE * 60 * CHANNELS),
      sampleRate: SAMPLE_RATE,
      channels: CHANNELS,
      durationSeconds: 60,
    });

    finishWarm(warmWorker(), 3);

    expect(cachedSeconds(engine, "next")).toBe(Number.POSITIVE_INFINITY);
  });

  it("drops the lead-ins of tunes that are no longer neighbours and starts the new ones at once", () => {
    const { engine, warmWorker } = makeWarmOnlyEngine();
    engine.warmLeadIn("old-next", new ArrayBuffer(8), 0, 15);
    engine.warmLeadIn("old-previous", new ArrayBuffer(8), 0, 15);

    engine.supersedeWarms(["new-next"]);
    engine.warmLeadIn("new-next", new ArrayBuffer(8), 0, 3);

    expect(
      warmWorker()
        .prerenders()
        .map((m) => m.seconds),
    ).toEqual([15, 3]);
    finishWarm(warmWorker(), 3);
    expect(warmWorker().prerenders()).toHaveLength(2);
    expect(cachedSeconds(engine, "new-next")).toBe(3);
    expect(cachedSeconds(engine, "old-next")).toBeNull();
  });

  it("keeps rendering a lead-in for a tune that is still a neighbour", () => {
    const { engine, warmWorker } = makeWarmOnlyEngine();
    engine.warmLeadIn("next", new ArrayBuffer(8), 0, 15);

    engine.supersedeWarms(["next", "previous"]);
    finishWarm(warmWorker(), 15);

    expect(warmWorker().prerenders()).toHaveLength(1);
    expect(cachedSeconds(engine, "next")).toBe(15);
  });
});
