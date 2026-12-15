/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog } from "@/lib/logging";
import { effectiveSidEmulationEngine, resolveLocalSidModel, type SidEmulationEngine } from "@/lib/config/appSettings";
import { hasCompleteRomSet } from "@/lib/roms/romStore";
import { accurateEngineViable } from "./renderThroughput";
import { isSidRendererAvailable } from "./sidRenderer/sidRendererAvailability";
import type { CachedPcm } from "./sidRenderer/pcmPayload";

/**
 * The renderer a tune renders with. Live playback, the pre-render, the lead-in and the cache key all
 * take it from here, so cached audio is never spliced into live audio of another renderer.
 *
 * The listener's choice where this device has it. libSidplayEZ exists only on Android, so elsewhere
 * (or when its library did not load) a preference for it falls back to reSIDfp, which renders the
 * same notes in WASM. Either accurate renderer falls back to SIDLite on a device measured too slow
 * for it — not from libSidplayEZ to reSIDfp, which is the slower of the two. The stored preference
 * is never rewritten, so moving to a device that has the renderer brings it back.
 */
export const playbackSidEmulation = (): SidEmulationEngine => {
  const preferred = effectiveSidEmulationEngine(hasCompleteRomSet());
  const runnable: SidEmulationEngine = isSidRendererAvailable(preferred) ? preferred : "residfp";
  if (runnable === "sidlite") return runnable;
  return accurateEngineViable(runnable) ? runnable : "sidlite";
};

/**
 * The cache key for one rendered tune.
 *
 * Item and tune, because two tunes of one file are different music. The `tuneIndex` is the
 * zero-based index handed to the engine, not the one-based number shown to the listener, so the key
 * names the tune that was actually rendered rather than the one that was asked for — see
 * `sidTuneIndex`.
 *
 * Everything that changes what the render SOUNDS like belongs in the key, or the cache serves audio
 * produced under settings the listener has since moved away from — and a lead-in cached under the
 * old ones hands over to live rendering under the new ones part-way through a track.
 *
 * Three things do:
 *
 *  - the fallback SID chip, for a tune whose header does not name one;
 *  - the emulation itself. reSIDfp and SIDLite do not sound alike — that difference is the whole
 *    reason the accurate one is preferred — and which is in use follows a Settings control;
 *  - whether the C64 ROM images were available. This used to ride in on the emulation, because a
 *    missing set silently forced SIDLite; it no longer does, so it is named here in its own right.
 *    It still matters: a PSID that calls a KERNAL routine renders differently against the real
 *    images than against the minimal KERNAL libsidplayfp synthesizes, and the images can arrive
 *    part-way through a session, so a render made before they did must not be served after.
 *
 * Entries keyed to settings the listener has left are simply never read again and fall out of the
 * LRU window.
 */
export const buildRenderedTuneKey = (itemId: string, tuneIndex: number): string => {
  const romsAvailable = hasCompleteRomSet();
  return `${itemId}#${tuneIndex}@${resolveLocalSidModel()}/${playbackSidEmulation()}${romsAvailable ? "" : "/noroms"}`;
};

/**
 * A rolling cache of fully-rendered tunes, so seeking is instant.
 *
 * Seeking backwards is otherwise expensive: libsidplayfp cannot rewind, so the
 * engine reloads the tune and re-renders from the start to reach the target. On
 * a Pixel 4 that is roughly 150 ms of CPU per second of audio, i.e. ~20 s of
 * work to reach the two-minute mark. Once a tune has been rendered in full,
 * jumping anywhere inside it is a buffer offset.
 *
 * **This is expensive and the numbers matter.** Output is 48 kHz stereo 16-bit
 * = 192 KB per second, so a three-minute tune is ~35 MB. That is why the window
 * is three tunes (previous / current / next) rather than ten: ten would be a
 * third of a gigabyte. Even three is ~105 MB in the worst case, so the cache is
 * bounded by BYTES as well as by count and evicts the least-recently-used entry
 * when either limit is hit. A cache that silently grew to whatever the playlist
 * happened to contain would be an out-of-memory crash waiting for a long tune.
 */

export interface RenderedTune {
  /**
   * Interleaved stereo Int16 PCM for the whole tune: in JavaScript for the WASM renderers, in a
   * native buffer for libSidplayEZ. Either is sliced the same way.
   */
  pcm: CachedPcm;
  /**
   * The renderer that produced it. A key built before the native probe answered names reSIDfp on a
   * device that then plays libSidplayEZ, so the key alone cannot keep the two apart.
   */
  renderer: SidEmulationEngine;
  sampleRate: number;
  channels: number;
  /** Rendered length in seconds (pcm.length / channels / sampleRate). */
  durationSeconds: number;
  /**
   * True when this is only the opening of the tune, not the whole of it.
   *
   * A lead-in is cached for tracks the listener has not asked for yet — the next and the previous —
   * so that starting one does not have to out-render the speaker from a standing start. Playback must
   * hand over to live rendering when it runs out rather than treating the end of the buffer as the
   * end of the tune, which would cut the song off after a few seconds.
   */
  partial?: boolean;
}

/** previous / current / next — the window a listener can actually reach quickly. */
export const DEFAULT_MAX_TUNES = 3;

/**
 * Total PCM the cache may hold: one tune of the longest pre-rendered length (`MAX_PRERENDER_SECONDS`)
 * and room for lead-ins; past that the oldest is dropped. It matches the largest budget the native PCM
 * store keeps on the Java heap, so the cache never refers to a buffer the store has already dropped.
 */
export const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;

/**
 * The longest stretch of a tune that is pre-rendered. The native PCM store keeps it on the Java heap,
 * where 240 s of 48 kHz stereo is 46 MB and fits the smallest budget the store gives itself (48 MB).
 * A longer tune is cached as a lead-in and played on by the live renderer. Rendering a tune of twenty
 * minutes whole needed 230 MB and ended in an out-of-memory crash.
 */
export const MAX_PRERENDER_SECONDS = 240;

export const prerenderSecondsFor = (requestedSeconds: number): number =>
  Math.min(requestedSeconds, MAX_PRERENDER_SECONDS);

export class RenderedTuneCache {
  /** Insertion order is LRU order: re-reading a key moves it to the end. */
  private readonly entries = new Map<string, RenderedTune>();

  /** What is cached, oldest first. For diagnosis: a warm miss is nearly always a key mismatch. */
  keys(): string[] {
    return [...this.entries.keys()];
  }

  constructor(
    private readonly maxTunes: number = DEFAULT_MAX_TUNES,
    private readonly maxBytes: number = DEFAULT_MAX_BYTES,
    /**
     * Told about every entry the cache lets go of, so a native buffer can be given back. An entry
     * replaced by a grown version of the same buffer is not let go of.
     */
    private readonly onDrop: (tune: RenderedTune) => void = () => undefined,
    /** Audio of a renderer the listener has moved away from is let go of before anything they can still reach. */
    private readonly isStale: (tune: RenderedTune) => boolean = () => false,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    let total = 0;
    for (const entry of this.entries.values()) total += entry.pcm.byteLength;
    return total;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** How many seconds of `key` are cached, without marking it used: all of a whole render, the opening of a lead-in. */
  coveredSeconds(key: string): number {
    const entry = this.entries.get(key);
    if (!entry) return 0;
    return entry.partial ? entry.durationSeconds : Number.POSITIVE_INFINITY;
  }

  /** Fetch and mark as most-recently-used. */
  get(key: string): RenderedTune | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  set(key: string, tune: RenderedTune): void {
    const previous = this.entries.get(key);
    // A single tune larger than the whole budget is refused rather than
    // evicting everything else to make room for something that still will not
    // fit alongside anything.
    if (tune.pcm.byteLength > this.maxBytes) {
      addLog("debug", "Rendered tune too large to cache", {
        service: "local-sid",
        key,
        bytes: tune.pcm.byteLength,
        maxBytes: this.maxBytes,
      });
      this.onDrop(tune);
      return;
    }
    this.entries.delete(key);
    this.entries.set(key, tune);
    if (previous && !samePcmStorage(previous.pcm, tune.pcm)) this.onDrop(previous);
    this.evict();
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    this.entries.delete(key);
    if (entry) this.onDrop(entry);
  }

  clear(): void {
    const dropped = [...this.entries.values()];
    this.entries.clear();
    for (const entry of dropped) this.onDrop(entry);
  }

  /** Whether any entry holds this storage — the engine asks before releasing a native buffer. */
  holds(pcm: CachedPcm): boolean {
    for (const entry of this.entries.values()) if (samePcmStorage(entry.pcm, pcm)) return true;
    return false;
  }

  private evict(): void {
    while (this.entries.size > this.maxTunes || this.bytes > this.maxBytes) {
      const stale = [...this.entries].find(([, entry]) => this.isStale(entry));
      const victim = stale ? stale[0] : this.entries.keys().next().value;
      if (victim === undefined) return;
      const entry = this.entries.get(victim);
      this.entries.delete(victim);
      if (entry) this.onDrop(entry);
    }
  }
}

/** Whether two cache payloads are views of the same storage (one JS buffer, or one native buffer). */
export const samePcmStorage = (a: CachedPcm, b: CachedPcm): boolean => {
  if (a instanceof Int16Array || b instanceof Int16Array) {
    return a instanceof Int16Array && b instanceof Int16Array && a.buffer === b.buffer;
  }
  return a.bufferId === b.bufferId;
};
