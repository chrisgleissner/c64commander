/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Content Explorer capability D — WebAudio player for the mirrored device audio.
 *
 * Schedules de-interleaved stereo chunks back-to-back with an ~80 ms lead-in for
 * gapless playback. A chunk that comes too late gives up the part that should have been
 * heard already, so lost and late packets do not add to the delay. The AudioContext is injected so the scheduling can be unit
 * tested without a real audio device.
 */

import { addLog } from "@/lib/logging";
import { AUDIO_SAMPLE_RATE, deinterleaveStereo } from "./audioStream";

export const AUDIO_LEAD_IN_SECONDS = 0.08;

/** Sound that starts within a chunk fades in over this many frames (1 ms), so that it does not click. */
const FADE_IN_FRAMES = 48;

/** Minimal structural subset of AudioContext this player relies on. */
export interface MinimalAudioContext {
  readonly currentTime: number;
  readonly destination: AudioNode;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer;
  createBufferSource(): AudioBufferSourceNode;
  resume?(): Promise<void>;
  close?(): Promise<void>;
}

export type AudioContextFactory = () => MinimalAudioContext;

const defaultFactory: AudioContextFactory = () => {
  const Ctor =
    (globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext })
      .AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) throw new Error("WebAudio is not available in this environment.");
  return new Ctor();
};

const fadeIn = (channels: Float32Array[], from: number): void => {
  for (const samples of channels) {
    for (let i = 0; i < FADE_IN_FRAMES && from + i < samples.length; i++) samples[from + i] *= i / FADE_IN_FRAMES;
  }
};

export class AudioMirrorPlayer {
  private ctx: MinimalAudioContext | null = null;
  private nextTime = 0;
  private scheduled = 0;
  private underruns = 0;
  /** By how much the last chunk came too late (s), 0 when it was on time. */
  private lateBy = 0;

  constructor(
    private readonly factory: AudioContextFactory = defaultFactory,
    private readonly leadIn: number = AUDIO_LEAD_IN_SECONDS,
    private readonly sampleRate: number = AUDIO_SAMPLE_RATE,
  ) {}

  /** Lazily create/resume the context. Returns false when WebAudio is unavailable. */
  async start(): Promise<boolean> {
    if (!this.ctx) {
      try {
        this.ctx = this.factory();
      } catch (error) {
        // WebAudio genuinely unavailable (e.g. no AudioContext, autoplay policy). Log the reason
        // so the caller's "audio unavailable" state is diagnosable rather than a silent false.
        addLog("warn", "Audio Mirror: WebAudio context unavailable; audio playback disabled", {
          error: (error as Error)?.message ?? String(error),
        });
        return false;
      }
      this.nextTime = 0;
      this.lateBy = 0;
      this.underruns = 0;
    }
    await this.ctx.resume?.();
    return true;
  }

  /**
   * Schedule one interleaved-stereo S16 chunk. No-op if not started or empty. Returns false when it, or its start, comes
   * too late to be heard.
   */
  playChunk(interleaved: Int16Array): boolean {
    if (!this.ctx) return false;
    const { left, right, frames } = deinterleaveStereo(interleaved);
    if (frames === 0) return false;
    // Underrun detection: if the previously-scheduled audio has already fully drained by the time
    // this chunk is scheduled (nextTime has fallen at/behind the audio clock), the output ran dry —
    // an audible gap. This is the closest the WebAudio player path can get to a hardware-callback
    // underrun; it is the governor's fast-demote trigger and a §16.2 counter (labelled a *player*
    // underrun, not a native RT-callback underrun).
    const now = this.ctx.currentTime;
    const start = this.startTime(now);
    const late = Math.max(0, now - start);
    if (late > 0 && this.lateBy === 0) this.underruns += 1;
    this.lateBy = late;
    this.nextTime = start + frames / this.sampleRate;
    if (this.nextTime <= now) return false;
    if (late > 0) fadeIn([left, right], Math.floor(late * this.sampleRate));
    const buffer = this.ctx.createBuffer(2, frames, this.sampleRate);
    buffer.getChannelData(0).set(left);
    buffer.getChannelData(1).set(right);
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.ctx.destination);
    source.start(start + late, late);
    this.scheduled += 1;
    return late === 0;
  }

  /**
   * When the next chunk is to be heard, which can have passed. After a gap or a burst every chunk is less late than
   * the one before it, until the sound is on time again. If that does not happen, the sound arrives later or slower
   * than it did, and starts anew with the lead-in.
   */
  private startTime(now: number): number {
    const late = now - this.nextTime;
    const catchesUp = this.lateBy === 0 || late < this.lateBy;
    return this.nextTime > 0 && (late <= 0 || catchesUp) ? this.nextTime : now + this.leadIn;
  }

  get scheduledChunks(): number {
    return this.scheduled;
  }

  /**
   * Player buffer depth ahead of the audio output clock (ms) — how much scheduled audio is still to
   * play. The governor's primary headroom signal; trends toward 0 as the pipeline nears an underrun.
   * 0 when not started or already drained.
   */
  get bufferedMs(): number {
    if (!this.ctx) return 0;
    return Math.max(0, (this.nextTime - this.ctx.currentTime) * 1000);
  }

  /** Cumulative player underruns (output ran dry between chunks) since {@link start}. */
  get underrunCount(): number {
    return this.underruns;
  }

  async stop(): Promise<void> {
    const ctx = this.ctx;
    this.ctx = null;
    this.nextTime = 0;
    this.lateBy = 0;
    this.scheduled = 0;
    this.underruns = 0;
    await ctx?.close?.();
  }
}
