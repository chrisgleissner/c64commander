/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Content Explorer capability D — Audio Mirror controller.
 *
 * Ties the platform receiver → AudioBatcher → AudioMirrorPlayer and drives the
 * device stream start/stop. Kept as a plain class (deps injected) so the state
 * machine is unit tested without React or a real socket/AudioContext.
 */

import { addLog } from "@/lib/logging";
import { describeSenderMismatch, detectSenderMismatch, type SenderMismatch } from "./senderMismatch";
import { describeForeignSenders, foreignSenders } from "./foreignSenderGuard";
import { recordStreamStartResult, recordStreamStopped } from "@/lib/connection/connectionHelpState";
import { describeReceiverOpenFailure, describeStreamStartFailure } from "./streamStartFailure";
import { AUDIO_SAMPLE_RATE, AudioBatcher, bytesToInt16LE, type ParsedAudioPacket } from "./audioStream";
import { loadStreamNetworkBufferMs } from "@/lib/config/appSettings";
import type { AudioPlaybackBuffer } from "./audioPlaybackBuffer";
import type { AudioMirrorPlayer } from "./audioPlayer";
import { NativeAudioSink } from "./audioNativeSink";
import { createStreamReceiver, type StreamReceiver, type StreamReceiverOptions } from "./streamReceiver";
import { SoundGate } from "./soundGate";
import { StreamArrivalWatchdog } from "./streamArrivalWatchdog";

export type AudioMirrorState = "off" | "connecting" | "live" | "error";

/** Coalesce audio health broadcasts to ~10 Hz (state/error transitions bypass this). */
export const AUDIO_SNAPSHOT_EMIT_INTERVAL_MS = 100;

/** How often a native sink is asked whether packets arrive again after the stream was left to another client. */
const RETURNED_PACKETS_POLL_MS = 1000;

export interface AudioMirrorSnapshot {
  state: AudioMirrorState;
  droppedPackets: number;
  chunks: number;
  error: string | null;
  /**
   * A second Ultimate is streaming into our group. Non-fatal — the native filter keeps only the selected
   * device's packets — so it is a hint beside the controls, not an error.
   */
  foreignSenderNotice: string | null;
  /**
   * The stream is arriving from an address the native filter is not accepting.
   *
   * Set only when a live stream went silent AND the plugin was dropping packets at that moment, so
   * it explains the silence rather than merely reporting a second sender (which
   * {@link foreignSenderNotice} covers). Carries the address the one-tap recovery adopts.
   */
  senderMismatch: SenderMismatch | null;
  /** The stream went silent and the session is restarting it; the error text says so. */
  reconnecting?: boolean;
}

export const AUDIO_STOPPED_ARRIVING_MESSAGE = "The audio stream stopped arriving.";
export const AUDIO_STREAMING_ELSEWHERE_MESSAGE =
  "The C64 is sending its sound to another app. Select Listen to take it back.";
export const AUDIO_RECONNECTING_MESSAGE = "Audio lost, reconnecting…";

/** Live audio-pipeline signals for the governor + telemetry (read on the low-rate tick). */
export interface AudioMirrorSignals {
  /** Active player buffer depth ahead of the audio clock (ms). */
  audioBufferMs: number;
  /**
   * The active player's nominal operating buffer depth (ms) when it isn't the WebAudio baseline —
   * i.e. the native AudioTrack's capacity, so the governor can scale its health thresholds to a
   * low-latency sink. Undefined for the WebAudio player (governor uses its default thresholds).
   */
  audioNominalBufferMs?: number;
  /** Cumulative player underruns (output ran dry). */
  audioUnderruns: number;
  /** Cumulative audio packets whose loss was concealed. */
  audioConcealed: number;
  /** Cumulative audio packets detected lost. */
  audioLostPackets: number;
  /**
   * Packets the native sender filter refused because they came from another address.
   *
   * Reported beside the loss counters because it is the one number that distinguishes a stream that
   * is not arriving from a stream that is arriving and being thrown away — see
   * `streams/senderMismatch`.
   */
  audioRejectedPackets: number;
  /** The number of a Wi-Fi sound format that this app cannot decode, while the C64 sends it. */
  unknownSoundFormat?: number | null;
}

export interface AudioMirrorDeps {
  createReceiver?: (options: StreamReceiverOptions) => StreamReceiver;
  createPlayer?: () => AudioMirrorPlayer;
  /**
   * Native low-latency audio: when provided AND the sink opens, PCM plays through the native
   * AudioTrack (replacing the WebAudio player's ~80 ms lead-in). All jitter buffering, concealment
   * and stats stay in TypeScript — only playback is native. Falls back to {@link createPlayer} if the
   * sink can't open (e.g. non-native platform). The session supplies this only when the setting is on.
   */
  createNativeSink?: (sampleRate: number) => NativeAudioSink | null;
  startStream: (name: "audio", destination: string) => Promise<unknown>;
  stopStream: (name: "audio") => Promise<unknown>;
  /** The device the user selected — any other sender on the group is uninvited. */
  expectedSenderHost?: () => string | null;
  /** Whether a sender is proven to be another machine; the selected device on another address is not. */
  isForeignSender?: (host: string) => Promise<boolean>;
  onChange: (snapshot: AudioMirrorSnapshot) => void;
  /** The stream went silent `liveForMs` after its start; `arrived` tells whether any packet came. True when a restart is scheduled. */
  onStreamLost?: (liveForMs: number, arrived: boolean) => boolean;
  /** This phone's packets arrived again after the stream was left to another client, so the device still sends here. */
  onStreamReclaimed?: () => void;
  /** Broadcast each decoded audio batch (interleaved Int16) — the ~32 ms player cadence. */
  renderAudio?: (samples: Int16Array) => void;
  /**
   * Per-packet (~4 ms) interleaved-Int16 feed with each packet's wire-arrival timestamp —
   * for the A/V sync analyzer. Finer-grained than {@link renderAudio} so the tone onset is
   * located to a single packet (not quantised to a 32 ms batch), and wire-stamped so the
   * measured audio↔video offset is independent of downstream buffering.
   */
  renderAudioForAnalysis?: (samples: Int16Array, arrivalMs: number) => void;
  /** Jitter/network buffer depth (ms) for the player path; defaults to the app setting. */
  networkBufferMs?: number;
}

export class AudioMirrorController {
  private receiver: StreamReceiver | null = null;
  private player: AudioMirrorPlayer | null = null;
  /** Native low-latency sink; when set the plugin's receive thread feeds the AudioTrack directly. */
  private nativeSink: NativeAudioSink | null = null;
  /** Senders already judged, so each machine is checked once per session. */
  private readonly foreignHandled = new Set<string>();
  /** Senders proven to be another machine this session, named in the notice. */
  private readonly foreignNamed = new Set<string>();
  /** Seq-gap loss counter for the native path (which has no JS playback buffer to count drops). */
  private nativeLostPackets = 0;
  private nativeLastSeq: number | null = null;
  /** Last socket-level packet count seen from the native sink, for the arrival watchdog's poll. */
  private lastSeenArrivalPackets = -1;
  private liveSinceMs = 0;
  /**
   * The device's audio stream is this phone's to stop: a start was sent and no other client has since
   * been found holding it. The Ultimate keeps one target per stream, so a stop sent after another phone
   * took it would end that phone's audio.
   */
  private deviceStreamOwned = false;
  /** The stream was left to another client; packets arriving again prove the device still sends it here. */
  private leftToOtherClient = false;
  private returnedPacketsPoll: ReturnType<typeof setInterval> | null = null;
  /** Notices that the multicast audio stopped arriving; a bound socket reports nothing when it does. */
  private readonly arrivalWatchdog = new StreamArrivalWatchdog({
    now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
    pollArrival: () => this.nativeArrivalAdvanced(),
    onStale: (silentMs) => this.reportStreamWentSilent(silentMs),
    onQuietStart: () => void this.lookForRefusedSender(),
  });
  private batcher = new AudioBatcher();
  private playbackBuffer: AudioPlaybackBuffer | null = null;
  private snapshot: AudioMirrorSnapshot = {
    state: "off",
    droppedPackets: 0,
    chunks: 0,
    error: null,
    foreignSenderNotice: null,
    senderMismatch: null,
  };

  constructor(private readonly deps: AudioMirrorDeps) {}

  getSnapshot(): AudioMirrorSnapshot {
    return this.snapshot;
  }

  /**
   * Current audio-pipeline signals for the governor + telemetry. Cheap reads only (no allocation):
   * the player's buffer depth / underrun count and the jitter buffer's concealment stats.
   */
  getSignals(): AudioMirrorSignals {
    // The buffer-depth/underrun headroom signal comes from whichever player is live — the native
    // AudioTrack when it is, else the WebAudio player. The governor needs a real signal from the
    // active sink or it would peg video to the floor (a video-only mirror already handles that).
    // Another machine streaming into our multicast group is not a subtle fault — it doubles the
    // arrival rate and interleaves two sequence spaces — but nothing in the receive path looks
    // wrong, because every packet arrives in order from each sender. Catch it by origin IP.
    void this.noteForeignSenders();
    const nativeStats = this.nativeSink?.getStats();
    const unpacked = this.receiver?.soundStats;
    return {
      audioBufferMs: nativeStats?.bufferedMs ?? this.player?.bufferedMs ?? 0,
      // Only the native sink reports a nominal depth; WebAudio leaves it undefined (default thresholds).
      audioNominalBufferMs: this.nativeSink?.bufferCapacityMs,
      audioUnderruns: nativeStats?.underruns ?? this.player?.underrunCount ?? 0,
      // Both counters come from the NATIVE side when native is playing, because JS no longer sees the
      // packets: the plugin stopped emitting them once it owned playback, so `nativeLostPackets` —
      // which is counted here from those events — is structurally zero on the shipping path. The
      // "Dropped pkts" readout was therefore always 0, which is exactly the number that would have
      // explained the crackling: Wi-Fi loses about 3% of the audio while Live View video is also
      // streaming, because the two multicast streams share the air.
      audioConcealed: this.nativeSink
        ? Math.round(nativeStats?.concealedMs ?? 0)
        : (this.playbackBuffer?.stats.concealed ?? 0) + (unpacked?.filledPackets ?? 0),
      audioLostPackets: this.nativeSink
        ? (nativeStats?.arrival?.lostPackets ?? this.nativeLostPackets)
        : (this.playbackBuffer?.stats.packetsLost ?? 0) + (unpacked?.lostPackets ?? 0),
      audioRejectedPackets: nativeStats?.rejectedPackets ?? 0,
      unknownSoundFormat: nativeStats?.unknownSoundFormat ?? unpacked?.unknownFormat ?? null,
    };
  }

  private lastEmitMs = -Infinity;

  private update(patch: Partial<AudioMirrorSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    if (patch.state !== undefined || patch.error !== undefined) {
      recordStreamStopped(
        "audio",
        this.snapshot.state === "error" && this.snapshot.error === AUDIO_STOPPED_ARRIVING_MESSAGE,
      );
    }
    // Throttle the React broadcast like the video path: the chunk/dropped snapshot changes ~31/s but
    // state/error transitions must not be delayed. getSnapshot() stays current for the session tick.
    const important =
      patch.state !== undefined ||
      patch.error !== undefined ||
      patch.foreignSenderNotice !== undefined ||
      patch.senderMismatch !== undefined;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (important || now - this.lastEmitMs >= AUDIO_SNAPSHOT_EMIT_INTERVAL_MS) {
      this.lastEmitMs = now;
      this.deps.onChange(this.snapshot);
    }
  }

  async start(): Promise<void> {
    if (this.snapshot.state === "connecting" || this.snapshot.state === "live") return;
    this.batcher.reset();
    this.stopWatchingForReturnedPackets();
    this.nativeLostPackets = 0;
    this.nativeLastSeq = null;
    this.foreignHandled.clear();
    this.foreignNamed.clear();
    this.update({
      state: "connecting",
      error: null,
      droppedPackets: 0,
      chunks: 0,
      foreignSenderNotice: null,
      senderMismatch: null,
      reconnecting: false,
    });
    await this.releaseFailedSessionTransport();

    // Prefer the native low-latency sink when offered: the plugin's receive thread feeds the
    // AudioTrack directly, so JS drives NO playback (no bridge traffic, no jitter buffer). Fall back
    // to the WebAudio player (+ its jitter/reorder/conceal buffer) if the sink can't open (non-native
    // platform, or plugin/AudioTrack failure) so audio always has a path.
    const sink = this.deps.createNativeSink?.(AUDIO_SAMPLE_RATE) ?? null;
    const useNative = sink !== null && (await sink.open());
    if (useNative) {
      this.nativeSink = sink;
    } else {
      // Loaded when it is needed, because the native app plays the sound itself.
      const [{ AudioPlaybackBuffer }, { AudioMirrorPlayer }] = await Promise.all([
        import("./audioPlaybackBuffer"),
        import("./audioPlayer"),
      ]);
      // The jitter/network buffer reorders + delays for the player, and conceals losses so a dropped
      // packet fades instead of clicking (see AudioPlaybackBuffer). Its timeline is the source of
      // truth for the dropped-packet health counter (WebAudio path only).
      const forgetSound = () => {
        this.receiver?.forgetSound?.();
        buffer.forgetSound();
      };
      const buffer = new AudioPlaybackBuffer({
        delayMs: this.deps.networkBufferMs ?? loadStreamNetworkBufferMs(),
        emit: (body) => {
          const batch = this.batcher.pushBody(body);
          if (batch) {
            if (this.player?.playChunk(batch) === false) forgetSound();
            this.update({
              chunks: this.player?.scheduledChunks ?? this.snapshot.chunks + 1,
              droppedPackets: buffer.stats.packetsLost + (this.receiver?.soundStats?.lostPackets ?? 0),
            });
          }
        },
      });
      this.playbackBuffer = buffer;
      const player = (this.deps.createPlayer ?? (() => new AudioMirrorPlayer()))();
      const ok = await player.start();
      if (!ok) {
        this.update({ state: "error", error: "Audio playback is unavailable in this environment." });
        return;
      }
      this.player = player;
    }

    const receiver = (this.deps.createReceiver ?? createStreamReceiver)({ name: "audio" });
    this.receiver = receiver;

    receiver.onStateChange((connection) => {
      if (this.receiver !== receiver) return;
      if (connection === "open") {
        this.liveSinceMs = performance.now();
        this.update({ state: "live", reconnecting: false });
        this.lastSeenArrivalPackets = -1;
        this.arrivalWatchdog.start();
      } else if (connection === "error") {
        this.arrivalWatchdog.stop();
        this.update({ state: "error", error: "Lost the audio stream connection." });
      } else if (connection === "closed" && this.snapshot.state !== "off") {
        this.arrivalWatchdog.stop();
        this.update({ state: "off" });
      }
    });

    const gate = new SoundGate(() => receiver.forgetSound?.());
    // Everything that plays, analyses or records received sound gets it from here, behind the gate.
    const take = (parsed: ParsedAudioPacket, arrivalMs: number) => {
      this.arrivalWatchdog.noteArrival();
      this.reclaimStreamIfLeftToOtherClient();
      // Analyzer feed: RAW per-packet stream (fine-grained, wire-stamped) — measurement integrity.
      // Runs on BOTH paths; the native path plays in the plugin, so JS does only this + loss counting.
      const samples = bytesToInt16LE(parsed.body);
      this.deps.renderAudioForAnalysis?.(samples, arrivalMs);
      if (this.nativeSink) {
        // Native plays this datagram in the plugin; here JS only tracks seq gaps for the health counter.
        if (this.nativeLastSeq !== null) {
          const gap = (parsed.seq - this.nativeLastSeq - 1) & 0xffff;
          if (gap > 0 && gap < 0x8000) this.nativeLostPackets += gap;
        }
        this.nativeLastSeq = parsed.seq;
        this.update({ droppedPackets: this.nativeLostPackets });
        return;
      }
      this.deps.renderAudio?.(samples);
      // Player feed: reorder + delay + loss-conceal, then batch → play.
      this.playbackBuffer?.push(parsed.seq, parsed.body, arrivalMs);
    };
    receiver.onDatagram((bytes, arrivalMs) => {
      for (const packet of gate.admit(bytes, arrivalMs)) take(packet, packet.arrivalMs);
    });

    let socketOpen = false;
    try {
      await receiver.ready?.(); // native binds a UDP socket first, learning its destination
      // Without one, the start would only take the stream from whoever has it.
      if (!receiver.destination) throw new Error("This device cannot receive a stream");
      socketOpen = true;
      // Owned before the reply: a start that timed out may still have reached the device.
      this.deviceStreamOwned = true;
      await this.deps.startStream("audio", receiver.destination);
      recordStreamStartResult("audio", null);
    } catch (error) {
      recordStreamStartResult("audio", error);
      addLog("warn", socketOpen ? "Audio Mirror: device stream start failed" : "Audio Mirror: receive socket failed", {
        error: (error as Error)?.message ?? String(error),
      });
      const reason = socketOpen
        ? await describeStreamStartFailure(error, "audio")
        : describeReceiverOpenFailure("audio");
      await this.stop();
      this.update({
        state: "error",
        error: reason,
      });
    }
  }

  /**
   * Name any other machine streaming into our audio group, without asking it to stop.
   *
   * That machine was not selected here: another phone may be listening to it, and a stop would end
   * that phone's audio. The native sender filter already keeps its packets out of this stream.
   */
  private async noteForeignSenders(): Promise<void> {
    const senders = this.nativeSink?.senders ?? [];
    if (senders.length < 2) return;
    const pending = foreignSenders(senders, this.deps.expectedSenderHost?.() ?? null).filter(
      (host) => !this.foreignHandled.has(host),
    );
    if (pending.length === 0) return;
    pending.forEach((host) => this.foreignHandled.add(host));
    const isForeignSender = this.deps.isForeignSender ?? (async () => true);
    const proven = await Promise.all(pending.map(isForeignSender));
    const foreign = pending.filter((_, index) => proven[index]);
    if (foreign.length === 0) return;
    foreign.forEach((host) => this.foreignNamed.add(host));
    addLog("warn", "Live View: another machine is streaming into our audio group", {
      service: "streams",
      foreign,
      expected: this.deps.expectedSenderHost?.() ?? null,
    });
    this.update({ foreignSenderNotice: describeForeignSenders([...this.foreignNamed]) });
  }

  /**
   * True when the plugin's socket-level packet count has moved since the last poll.
   *
   * On the shipping native path the plugin owns playback and stops emitting datagrams to JS, so
   * `onDatagram` never fires and there is nothing per-packet to stamp — this counter is the only
   * evidence left that audio is still arriving.
   */
  private nativeArrivalAdvanced(): boolean {
    const packets = this.nativeSink?.getStats()?.arrival?.packets;
    if (typeof packets !== "number") return false;
    const previous = this.lastSeenArrivalPackets;
    this.lastSeenArrivalPackets = packets;
    // No baseline yet: a socket whose filter refuses every sender still reads 0, which is not an arrival.
    if (previous < 0) return packets > 0;
    // A counter that went BACKWARDS was reset or wrapped, not stalled — the plugin rebinding its
    // socket restarts it from zero — so it counts as arrival rather than as silence.
    //
    // No regression test accompanies this, deliberately: the baseline is re-tracked on every poll,
    // so a reset costs exactly one missed stamp and the next poll sees an increase again. One
    // second of a silence budget of eight cannot starve the watchdog, and a test asserting "still
    // live" passes with or without this line. The line stays because it states the intent, not
    // because it changes a reachable outcome.
    if (packets < previous) return true;
    return packets > previous;
  }

  /**
   * The stream went quiet while the mirror still believed it was live.
   *
   * Reported as an error rather than switched off silently: silence under a control that still reads
   * "Listening" sends the user to look at the C64's volume, the cable and the device rather than at
   * the network, which is where the fault actually is.
   */
  private reportStreamWentSilent(silentMs: number): void {
    if (this.snapshot.state !== "live") return;
    addLog("warn", "Audio Mirror: no audio arrived for long enough to call the stream lost", {
      silentMs: Math.round(silentMs),
    });
    const liveForMs = Math.round(performance.now() - this.liveSinceMs);
    const reconnecting = this.deps.onStreamLost?.(liveForMs, this.arrivalWatchdog.arrived) === true;
    this.update({
      state: "error",
      error: reconnecting ? AUDIO_RECONNECTING_MESSAGE : AUDIO_STOPPED_ARRIVING_MESSAGE,
      reconnecting,
    });
    // Reported first, diagnosed second: the plugin read crosses the bridge, and a call that never
    // answers must not be able to leave the silence unreported.
    void this.diagnoseSilence();
  }

  /** No restart will follow a lost stream: replace "reconnecting" with the plain fact. */
  abandonReconnect(): void {
    if (this.snapshot.state !== "error" || !this.snapshot.reconnecting) return;
    this.update({ reconnecting: false, error: AUDIO_STOPPED_ARRIVING_MESSAGE });
  }

  /** The device answers but streams to another client: say so instead of the plain loss. */
  reportStreamingElsewhere(): void {
    if (this.snapshot.state !== "error") return;
    this.deviceStreamOwned = false;
    this.stopWatchingForReturnedPackets();
    this.leftToOtherClient = true;
    this.update({ reconnecting: false, error: AUDIO_STREAMING_ELSEWHERE_MESSAGE });
    if (this.nativeSink) {
      this.returnedPacketsPoll = setInterval(() => {
        if (this.nativeArrivalAdvanced()) this.reclaimStreamIfLeftToOtherClient();
      }, RETURNED_PACKETS_POLL_MS);
    }
  }

  /**
   * Packets arrived after the stream was left to another client: the device still sends to this phone,
   * so the loss was the network. Take the stream back as this phone's, so Stop ends it.
   */
  private reclaimStreamIfLeftToOtherClient(): void {
    if (!this.leftToOtherClient || this.snapshot.state !== "error") return;
    this.stopWatchingForReturnedPackets();
    addLog("info", "Audio Mirror: packets arrived again after the stream was left to another client");
    this.deviceStreamOwned = true;
    this.liveSinceMs = performance.now();
    this.update({ state: "live", error: null, reconnecting: false });
    this.arrivalWatchdog.start();
    this.arrivalWatchdog.noteArrival();
    this.deps.onStreamReclaimed?.();
  }

  private stopWatchingForReturnedPackets(): void {
    this.leftToOtherClient = false;
    if (this.returnedPacketsPoll !== null) clearInterval(this.returnedPacketsPoll);
    this.returnedPacketsPoll = null;
  }

  /**
   * Ask the receiver whether the silence was the sender filter refusing everything that arrived.
   *
   * A filter keyed to the wrong address of a dual-homed Ultimate is silent in the same way as a
   * dead stream, so the plugin's rejection counters are the only thing that separates the two.
   */
  private async diagnoseSilence(): Promise<void> {
    const receiver = this.receiver;
    const diagnostics = (await receiver?.readDiagnostics?.()) ?? null;
    // The mirror was restarted or stopped while the read was in flight; whatever this says is about
    // a socket nobody is listening to any more.
    if (this.receiver !== receiver || this.snapshot.state !== "error") return;
    const mismatch = detectSenderMismatch(diagnostics, this.deps.expectedSenderHost?.() ?? null);
    if (!mismatch) return;
    addLog("warn", "Audio Mirror: the stream is arriving from an address the sender filter refuses", {
      source: mismatch.source,
      expected: mismatch.expected,
      rejectedPackets: mismatch.rejectedPackets,
    });
    this.update({ error: describeSenderMismatch(mismatch, "audio"), senderMismatch: mismatch, reconnecting: false });
  }

  /** Nothing has arrived since the start: report a refused sender now rather than after the full timeout. */
  private async lookForRefusedSender(): Promise<void> {
    const receiver = this.receiver;
    const diagnostics = (await receiver?.readDiagnostics?.()) ?? null;
    if (this.receiver !== receiver || this.snapshot.state !== "live") return;
    const mismatch = detectSenderMismatch(diagnostics, this.deps.expectedSenderHost?.() ?? null);
    if (!mismatch) return;
    addLog("info", "Audio Mirror: a new stream is arriving from an address the sender filter refuses", {
      source: mismatch.source,
      expected: mismatch.expected,
      rejectedPackets: mismatch.rejectedPackets,
    });
    this.update({ senderMismatch: mismatch });
  }

  /**
   * Accept the machine that is actually sending, on the socket that is already bound.
   *
   * Retargeting the filter rather than restarting the stream keeps the socket in the multicast
   * group, so the next packet from the adopted sender is played; a restart would ask the device to
   * begin streaming again, which is the one thing already known to be working.
   */
  async adoptSender(source: string): Promise<void> {
    const receiver = this.receiver;
    if (!receiver?.setExpectedSource || this.snapshot.state === "off") return;
    await receiver.setExpectedSource(source);
    if (this.receiver !== receiver) return;
    this.lastSeenArrivalPackets = -1;
    this.update({ state: "live", error: null, senderMismatch: null });
    this.arrivalWatchdog.start();
  }

  private async stopDeviceStream(): Promise<void> {
    try {
      await this.deps.stopStream("audio");
      this.deviceStreamOwned = false;
    } catch (error) {
      // The Ultimate may still be sending to the shared multicast group, so this is not ignorable.
      addLog("warn", "Audio Mirror: device stream stop failed; the device may still be streaming", {
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
    }
  }

  /** A session that ended in "error" still holds its receiver and sink, whose stats poll never stops on its own. */
  private async releaseFailedSessionTransport(): Promise<void> {
    const failedReceiver = this.receiver;
    this.receiver = null;
    failedReceiver?.close();
    this.playbackBuffer = null;
    const player = this.player;
    const sink = this.nativeSink;
    this.player = null;
    this.nativeSink = null;
    try {
      await player?.stop();
      await sink?.close();
    } catch (error) {
      addLog("warn", "Audio Mirror: could not release the previous session's player or sink", {
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
    }
  }

  async stop(): Promise<void> {
    this.arrivalWatchdog.stop();
    this.stopWatchingForReturnedPackets();
    if (this.deviceStreamOwned) await this.stopDeviceStream();
    else addLog("info", "Audio Mirror: releasing only the phone's side; this phone does not hold the device stream");
    this.receiver?.close();
    this.receiver = null;
    // Flush any buffered tail so no packets are stranded, then release the player/sink.
    this.playbackBuffer?.drainAll();
    this.playbackBuffer = null;
    await this.player?.stop();
    this.player = null;
    await this.nativeSink?.close();
    this.nativeSink = null;
    this.batcher.reset();
    this.update({ state: "off", error: null, senderMismatch: null });
  }
}
