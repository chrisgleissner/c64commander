/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Native audio pipeline — the TypeScript face of `AudioPipeline` in StreamUdpPlugin. It replaces the
 * WebAudio player, and crucially it does NOT feed audio from the JS thread: the plugin's native
 * receive thread (URGENT_AUDIO) hands each arriving packet to a native ring buffer, and a native
 * player thread writes it to the speaker. Opening this sink simply arms that path — playback never
 * crosses the Capacitor bridge.
 *
 * Why native-fed and not JS-fed: feeding the track from JS (one bridge write per ~16 ms) measurably
 * stalled the JS event loop — the A/V-sync analyzer callback was delayed ~50 ms (press→hear 68→120 ms
 * on the Pixel 4) — and the JS↔video-paint contention forced a large jitter buffer. Feeding natively
 * removes the bridge traffic (press→hear stays ~68 ms) and the contention.
 *
 * Nothing on the audio path is timed from TypeScript any more, deliberately: the jitter buffer, the
 * pacing and the concealment are all native, because every one of them has to hold while the JS thread
 * is painting a video frame. JS opens the pipeline, reads its stats for the governor, and closes it.
 */

import { addLog } from "@/lib/logging";
import { claimNativeTrack, isSuperseded, nextSerial, releaseNativeTrack } from "@/lib/audio/nativeTrackOwnership";
import { StreamUdp } from "@/lib/native/streamUdp";

/** How often to poll the native track's buffer/underrun stats for the governor (ms). */
export const NATIVE_AUDIO_STATS_POLL_MS = 250;

export interface NativeAudioStats {
  /** PCM still queued ahead of the AudioTrack playback head (ms). */
  bufferedMs: number;
  /** Cumulative AudioTrack underruns since {@link NativeAudioSink.open}. */
  underruns: number;
  /**
   * PCM bytes the pipeline could not play — refused by a full ring, or trimmed off to stop latency
   * creeping. The opposite failure to {@link underruns}, and invisible without it: a stream arriving
   * faster than it drains keeps the buffer over-full, so it breaks up audibly with zero underruns.
   */
  droppedBytes?: number;
  /** Silence the pipeline had to invent because nothing had arrived (ms). */
  concealedMs?: number;
  /** The jitter cushion alone (ms), i.e. {@link bufferedMs} minus the speaker track's own buffer. */
  jitterBufferMs?: number;
  /**
   * How evenly the stream is arriving at THIS device. The Ultimate emits one packet every 4 ms; a
   * mean far above that means loss, and a large `maxGapMs` next to a large `maxClump` means the
   * packets are being delivered in bursts, which is a jitter-buffer problem rather than a bandwidth
   * one. Measured natively at the socket, so it is not skewed by anything downstream.
   */
  arrival?: {
    packets: number;
    meanGapMs: number;
    maxGapMs: number;
    gapsOver20ms: number;
    gapsOver50ms: number;
    maxClump: number;
    lostPackets: number;
  };
  /**
   * Distinct source IPs seen on the audio group. More than one means another machine is streaming
   * into it uninvited (see `foreignSenderGuard`).
   */
  senders?: string[];
  /** Packets the native sender filter refused because they came from another address. */
  rejectedPackets?: number;
  /** The number of a Wi-Fi sound format that this app cannot decode, while the C64 sends it. */
  unknownSoundFormat?: number;
}

/** Minimal plugin surface the sink needs — injectable so the sink is unit-testable without Capacitor. */
export interface NativeAudioBackend {
  openAudioTrack(options: { sampleRate: number; bufferMs?: number }): Promise<{ sampleRate: number; bufferMs: number }>;
  readAudioStats(options?: Record<string, never>): Promise<NativeAudioStats>;
  closeAudioTrack(options?: Record<string, never>): Promise<void>;
}

const defaultBackend: NativeAudioBackend = StreamUdp;

export class NativeAudioSink {
  private opened = false;
  private closed = false;
  private stats: NativeAudioStats = { bufferedMs: 0, underruns: 0 };
  /** Consecutive stats-poll failures, reported when the poll recovers. */
  private statsFailures = 0;
  /** AudioTrack buffer capacity (ms) reported at open — the sink's worst-case added latency. */
  private capacityMs = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private readonly serial = nextSerial();

  constructor(
    private readonly sampleRate: number,
    private readonly backend: NativeAudioBackend = defaultBackend,
    /** Target buffer depth (ms) = the native audio latency; 0 → the platform minimum buffer. */
    private readonly targetBufferMs: number = 0,
    private readonly pollMs: number = NATIVE_AUDIO_STATS_POLL_MS,
  ) {}

  /**
   * Open (and arm) the native track. Returns false (and logs) if the platform/plugin can't provide
   * one. Once open, the plugin's receive thread feeds it directly; JS only polls its stats.
   */
  async open(): Promise<boolean> {
    try {
      const result = await this.backend.openAudioTrack({
        sampleRate: Math.round(this.sampleRate),
        bufferMs: this.targetBufferMs > 0 ? Math.round(this.targetBufferMs) : undefined,
      });
      this.capacityMs = result.bufferMs;
      this.opened = true;
      claimNativeTrack(this.backend, this, this.serial);
      this.pollTimer = setInterval(() => void this.poll(), this.pollMs);
      return true;
    } catch (error) {
      addLog("warn", "Native audio: AudioTrack open failed; falling back to WebAudio", {
        error: (error as Error)?.message ?? String(error),
      });
      return false;
    }
  }

  /**
   * Distinct source IPs the native receiver has seen on the audio group.
   *
   * More than one means another machine is streaming into it uninvited, which arrives interleaved at
   * double the expected rate and is heard as a rough, patchy stream — see `foreignSenderGuard`.
   */
  get senders(): readonly string[] {
    return this.stats.senders ?? [];
  }

  /** Worst-case buffer the native track can hold (ms), reported at open. */
  get bufferCapacityMs(): number {
    return this.capacityMs;
  }

  private async poll(): Promise<void> {
    if (this.closed || !this.opened) return;
    try {
      this.stats = await this.backend.readAudioStats();
      if (this.statsFailures > 0) {
        addLog("info", "Native audio: stats poll recovered", { consecutiveFailures: this.statsFailures });
      }
      this.statsFailures = 0;
    } catch (error) {
      // Last-known values are kept rather than fabricated: zeroing the buffer or bumping underruns
      // would make the governor demote video against a phantom signal. Only the first failure of a
      // run is logged; one entry per 250 ms poll would push everything else out of the log.
      this.statsFailures += 1;
      if (this.statsFailures > 1) return;
      const err = error instanceof Error ? error : new Error(String(error));
      addLog("warn", "Native audio: stats poll failed (last-known values retained)", {
        error: err.message,
        stack: err.stack,
      });
    }
  }

  /** Latest native buffer depth + underruns (from the periodic poll) for the governor. */
  getStats(): NativeAudioStats {
    return this.stats;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.opened = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    // The on-device SID engine may have taken the track since: closing it then silenced the tune it was playing.
    const superseded = isSuperseded(this.backend, this.serial);
    releaseNativeTrack(this.backend, this);
    if (superseded) return;
    try {
      await this.backend.closeAudioTrack();
    } catch (error) {
      addLog("debug", "Native audio: AudioTrack close failed (ignored)", {
        error: (error as Error)?.message ?? String(error),
      });
    }
  }
}
