/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Content Explorer A/V Mirror — the app-wide **shared** Live View session
 * (docs/plans/content-explorer/06-av-mirror-ux.md).
 *
 * There is exactly one audio stream and one video stream for the whole app. Every
 * surface (Home, Remote Input, Play, Disks) observes and controls THIS session, so
 * the mirror is never duplicated: starting audio on Home and opening Remote Input
 * show the same live stream. Video frames are broadcast, so multiple canvases (a
 * Home "check" preview and the Remote Input preview) render the one stream.
 */

import { getC64API } from "@/lib/c64api";
import { loadStreamLinkMode } from "@/lib/config/streamLinkSettings";
import { getConnectionSnapshot } from "@/lib/connection/connectionManager";
import { addErrorLog, addLog } from "@/lib/logging";
import { Capacitor } from "@capacitor/core";

import { isNativePlatform } from "@/lib/native/platform";
import { StreamUdp } from "@/lib/native/streamUdp";
import {
  loadStreamAudioPort,
  loadStreamNativeAudio,
  loadStreamNetworkBufferMs,
  loadStreamInputPriority,
  loadStreamNativeVideoAssembly,
  loadStreamVideoFrameRateMode,
  loadStreamVideoPort,
  type StreamVideoFrameRateMode,
} from "@/lib/config/appSettings";
import { createStreamReceiver, type StreamReceiver, type StreamReceiverOptions } from "./streamReceiver";
import { DeviceStreamControl } from "./deviceStreamControl";
import { NativeAudioSink } from "./audioNativeSink";
import type { SenderVerdict } from "./sameDeviceSender";
import { AudioMirrorController, type AudioMirrorSignals, type AudioMirrorState } from "./audioMirrorController";
import { VideoMirrorController, type VideoMirrorSnapshot, type VideoMirrorState } from "./videoMirrorController";
import { readLocalAudioHealth } from "@/lib/streams/localAudioHealthSignal";
import { StreamGovernor, type FrameRateMode } from "./streamGovernor";
import { StreamTelemetry, type TelemetryBucket } from "./streamTelemetry";
import { onInputActivity } from "./inputActivitySignal";
import { claimPhoneAudio, releasePhoneAudio } from "@/lib/audio/phoneAudioOwnership";
import { StreamLossRestarter } from "./streamLossRecovery";
import type { AudioMirrorPlayer } from "./audioPlayer";
import { hasStreamList, tellsItsStreams } from "./streamHolder";
import { nextStreamPort } from "./streamPort";
import { AudioLossGuard } from "./audioLossGuard";
import { loadStreamTransport } from "./streamTransport";
import { chooseAudioBufferSignals } from "./audioBufferSignals";
import { rafPresentScheduler } from "./framePresentScheduler";
import {
  INITIAL_AV_MIRROR_SNAPSHOT,
  type AvMirrorAudioHandler,
  type AvMirrorFrameHandler,
  type AvMirrorListener,
  type AvMirrorSnapshot,
  type AvStatsListener,
  type AvStatsSnapshot,
} from "./avMirrorSnapshot";

export type * from "./avMirrorSnapshot";
export { chooseAudioBufferSignals } from "./audioBufferSignals";

const UNKNOWN_SOUND_FORMAT_NOTICE = "The C64 sends its sound in a format that this app does not know. Update the app.";

/** The module version of a C64 is not readable, so an old module is only named as a possible cause. */
const WIFI_LOSS_ADVICE =
  "Move the C64 closer to the router, or show fewer pictures in the Live View settings. " +
  "If that does not help, update the C64's Wi-Fi module, because older module software loses packets.";

const STREAM_RESTART_PROBE_TIMEOUT_MS = 3000;
/** A picture older than this can be from before the stream stalled. The lowest automatic frame rate brings one every 200 ms. */
export const FRESH_FRAME_MS = 500;

const isLiveState = (state: AudioMirrorState | VideoMirrorState) => state === "connecting" || state === "live";

const warnAudioFocusFailure = (action: "pause" | "resume", error: unknown) => {
  addLog("warn", `A/V mirror: audio focus ${action} failed`, {
    service: "streams",
    error: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
};

export interface AvMirrorSessionDeps {
  startStream?: (name: "audio" | "video", destination: string) => Promise<unknown>;
  stopStream?: (name: "audio" | "video") => Promise<unknown>;
  createAudioReceiver?: (options: StreamReceiverOptions) => StreamReceiver;
  createVideoReceiver?: (options: StreamReceiverOptions) => StreamReceiver;
  createPlayer?: () => AudioMirrorPlayer;
  videoFrameThrottle?: number;
  now?: () => number;
  /** Present scheduler for the video mirror (defaults to requestAnimationFrame where it exists). */
  schedulePresent?: (present: () => void) => void;
  /** Whether a sender the address filter refused is the selected device on another of its addresses. */
  judgeStreamSender?: (source: string, selectedHost: string) => Promise<SenderVerdict>;
}

const FRAME_RATE_MODE: Record<StreamVideoFrameRateMode, FrameRateMode> = {
  auto: "auto",
  "100": "100",
  "50": "50",
  "25": "25",
};

/**
 * How long after the last input event the user is still considered "actively driving" — the video
 * mirror stays shed for this tail so a burst of joystick movements doesn't flicker the cadence, then
 * video ramps straight back up. ~350 ms covers the gap between a governor tick (~250 ms) and the next
 * input while staying short enough that the picture recovers the instant the user pauses.
 */
export const INPUT_PRIORITY_TAIL_MS = 350;

/**
 * The video keep-fraction cap WHILE input is active. Low enough to free the JS thread + native
 * encoder for the input path (instant joystick response), high enough to keep visible feedback of
 * what the input is doing. ~0.2 ≈ every 5th PAL frame (~10 fps) — the user still sees their move
 * land while the CPU is handed to input. Video returns to the governor's full target once input idles.
 */
export const DEFAULT_INPUT_PRIORITY_FRACTION = 0.2;

/**
 * A sender that the app expects by mistake is corrected without a restart. One that a container network hides can be
 * accepted by the next start, once no packet of the other link can arrive any more.
 */
const isLostToRestart = ({ state, senderMismatch }: AvMirrorSnapshot["audio" | "video"]): boolean =>
  state === "error" && (!senderMismatch || senderMismatch.isFixed === true);

export class AvMirrorSession {
  private snapshot: AvMirrorSnapshot = INITIAL_AV_MIRROR_SNAPSHOT;
  private readonly listeners = new Set<AvMirrorListener>();
  private readonly frameListeners = new Set<AvMirrorFrameHandler>();
  private readonly audioListeners = new Set<AvMirrorAudioHandler>();
  /** Whether the native receiver is currently forwarding audio packets to JS for analysis. */
  private nativeAudioAnalysis = false;
  private readonly statsListeners = new Set<AvStatsListener>();
  private latestFrame: { frame: Uint8Array; height: number; arrivalMs: number; shownMs: number } | null = null;
  private readonly audio: AudioMirrorController;
  private readonly video: VideoMirrorController;
  private readonly governor: StreamGovernor;
  private readonly telemetry = new StreamTelemetry();
  private readonly now: () => number;
  private readonly judgeStreamSender: (source: string, selectedHost: string) => Promise<SenderVerdict>;
  /** Last observed cumulative player-underrun count, for per-tick delta. */
  private lastAudioUnderruns = 0;
  private readonly audioLossGuard = new AudioLossGuard();
  private lastLocalAudioUnderruns = 0;
  /** Wall time (ms) until which the user is treated as actively driving the C64 → video stays shed. */
  private inputActiveUntilMs = 0;
  /** Video keep-fraction cap applied while input is active. */
  private inputPriorityFraction = DEFAULT_INPUT_PRIORITY_FRACTION;
  /** Whether input-priority shedding is enabled (Settings; read at session start). Default on. */
  private inputPriorityEnabled = true;
  /** Serializes audio/video start/stop and sender adoption so they never interleave. */
  private opChain: Promise<unknown> = Promise.resolve();
  /** The host a queued `stopAll` was requested for; set only while that stop runs. */
  private stopAllHost: string | null = null;
  /** Watch was started and not stopped since, so a lost video stream is worth restarting. */
  private videoWanted = false;
  /** How many callers use the video stream for something else than Live View. */
  private videoBorrowers = 0;
  /** Listen was started and not stopped since, so a lost audio stream is worth restarting. */
  private audioWanted = false;
  private readonly audioLossRestarter = new StreamLossRestarter({
    stream: "audio",
    isWanted: () => this.audioWanted,
    isLost: () => isLostToRestart(this.snapshot.audio),
    deviceAnswers: () => this.deviceAnswersRest(),
    restart: (overWifi) =>
      this.serialize(async () => {
        if (!this.audioWanted || this.snapshot.audio.state !== "error") return;
        if (overWifi) this.control.skipEthernet("audio");
        await this.startAudioNow();
      }),
    giveUp: () => this.audio.abandonReconnect(),
    yieldToOtherClient: () => {
      this.control.leaveToOtherClient("audio");
      this.audio.reportStreamingElsewhere();
    },
    otherClientCanTakeStream: () => this.otherClientCanTake("audio"),
    link: () => (loadStreamLinkMode() === "auto" ? this.control.linkOf("audio") : null),
    hasWifiStreams: () => hasStreamList(getC64API()),
    // Mirrored audio keeps playing with the page hidden (see avMirrorBackgroundPolicy), so its restart must not wait for it.
    isPageHidden: () => false,
  });
  private readonly videoLossRestarter = new StreamLossRestarter({
    stream: "video",
    isWanted: () => this.videoWanted,
    isLost: () => isLostToRestart(this.snapshot.video),
    deviceAnswers: () => this.deviceAnswersRest(),
    restart: (overWifi) =>
      this.serialize(async () => {
        if (!this.videoWanted || this.snapshot.video.state !== "error") return;
        if (overWifi) this.control.skipEthernet("video");
        this.beginSessionIfIdle();
        await this.video.start();
      }),
    giveUp: () => this.video.abandonReconnect(),
    yieldToOtherClient: () => {
      this.control.leaveToOtherClient("video");
      this.video.reportStreamingElsewhere();
    },
    otherClientCanTakeStream: () => this.otherClientCanTake("video"),
    link: () => (loadStreamLinkMode() === "auto" ? this.control.linkOf("video") : null),
    hasWifiStreams: () => hasStreamList(getC64API()),
    isPageHidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
  });

  /** Asks the device for its streams, over Ethernet or over Wi-Fi. */
  private readonly control = new DeviceStreamControl(
    () => this.expectedSender(),
    (stream, state) => {
      if (stream === "video" && typeof this.video.setLink === "function") this.video.setLink(state.link);
      this.update({ links: { ...this.snapshot.links, [stream]: state } });
    },
  );

  constructor(deps: AvMirrorSessionDeps = {}) {
    // Injected transports (tests) replace the control of the device, and with it the record of what it sends.
    const startStream = deps.startStream ?? ((name, destination) => this.control.start(name, destination));
    const stopStream = deps.stopStream ?? ((name) => this.control.stop(name, this.stopAllHost));
    const recordReclaimed = (name: "audio" | "video") => {
      if (!deps.startStream) this.control.noteReclaimed(name);
    };
    this.now = deps.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
    this.judgeStreamSender =
      deps.judgeStreamSender ?? (async (...hosts) => (await import("./sameDeviceSender")).judgeStreamSender(...hosts));
    // The stored frame-rate mode is applied when a session starts (see beginSessionIfIdle), NOT at
    // construction — the app-wide singleton is built at import time, before localStorage-backed
    // settings are safe to read under test, so reading here would couple every importer to the setting.
    this.governor = new StreamGovernor("auto");

    const nextPort = (name: "audio" | "video", port: number) => nextStreamPort(name, port, getC64API().getDeviceHost());
    const createAudioReceiver = (opts: StreamReceiverOptions) =>
      createStreamReceiver({
        ...opts,
        port: loadStreamAudioPort(),
        expectedSource: this.expectedSender(),
        unicastHost: loadStreamTransport() === "multicast" ? null : this.expectedSender(),
        unicastPort: nextPort("audio", loadStreamAudioPort()),
        nextUnicastPort: () => nextPort("audio", loadStreamAudioPort()),
        demoLoopback: getConnectionSnapshot().state === "DEMO_ACTIVE",
      });
    this.audio = new AudioMirrorController({
      startStream: (_name, destination) => startStream("audio", destination),
      stopStream: () => stopStream("audio"),
      onChange: (s) =>
        this.update({
          audio: {
            state: s.state,
            droppedPackets: s.droppedPackets,
            error: s.error,
            foreignSenderNotice: s.foreignSenderNotice,
            senderMismatch: s.senderMismatch,
            reconnecting: s.reconnecting,
          },
        }),
      onStreamLost: (liveForMs, arrived) => this.audioLossRestarter.onLost(liveForMs, arrived),
      onStreamReclaimed: () => recordReclaimed("audio"),
      createReceiver: (opts) => this.control.attach("audio", (deps.createAudioReceiver ?? createAudioReceiver)(opts)),
      createPlayer: deps.createPlayer,
      // Native low-latency audio when the setting is on AND we're on a device with the plugin;
      // evaluated at start (not import) so the live setting wins. Returns null → WebAudio fallback.
      createNativeSink: (sampleRate) =>
        loadStreamNativeAudio() && isNativePlatform()
          ? new NativeAudioSink(sampleRate, undefined, loadStreamNetworkBufferMs())
          : null,
      renderAudioForAnalysis: (samples, arrivalMs) => this.emitAudio(samples, arrivalMs),
      // Who we EXPECT to hear from. The mirror's groups are multicast and every Ultimate defaults to
      // the same ones, so another machine streaming sends straight into ours.
      expectedSenderHost: () => this.expectedSender(),
      isForeignSender: async (host) =>
        (await this.judgeStreamSender(host, getC64API().getDeviceHost())) === "different",
    });

    const createVideoReceiver = (opts: StreamReceiverOptions) =>
      createStreamReceiver({
        ...opts,
        port: loadStreamVideoPort(),
        nativeVideoAssembly: loadStreamNativeVideoAssembly(),
        // Accept video only from the selected machine. Every Ultimate defaults to the same
        // multicast group, so a second one streaming into it is assembled into our frames.
        expectedSource: this.expectedSender(),
        unicastHost: loadStreamTransport() === "multicast" ? null : this.expectedSender(),
        unicastPort: nextPort("video", loadStreamVideoPort()),
        nextUnicastPort: () => nextPort("video", loadStreamVideoPort()),
        demoLoopback: getConnectionSnapshot().state === "DEMO_ACTIVE",
      });
    this.video = new VideoMirrorController({
      startStream: (_name, destination) => startStream("video", destination),
      stopStream: () => stopStream("video"),
      onChange: (s) => {
        this.publishVideo(s);
        // Not published for a screenshot, but its picture has to come through as well.
        if (s.senderMismatch && !s.senderMismatch.isFixed && !this.showsVideo())
          this.adoptIfSelectedDevice(s.senderMismatch.source);
      },
      onStreamLost: (info) => this.videoLossRestarter.onLost(info.liveForMs, info.arrived),
      onStreamReclaimed: () => recordReclaimed("video"),
      expectedSenderHost: () => this.expectedSender(),
      createReceiver: (opts) => this.control.attach("video", (deps.createVideoReceiver ?? createVideoReceiver)(opts)),
      renderFrame: (frame, height, arrivalMs) => this.emitFrame(frame, height, arrivalMs),
      // Start at the governor's effective divisor (from the saved frame-rate mode); the tick keeps it live.
      frameThrottle: deps.videoFrameThrottle ?? 1,
      now: deps.now,
      schedulePresent: deps.schedulePresent ?? rafPresentScheduler(),
    });
  }

  getSnapshot(): AvMirrorSnapshot {
    return this.snapshot;
  }

  /** A stream that runs for a screenshot only is not Live View, so nothing shows, pauses or restores it. */
  private showsVideo(): boolean {
    return this.videoBorrowers === 0 || this.videoWanted;
  }

  private publishVideo(s: VideoMirrorSnapshot): void {
    if (!this.showsVideo()) {
      if (this.snapshot.video.state !== "off") this.update({ video: INITIAL_AV_MIRROR_SNAPSHOT.video });
      return;
    }
    this.update({
      video: {
        state: s.state,
        fps: s.fps,
        droppedPackets: s.droppedPackets,
        framesLost: s.framesLost,
        standard: s.standard,
        error: s.error,
        senderMismatch: s.senderMismatch,
        reconnecting: s.reconnecting,
      },
    });
  }

  private update(patch: Partial<AvMirrorSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((listener) => listener(this.snapshot));
    const refused = patch.audio?.senderMismatch ?? patch.video?.senderMismatch;
    if (refused && !refused.isFixed) this.adoptIfSelectedDevice(refused.source);
  }

  /**
   * An Ethernet stream that stops can have been asked for by another client, which older firmware does not tell. A C64
   * that lists its streams is asked before each start.
   */
  private otherClientCanTake(stream: "audio" | "video"): boolean {
    return loadStreamTransport() !== "multicast" && !tellsItsStreams(getC64API().getDeviceHost());
  }

  /** Starts a stream that goes to another receiver, which loses it. Only ever asked for by the user. */
  takeOver(stream: "audio" | "video"): Promise<void> {
    this.control.allowTakeOver(stream);
    return stream === "audio" ? this.startAudio() : this.startVideo();
  }

  /** Starts the streams again that are wanted and that a changed connection setting may bring over the other link. */
  applyLinkMode(): Promise<void> {
    const mode = loadStreamLinkMode();
    return this.restartWanted((stream) => this.control.linkOf(stream) !== mode);
  }

  /** Lets a running Wi-Fi stream follow changed options. */
  applyWifiOptions(stream: "audio" | "video"): Promise<void> {
    return this.restartWanted((name) => name === stream && this.control.linkOf(name) === "wifi");
  }

  private restartWanted(affected: (stream: "audio" | "video") => boolean): Promise<void> {
    return this.serialize(async () => {
      if (this.audioWanted && affected("audio")) {
        await this.stopAudioNow();
        await this.startAudioNow();
      }
      if (this.videoWanted && affected("video")) {
        await this.stopVideoNow();
        await this.startVideoNow();
      }
    });
  }

  /** Senders being checked right now; a negative answer is not kept, so a later refusal is checked again. */
  private readonly checkingSenders = new Set<string>();
  /** Per selected host, the address its streams actually arrive from, kept across receiver rebuilds. */
  private readonly adoptedSenders = new Map<string, string>();

  private expectedSender(): string {
    const selectedHost = getC64API().getDeviceHost();
    return this.adoptedSenders.get(selectedHost) ?? selectedHost;
  }

  /** A refused sender that proves to be the selected device on another address is accepted without asking. */
  private adoptIfSelectedDevice(source: string) {
    const selectedHost = getC64API().getDeviceHost();
    const key = `${selectedHost}|${source}`;
    if (this.checkingSenders.has(key)) return;
    this.checkingSenders.add(key);
    void this.judgeStreamSender(source, selectedHost)
      .then((verdict) => {
        addLog(
          verdict === "same" ? "info" : "debug",
          "Live View: checked a refused stream sender against the selected device",
          {
            service: "streams",
            source,
            selectedHost,
            verdict,
          },
        );
        if (verdict === "same" && getC64API().getDeviceHost() === selectedHost) return this.adoptSender(source);
      })
      .catch((error: unknown) => {
        addLog("warn", "Live View: could not accept the selected device's stream from its other address", {
          service: "streams",
          source,
          error: (error as Error)?.message ?? String(error),
        });
      })
      .finally(() => this.checkingSenders.delete(key));
  }

  private emitFrame(frame: Uint8Array, height: number, arrivalMs: number) {
    this.latestFrame = { frame, height, arrivalMs, shownMs: this.now() };
    this.frameListeners.forEach((handler) => handler(frame, height, arrivalMs));
  }

  private emitAudio(samples: Int16Array, arrivalMs: number) {
    this.audioListeners.forEach((handler) => handler(samples, arrivalMs));
  }

  subscribe(listener: AvMirrorListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** The picture on screen, or null when Live View is off or its stream has stalled. */
  get freshFrame(): { frame: Uint8Array; height: number } | null {
    const latest = this.videoLive ? this.latestFrame : null;
    return latest && this.now() - latest.shownMs <= FRESH_FRAME_MS ? latest : null;
  }

  /** Subscribe to decoded-ready video frames (a canvas surface). Replays the last frame. */
  subscribeFrames(handler: AvMirrorFrameHandler): () => void {
    this.frameListeners.add(handler);
    if (this.latestFrame) handler(this.latestFrame.frame, this.latestFrame.height, this.latestFrame.arrivalMs);
    return () => {
      this.frameListeners.delete(handler);
    };
  }

  /**
   * Subscribe to per-packet (~4 ms) decoded audio (interleaved Int16) with each packet's
   * wire-arrival timestamp — for the A/V sync analyzer. This is the RAW received stream (no
   * jitter-buffer reordering or loss concealment): the analyzer must measure the true stream,
   * so concealment fill can never be mistaken for a tone pop.
   */
  subscribeAudio(handler: AvMirrorAudioHandler): () => void {
    this.audioListeners.add(handler);
    this.syncNativeAudioAnalysis();
    return () => {
      this.audioListeners.delete(handler);
      this.syncNativeAudioAnalysis();
    };
  }

  /**
   * Keep the native receiver's audio bridge open exactly while someone is listening in JS.
   *
   * With the native sink playing, the receive thread stops emitting audio datagrams — that is the
   * point of the native path. But `subscribeAudio` exists for the analysers, and they measure the
   * received stream in JS, so without this an in-app measurement on Android would quietly grade
   * silence and report a fault that is really a missing feed.
   */
  private syncNativeAudioAnalysis(): void {
    const wanted = this.audioListeners.size > 0;
    if (wanted === this.nativeAudioAnalysis) return;
    this.nativeAudioAnalysis = wanted;
    // Android-only plugin: on web and iOS there is no native sink, so nothing is being bypassed.
    if (!isNativePlatform() || !Capacitor.isPluginAvailable("StreamUdp")) return;
    void StreamUdp.setAudioAnalysis({ enabled: wanted }).catch((error) => {
      addLog("warn", "Live View: could not toggle native audio analysis", {
        service: "streams",
        enabled: wanted,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  /** Subscribe to the low-rate Stats snapshot (governor + telemetry). Replays the current snapshot. */
  subscribeStats(handler: AvStatsListener): () => void {
    this.statsListeners.add(handler);
    handler(this.buildStatsSnapshot());
    return () => {
      this.statsListeners.delete(handler);
    };
  }

  /**
   * Advance the governor + telemetry one low-rate tick (the Stats hook drives this ~4 Hz while a
   * stream is live). Timer-free by design so the session stays a pure, unit-testable class: it reads
   * the current audio/video signals, lets the governor set the effective video divisor, records one
   * telemetry sample, and broadcasts the Stats snapshot. Cheap: a handful of reads + one push.
   */
  tick(nowMs: number = this.now()): void {
    const signals: AudioMirrorSignals =
      typeof this.audio.getSignals === "function"
        ? this.audio.getSignals()
        : { audioBufferMs: 0, audioUnderruns: 0, audioConcealed: 0, audioLostPackets: 0, audioRejectedPackets: 0 };
    const video = this.video.getSnapshot();

    // On-device playback competes for the same main thread the video path paints on, and the governor
    // exists precisely to shed video for audio — it simply could not see this engine. Take whichever
    // audio is in more trouble: if a tune is rendering here and running thin, video must give way for
    // it exactly as it would for the mirror.
    const local = readLocalAudioHealth();
    const localUnderruns = Math.max(0, local.underruns - this.lastLocalAudioUnderruns);
    this.lastLocalAudioUnderruns = local.underruns;
    const audioActive = this.audioLive || local.active;
    const chosen = chooseAudioBufferSignals({
      localActive: local.active,
      localBufferedMs: local.bufferedMs,
      mirrorLive: this.audioLive,
      mirrorBufferedMs: signals.audioBufferMs,
      mirrorNominalBufferMs: signals.audioNominalBufferMs,
    });
    const audioBufferMs = chosen.audioBufferMs;

    const governor = this.governor.update(
      {
        audioBufferMs,
        // Native low-latency sink runs a smaller buffer; pass its nominal so the governor scales its
        // health thresholds and doesn't misread a healthy native buffer as starvation. Paired with the
        // buffer above: the nominal describes the same path the reading came from.
        audioNominalBufferMs: chosen.audioNominalBufferMs,
        // Feed the underruns SINCE the last tick as the demote trigger; the cumulative total goes to telemetry.
        audioUnderruns: Math.max(0, signals.audioUnderruns - this.lastAudioUnderruns) + localUnderruns,
        // Only let the audio buffer/underrun signals drive video when audio is actually playing —
        // a video-only mirror has no player (bufferedMs = 0) and must not be pegged to the floor.
        // On-device playback counts as audio playing, because it is.
        audioActive,
        videoQueueAgeMs: video.renderResidenceMs,
        frameProcessingP95Ms: undefined,
        localLatencyP99Ms: undefined,
      },
      nowMs,
    );
    this.lastAudioUnderruns = signals.audioUnderruns;
    const soundFormatNotice = signals.unknownSoundFormat == null ? null : UNKNOWN_SOUND_FORMAT_NOTICE;
    if (soundFormatNotice !== this.snapshot.soundFormatNotice) this.update({ soundFormatNotice });
    this.protectAudioFromVideo(nowMs, signals.audioLostPackets);
    // Input priority caps the governor's target while the user is actively driving the C64, so the
    // telemetry records the fraction the video path ACTUALLY runs at (not just the governor's target).
    const applied = this.effectiveVideoFraction(governor.effectiveFraction, nowMs);
    this.applyKeepFraction(applied);

    this.telemetry.record({
      tMs: nowMs,
      audioConcealed: signals.audioConcealed,
      audioLostPackets: signals.audioLostPackets,
      audioBufferMs: signals.audioBufferMs,
      audioUnderruns: signals.audioUnderruns,
      videoPresented: video.presented,
      videoDecimated: video.decimated,
      videoBacklogReplacements: video.backlogReplacements,
      videoFramesLost: video.framesLost,
      videoDroppedPackets: video.droppedPackets,
      renderResidenceMs: video.renderResidenceMs,
      fps: video.fps,
      effectiveFraction: applied,
      requestedMode: governor.requested,
    });
    this.emitStats();
  }

  /**
   * Signal that the user is actively driving the C64 (joystick/keyboard/mouse). Input ALWAYS takes
   * precedence over streaming throughput (spec priority: joystick > keyboard > audio > video): while
   * active, the video cadence is capped to {@link inputPriorityFraction} so the JS thread and the
   * native encoder are free for the input path, giving an INSTANT C64 response to a sudden joystick
   * movement even under a high-fps stream. Applied on the LEADING edge here — not only at the ~4 Hz
   * governor tick — so the shed is immediate; video ramps back up automatically once input goes idle
   * (after {@link INPUT_PRIORITY_TAIL_MS}). Cheap and idempotent: safe to call on every input event.
   */
  notifyInputActivity(nowMs: number = this.now()): void {
    if (!this.inputPriorityEnabled) return;
    const wasActive = nowMs < this.inputActiveUntilMs;
    this.inputActiveUntilMs = nowMs + INPUT_PRIORITY_TAIL_MS;
    // Only re-apply the cadence on the leading edge of an input burst (transition idle → active);
    // subsequent events just extend the tail, and the video is already shed.
    if (!wasActive && this.videoLive) {
      this.applyKeepFraction(this.effectiveVideoFraction(this.governor.state.effectiveFraction, nowMs));
    }
  }

  /** Enable/disable input priority and optionally override the active-cadence cap (tuning/tests). */
  setInputPriority(enabled: boolean, fraction?: number): void {
    this.inputPriorityEnabled = enabled;
    if (fraction !== undefined) this.inputPriorityFraction = Math.min(1, Math.max(0.01, fraction));
    if (!enabled) this.inputActiveUntilMs = 0;
  }

  /** The keep-fraction the video path should run at: the governor target, capped while input is active. */
  private effectiveVideoFraction(governorFraction: number, nowMs: number): number {
    const inputActive = this.inputPriorityEnabled && nowMs < this.inputActiveUntilMs;
    return inputActive ? Math.min(governorFraction, this.inputPriorityFraction) : governorFraction;
  }

  /** Set the requested Live View frame-rate mode (§11.1). Applies immediately + records the transition. */
  setFrameRateMode(mode: FrameRateMode, nowMs: number = this.now()): void {
    const state = this.governor.setRequested(mode, nowMs);
    this.applyKeepFraction(this.effectiveVideoFraction(state.effectiveFraction, nowMs));
    this.emitStats();
  }

  getStatsSnapshot(): AvStatsSnapshot {
    return this.buildStatsSnapshot();
  }

  /** History buckets for a Stats chart window (seconds). Computed on demand (Stats open only). */
  statsHistory(windowSec: number): TelemetryBucket[] {
    return this.telemetry.history(windowSec);
  }

  /** Diagnostic export (§12.4). Caller supplies app/device/settings meta + limitations. */
  exportDiagnostics(meta: Record<string, unknown> = {}): Record<string, unknown> {
    return this.telemetry.export({
      ...meta,
      links: { video: this.getSnapshot().links.video.link, audio: this.getSnapshot().links.audio.link },
      governor: this.governor.state,
      governorTransitions: this.governor.getTransitions(),
    });
  }

  private buildStatsSnapshot(): AvStatsSnapshot {
    const video = this.video.getSnapshot();
    const signals: AudioMirrorSignals =
      typeof this.audio.getSignals === "function"
        ? this.audio.getSignals()
        : { audioBufferMs: 0, audioUnderruns: 0, audioConcealed: 0, audioLostPackets: 0, audioRejectedPackets: 0 };
    return {
      governor: this.governor.state,
      transitions: this.governor.getTransitions(),
      summary: this.telemetry.summary(),
      live: {
        fps: video.fps,
        audioBufferMs: signals.audioBufferMs,
        audioUnderruns: signals.audioUnderruns,
        audioConcealed: signals.audioConcealed,
        renderResidenceMs: video.renderResidenceMs,
        maxResidenceMs: video.maxResidenceMs,
        presented: video.presented,
        decimated: video.decimated,
        backlogReplacements: video.backlogReplacements,
        completeFrames: video.completeFrames,
        partialConcealed: video.partialConcealed,
        repeatedFrames: video.repeatedFrames,
        framesLost: video.framesLost,
        droppedPackets: video.droppedPackets,
        audioLostPackets: signals.audioLostPackets,
        audioRejectedPackets: signals.audioRejectedPackets,
        standard: video.standard,
      },
    };
  }

  private emitStats(): void {
    if (this.statsListeners.size === 0) return;
    const snapshot = this.buildStatsSnapshot();
    this.statsListeners.forEach((listener) => listener(snapshot));
  }

  get audioLive(): boolean {
    return isLiveState(this.snapshot.audio.state);
  }

  get videoLive(): boolean {
    return isLiveState(this.snapshot.video.state);
  }

  /** Running, or lost and about to be started again. */
  get audioWatched(): boolean {
    return this.audioLive || this.snapshot.audio.reconnecting === true;
  }

  get videoWatched(): boolean {
    return this.videoLive || this.snapshot.video.reconnecting === true;
  }

  /** A feed that failed can leave the device streaming into the shared group, so it still needs a stop. */
  get anyFeedFailed(): boolean {
    return this.snapshot.audio.state === "error" || this.snapshot.video.state === "error";
  }

  /** Apply the effective cadence divisor to the video controller (guarded for mocked controllers in tests). */
  private applyKeepFraction(fraction: number): void {
    if (typeof this.video.setKeepFraction === "function") this.video.setKeepFraction(fraction);
  }

  private async deviceAnswersRest(): Promise<boolean> {
    try {
      await getC64API().getInfo({ timeoutMs: STREAM_RESTART_PROBE_TIMEOUT_MS });
      return true;
    } catch (error) {
      addLog("debug", "Live View: the device did not answer the check before a stream restart", {
        service: "streams",
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Stop the video when it is costing the audio its packets. Presenting fewer frames does not lift the
   * load, because every video packet is still received; only ending the video stream does.
   */
  private protectAudioFromVideo(nowMs: number, audioLostPackets: number): void {
    const loss = this.audioLossGuard.update(nowMs, audioLostPackets, this.audioLive && this.videoLive);
    if (loss === null) return;
    const percent = Math.round(loss * 100);
    addLog("warn", "Video stopped to protect the audio", { audioLossPercent: percent });
    this.update({
      videoPausedForAudio:
        `Video paused to keep the sound clean: ${percent}% of the audio was lost on this Wi-Fi link. ` +
        (this.control.linkOf("audio") === "wifi" ? WIFI_LOSS_ADVICE : "A 5 GHz link can carry both."),
    });
    this.stopVideo().catch((error: unknown) =>
      addErrorLog("Could not stop the video that was costing the audio its packets", {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      }),
    );
  }

  /** Clear stale telemetry + governor pressure when a fresh session begins (§7.10), and apply the saved mode. */
  private beginSessionIfIdle(): void {
    if (this.audioLive || this.videoLive) return;
    this.telemetry.reset();
    this.governor.reset();
    this.lastAudioUnderruns = 0;
    this.inputActiveUntilMs = 0;
    // Read the input-priority preference now (deferred from construction, same as the frame-rate mode).
    this.inputPriorityEnabled = loadStreamInputPriority();
    // Apply the persisted user frame-rate mode now (deferred from construction). setRequested is a
    // no-op if it already matches, so restarts don't spam transitions.
    const stored = FRAME_RATE_MODE[loadStreamVideoFrameRateMode()];
    const state = this.governor.setRequested(stored, this.now());
    this.applyKeepFraction(state.effectiveFraction);
  }

  /** Run `op` after any in-flight transport op completes, so transport changes never interleave. */
  private serialize<T>(op: () => Promise<T>): Promise<T> {
    const run = this.opChain.then(op, op);
    this.opChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  startAudio(): Promise<void> {
    this.audioWanted = true;
    this.audioLossRestarter.cancel();
    return this.serialize(() => this.startAudioNow());
  }

  /**
   * Bring the audio feed to the wanted state, judged when this request's turn in the queue comes rather
   * than when it was made. A caller deciding from the state it last saw skipped a start behind a stop that
   * was still queued, so the stop then ran and the feed it was asked for never came.
   */
  setAudioWanted(want: boolean): Promise<void> {
    if (this.audioWanted !== want) {
      this.audioWanted = want;
      this.audioLossRestarter.cancel();
    }
    return this.serialize(async () => {
      const failed = this.snapshot.audio.state === "error";
      if (want ? this.audioLive : !this.audioLive && !failed) return;
      await (want ? this.startAudioNow() : this.stopAudioNow());
    });
  }

  private async startAudioNow(): Promise<void> {
    this.beginSessionIfIdle();
    // Take the speaker before opening the stream. The local SID engine can be
    // playing a tune here, and the C64's audio laid over the top of it is two
    // pieces of music at once with no way for the listener to tell which
    // control stops which. Claiming first means the tune is already silenced
    // by the time the first packet arrives.
    claimPhoneAudio(
      "av-mirror",
      this,
      () => {
        void this.stopAudio().catch((error) => {
          // Not cosmetic: if the stop fails, the C64's audio keeps playing and
          // the local tune starts underneath it — the two-sounds-at-once
          // failure this registry exists to prevent.
          addLog("warn", "A/V mirror: stopping audio during eviction failed", {
            service: "streams",
            error: error instanceof Error ? error.message : String(error),
          });
        });
      },
      {
        // A focus loss (HARD27-006): the C64 keeps streaming, so there is no position to hold —
        // stop receiving and start again if the loss turns out to have been transient.
        pause: () => void this.stopAudio().catch((error) => warnAudioFocusFailure("pause", error)),
        resume: () => void this.startAudio().catch((error) => warnAudioFocusFailure("resume", error)),
      },
    );
    try {
      await this.audio.start();
    } catch (error) {
      // Nothing is playing, so do not keep holding the speaker against a
      // local tune that could otherwise start.
      releasePhoneAudio(this);
      throw error;
    }
  }

  stopAudio(): Promise<void> {
    this.audioWanted = false;
    this.audioLossRestarter.cancel();
    return this.serialize(() => this.stopAudioNow());
  }

  private async stopAudioNow(): Promise<void> {
    releasePhoneAudio(this);
    await this.audio.stop();
  }

  toggleAudio(): Promise<void> {
    return this.audioLive ? this.stopAudio() : this.startAudio();
  }

  startVideo(): Promise<void> {
    this.videoWanted = true;
    this.videoLossRestarter.cancel();
    return this.serialize(() => this.startVideoNow());
  }

  private async startVideoNow(): Promise<void> {
    this.beginSessionIfIdle();
    if (this.videoWanted) {
      if (this.snapshot.videoPausedForAudio !== null) this.update({ videoPausedForAudio: null });
      // The stream can run for a screenshot already, and then its start changes nothing that would be published.
      if (this.videoBorrowers > 0) this.publishVideo(this.video.getSnapshot());
    }
    await this.video.start();
  }

  /**
   * Runs the video stream for a caller that needs a picture while Live View may be off. Watch can be pressed meanwhile
   * and takes the stream over, or stopped, and then the stream runs on until the picture is there. Returns why there is no stream, or null. Every call needs a {@link releaseVideo}.
   */
  async borrowVideo(): Promise<string | null> {
    this.videoBorrowers += 1;
    await this.serialize(() => this.startVideoNow());
    const { state, error } = this.video.getSnapshot();
    return state === "error" ? (error ?? "The picture of the C64 could not be started.") : null;
  }

  releaseVideo(): Promise<void> {
    return this.serialize(async () => {
      this.videoBorrowers -= 1;
      if (this.videoBorrowers === 0 && !this.videoWanted) await this.stopVideoNow();
    });
  }

  stopVideo(): Promise<void> {
    this.videoWanted = false;
    this.videoLossRestarter.cancel();
    if (this.videoBorrowers > 0) this.publishVideo(this.video.getSnapshot());
    return this.serialize(async () => {
      if (this.videoBorrowers === 0) await this.stopVideoNow();
    });
  }

  private async stopVideoNow(): Promise<void> {
    await this.video.stop();
    this.latestFrame = null;
  }

  toggleVideo(): Promise<void> {
    return this.videoLive ? this.stopVideo() : this.startVideo();
  }

  /**
   * Accept the machine that is actually streaming, after a sender-filter mismatch was diagnosed.
   *
   * Applied to both streams, not only the one that reported it: the two mirrors are separate
   * multicast groups from the same machine, so an address that is wrong for one is wrong for the
   * other, and a user who has been told which address to use should not have to be told twice.
   */
  adoptSender(source: string): Promise<void> {
    this.adoptedSenders.set(getC64API().getDeviceHost(), source);
    return this.serialize(async () => {
      addLog("info", "Live View: accepting the stream from the address it is actually arriving from", {
        service: "streams",
        source,
      });
      await Promise.allSettled([this.audio.adoptSender(source), this.video.adoptSender(source)]);
    });
  }

  async stopAll(): Promise<void> {
    this.videoWanted = false;
    this.videoLossRestarter.cancel();
    this.audioWanted = false;
    this.audioLossRestarter.cancel();
    // Both stops go out together in one serialized step. A device switch waits only a bounded time
    // for this; a video stop queued behind a slow audio stop would reach the next device instead.
    // allSettled so one failing stop cannot orphan the other; each rejection is logged below.
    // The host is captured now: a stop queued behind a slow start can run after the retarget.
    const deviceHost = getC64API().getDeviceHost();
    const [audio, video] = await this.serialize(async () => {
      this.stopAllHost = deviceHost;
      try {
        return await Promise.allSettled([this.stopAudioNow(), this.stopVideoNow()]);
      } finally {
        this.stopAllHost = null;
      }
    });
    for (const [name, outcome] of [
      ["audio", audio],
      ["video", video],
    ] as const) {
      if (outcome.status === "rejected") {
        addLog("warn", `A/V mirror: failed to stop ${name} stream`, {
          error: (outcome.reason as Error)?.message ?? String(outcome.reason),
        });
      }
    }
  }
}

/** The app-wide shared session. */
export const avMirrorSession = new AvMirrorSession();

// Wire the shared session to the app-wide input-activity signal so any Remote Input event sheds the
// mirror instantly (see AvMirrorSession.notifyInputActivity). Kept OUT of the class so unit tests can
// construct isolated sessions without the global subscription; the singleton lives for the app's life.
onInputActivity((nowMs) => avMirrorSession.notifyInputActivity(nowMs));
