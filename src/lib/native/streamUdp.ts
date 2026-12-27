/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

/** Result of binding a UDP port natively: the phone's site-local IPv4 + the bound port. */
export interface StreamUdpBindResult {
  localIp: string;
  port: number;
}

/** A received datagram, delivered base64-encoded so it survives the JS bridge. */
export interface StreamUdpDatagramEvent {
  name: string;
  data: string;
  /**
   * Monotonic wire-arrival timestamp (ms, `System.nanoTime`-based) captured natively the instant
   * the datagram was read off the socket — before base64 encoding or the bridge hop. The A/V sync
   * analyzer uses this so the asymmetric downstream latency of the video (frame assembly + decode)
   * vs audio pipeline cannot skew the measured offset. Absent only on very old plugin builds.
   */
  t?: number;
}

/**
 * A fully-assembled VIC video frame, emitted by the native plugin when `bind({assemble:true})` is
 * used (the Live View fast path). Assembling frames natively collapses ~68 per-packet bridge hops
 * per frame into ONE — the per-event bridge overhead was what capped the mirror at ~20–30 fps.
 */
export interface StreamUdpVideoFrameEvent {
  name: string;
  /**
   * Base64 of lines `firstLine` until `firstLine + lineCount` of the 52224-byte 4bpp VIC frame: the whole frame when
   * `lineCount` is -1 or absent, nothing when it is 0 (unchanged since the previous presented frame). EMPTY when
   * `present` is false (decimated).
   */
  data: string;
  firstLine?: number;
  lineCount?: number;
  /** Wire-arrival timestamp (ms) of the frame's EARLIEST packet — the frame-start instant for A/V sync. */
  t?: number;
  /** Frame height in lines derived from the last packet (PAL 272 / NTSC 240). */
  height: number;
  /** Cumulative dropped-packet count (sequence gaps) observed on the socket so far. */
  dropped: number;
  /** Cumulative frames LOST (gaps in the frame-number sequence — a frame that never completed). */
  lost: number;
  /**
   * Whether this frame is presented at the current native keep-rate (see {@link StreamUdpPlugin.setKeepFraction}).
   * When false the frame was decimated natively: `data` is empty (its Base64 encode + bridge payload
   * were elided to save CPU), but the event is still delivered so JS can count it. Absent (treated as
   * true) on plugin builds without native decimation.
   */
  present?: boolean;
}

/** Arrival evenness of the audio stream as the device's own socket sees it. */
export interface StreamUdpArrivalStats {
  /** Packets seen since the window opened. */
  packets: number;
  /** Mean inter-arrival gap (ms). The source cadence is 4 ms; well above that means loss. */
  meanGapMs: number;
  /** Longest silence between two packets (ms) — what the jitter buffer has to cover. */
  maxGapMs: number;
  gapsOver20ms: number;
  gapsOver50ms: number;
  /** Most packets delivered back-to-back as one burst. */
  maxClump: number;
  /** Packets missing from the 16-bit wire sequence: real network loss. */
  lostPackets: number;
}

/** Live buffer/underrun stats of the native audio pipeline, from {@link StreamUdpPlugin.readAudioStats}. */
export interface StreamUdpAudioStats {
  /** PCM still queued ahead of the AudioTrack playback head (ms) — the native player buffer depth. */
  bufferedMs: number;
  /** Cumulative AudioTrack underruns (output ran dry) since {@link StreamUdpPlugin.openAudioTrack}. */
  underruns: number;
  /**
   * PCM bytes the pipeline could not play — refused by a full jitter ring, or trimmed off to stop
   * latency creeping after a burst.
   *
   * Separate from {@link underruns}, which counts the opposite failure (the buffer running dry).
   * A stream can break up audibly with zero underruns if it is losing tails here instead, which is
   * exactly why this is reported rather than dropped silently.
   */
  droppedBytes?: number;
  /** Silence the native player had to invent because nothing had arrived (ms). */
  concealedMs?: number;
  /** The jitter cushion alone (ms) — {@link bufferedMs} minus the speaker track's own buffer. */
  jitterBufferMs?: number;
  /**
   * How evenly the stream is arriving at this device, measured natively at the socket.
   *
   * The Ultimate emits one packet every 4 ms, and a wired capture of the same stream showed p99
   * 4.14 ms with zero loss — so a large `maxGapMs` beside a large `maxClump` here means the packets
   * are reaching the app in bursts, which the jitter buffer has to absorb, not a bandwidth problem.
   */
  arrival?: StreamUdpArrivalStats;
  /** What the AudioTrack is actually doing (not what was requested). */
  trackSampleRate?: number;
  trackChannels?: number;
  trackBufferFrames?: number;
  /**
   * Distinct source IPs seen on the audio group. More than one means another machine is streaming
   * into it uninvited — see `streams/foreignSenderGuard`.
   */
  senders?: string[];
  /** Packets the sender filter dropped because they came from another address — see {@link StreamUdpStreamDiagnostics}. */
  rejectedPackets?: number;
  /** The address those dropped packets came from, most recently. */
  lastRejectedSource?: string;
  /** The number of a Wi-Fi sound format that this app cannot decode, while the C64 sends it. */
  unknownSoundFormat?: number;
}

/**
 * What the native sender filter has done to one stream.
 *
 * Read when a mirror that believed it was live goes silent, because a filter pointed at the wrong
 * address of a dual-homed Ultimate produces exactly the same symptoms as a stream that stopped: the
 * socket receives at full rate and every packet is dropped before it is counted as an arrival.
 */
export interface StreamUdpStreamDiagnostics {
  /** Packets dropped because they came from a machine other than {@link expectedSource}. */
  rejectedPackets: number;
  /** The address the dropped packets came from, most recently. Absent when nothing was dropped. */
  lastRejectedSource?: string;
  /** The resolved address the filter is accepting. Absent means the filter is open. */
  expectedSource?: string;
  /** Distinct source IPs seen on this stream's group. */
  senders?: string[];
  /** Datagrams the socket received since it was bound, from any sender and before any filtering or assembly. */
  receivedPackets?: number;
  /** Milliseconds since the socket last received a datagram; absent until one has arrived. */
  msSinceLastPacket?: number;
}

/**
 * What the platform did to this app's audio focus, as the native sink saw it.
 *
 * `duck` is reported for completeness — the pipeline has already attenuated itself by the time the
 * event arrives, because the samples it applies to are native. The rest are decisions only the web
 * layer can take, since it is the only side that knows whether a tune or the mirror is playing.
 */
export type StreamUdpAudioFocusChange = "loss" | "loss-transient" | "duck" | "gain";

export interface StreamUdpAudioFocusEvent {
  change: StreamUdpAudioFocusChange;
}

/** Optional processing applied to everything the phone plays. Every field at its default is a bit-exact bypass. */
export interface StreamUdpAudioProcessing {
  levelling: boolean;
  /** Ten equalizer gains in dB, 31 Hz to 16 kHz. The plugin still accepts bassDb, midDb and trebleDb from older callers. */
  bandsDb: number[];
  stereoWidth: number;
  reverb: number;
}

export interface SpectrumChannelLevel {
  /** Playback output channel, never a SID-chip index. */
  id: "left" | "right" | "mono";
  rmsDb: number;
  peakDb: number;
  clipped: boolean;
}

/** Which moment of the sound a `readSpectrum` call wants, on the native monotonic clock. */
export interface StreamUdpSpectrumRequest {
  /** When the first frame will be shown. */
  targetNanos?: number;
  /** How many frames to return, [stepNanos] apart, starting at the target. Fewer come back when none are ahead. */
  count?: number;
  stepNanos?: number;
  /** Ask for the waveform window in each frame. */
  wave?: boolean;
  /** False skips the spectrum analysis, so a frame carries the level meters and the waveform only. Default true. */
  bands?: boolean;
}

/** One analysis frame of the sound leaving the phone, from {@link StreamUdpPlugin.readSpectrum}. */
export interface StreamUdpSpectrumFrame {
  enabled: boolean;
  /** A pipeline is producing audio right now. */
  active: boolean;
  /** Increments for each new analysis frame, so a poller can skip a frame it already drew. */
  sequence: number;
  sampleRate: number;
  /** Integer dBFS per band (0 is a full-scale sine in that band, floor -100). See `spectrumBands.ts` for the layout. */
  bands: number[];
  /** Per-output-channel measurements; absent only on an older native bridge. */
  channels?: SpectrumChannelLevel[];
  /** The native monotonic clock when the frame was read, in nanoseconds. */
  timestampNanos?: number;
  /** Samples the analysis wanted beyond the newest one held; the bands lag the sound by that much. */
  shortfallSamples?: number;
  /** The bands follow a speaker position, so a later target time returns later sound. */
  aligned?: boolean;
  /** Frames after this one, one step apart, when more than one was asked for and the path can look ahead. */
  ahead?: StreamUdpSpectrumFrame[];
  /** Base64 of 256 signed bytes (full scale is 127), the mean of four mono samples each. Only when `wave` was requested. */
  wave?: string;
  /** False when no rising zero crossing was found, so the window is simply the newest samples. */
  waveTriggered?: boolean;
  peakDb: number;
  rmsDb: number;
  /** True when a sample reached full scale within the last second. */
  clipped: boolean;
}

/**
 * Native UDP receiver bridge (Android `StreamUdpPlugin`). Only used on native platforms —
 * the web/Docker build receives streams through the server's UDP -> WebSocket bridge instead.
 */
export interface StreamUdpPlugin {
  /**
   * `group` (optional) joins a multicast group on the bound port. `assemble` (video only) makes
   * the plugin reassemble VIC datagrams into whole frames natively and emit `videoframe` events
   * instead of per-packet `datagram` events.
   */
  bind(options: {
    name: string;
    port: number;
    group?: string;
    assemble?: boolean;
    /** Accept packets only from this host (name or IPv4); omitted/empty accepts any sender. */
    source?: string;
  }): Promise<StreamUdpBindResult>;
  /**
   * Prepare to receive a stream sent straight to this phone. Returns the IPv4 address this phone
   * uses to reach `host`, and whether `host` answered an ICMP echo. The echo is what puts this phone
   * in the Ultimate's ARP table, which it must be in for the Ultimate to send to it; the call also
   * holds the Wi-Fi radio in low-latency mode so the phone answers the Ultimate's own probe in time.
   */
  prepareUnicast(options: { host: string }): Promise<{ address: string | null; reachable: boolean }>;
  close(options: { name: string }): Promise<void>;
  /**
   * Point an already-bound stream at a different sender, without tearing the socket down.
   *
   * The mirror's groups are multicast and every Ultimate defaults to the same ones, so a second
   * machine streaming into them is received alongside the selected one. For video that is not merely
   * noisy: the two carry independent frame-number spaces, so an unfiltered assembler finishes one
   * machine's frame with the other's lines. The plugin drops a foreign sender's packets before any
   * sequence or frame accounting, so the app shows the right frames without needing the other
   * machine to stop. Called again on a device switch.
   */
  setExpectedSource(options: { name: string; host: string | null }): Promise<void>;
  /**
   * Names the link of the packets that follow on a bound stream, and the address that the C64 sends them from. Without
   * a link the stream takes no packet, which is also so after {@link bind}. Sound over Wi-Fi is unpacked by the plugin,
   * which fills what was lost and hands on 48 kHz stereo packets as an Ethernet stream has them.
   */
  setStreamLink(options: { name: string; link?: "ethernet" | "wifi"; source?: string }): Promise<void>;
  /** Ask `host`'s ident service (UDP 64) for its unique id; no password is sent. Null when nothing answers. */
  identify(options: {
    host: string;
    timeoutMs?: number;
  }): Promise<{ uniqueId: string | null; hostname: string | null; replyFrom: string | null }>;
  /**
   * Set the native keep-rate for an assembled video stream, in permille (0–1000; 1000 = present
   * every frame). The assembler decimates natively — skipping the Base64 encode + bridge of frames
   * that will not be presented — so the governor's frame-rate reduction actually saves CPU.
   */
  setKeepFraction(options: { name: string; permille: number }): Promise<void>;
  /**
   * Open a native low-latency audio sink (Android `AudioTrack`, `PERFORMANCE_MODE_LOW_LATENCY`) for
   * interleaved stereo S16LE PCM at `sampleRate` Hz. Replaces the WebAudio player's ~80 ms lead-in
   * with the AudioTrack's small fast-mixer buffer. All jitter buffering / concealment / batching stay
   * in JS; this sink only plays already-decided PCM. Idempotent: re-opening closes the previous track.
   */
  openAudioTrack(options: {
    sampleRate: number;
    bufferMs?: number;
    /** Ceiling on the jitter ring. On-device playback asks for far more than the mirror. */
    maxRingMs?: number;
    /** HAL bursts in the AudioTrack's own buffer; deeper absorbs player-thread descheduling. */
    trackBursts?: number;
    /** Ring depth before the first sound. Keeps start-up instant on a deep ring. */
    primeMs?: number;
  }): Promise<{ sampleRate: number; bufferMs: number }>;
  /**
   * Read the pipeline's live depth, underruns and arrival evenness — the governor's audio-headroom
   * signal, polled periodically since native (not JS) drives playback. Zeroed if none is open.
   *
   * `reset` starts a fresh arrival-measurement window. The governor's routine poll must not pass it,
   * or it would keep clearing the maxima a diagnostic run is collecting.
   */
  readAudioStats(options?: { reset?: boolean }): Promise<StreamUdpAudioStats>;
  /**
   * Read what the sender filter dropped on one stream, and whose packets those were.
   *
   * Separate from {@link readAudioStats} because video has no audio pipeline to hang stats off, and
   * the video mirror is the surface where a filter mismatch is most visible (a frozen picture under
   * a control that still reads "Watching").
   */
  readStreamDiagnostics(options: { name: string }): Promise<StreamUdpStreamDiagnostics>;
  /**
   * Ask for audio focus again for a sink that is already open.
   *
   * `openAudioTrack` takes focus, but a pause leaves the track open, so a resume has no open call to
   * ride on. Without this, a tune resumed after another app interrupted it played with no focus.
   */
  requestAudioFocus(): Promise<{ granted: boolean }>;
  /** Stop + release the native audio sink. Safe to call when none is open. */
  closeAudioTrack(options?: Record<string, never>): Promise<void>;
  /**
   * Let audio packets keep crossing the bridge while something in JS is analysing them.
   *
   * Once the native sink owns playback, the receive thread feeds the AudioTrack directly and stops
   * emitting `datagram` for audio — that per-packet bridge crossing was pure waste, and removing it
   * is most of the native path's win. The in-app diagnostics (A/V sync, the tone & colour ladder)
   * are the exception: they measure the received stream in JS, so they need the packets back for as
   * long as they are listening. `AvMirrorSession` turns this on while an audio subscriber exists and
   * off again when the last one leaves, so the cost is paid only while a measurement is running.
   */
  setAudioAnalysis(options: { enabled: boolean }): Promise<void>;
  /** Set the optional processing chain. Applies to the open pipeline and to pipelines opened later. */
  setAudioProcessing(options: StreamUdpAudioProcessing): Promise<Record<string, never>>;
  /** Switch the spectrum analyser on or off. It costs nothing while off. */
  setSpectrumEnabled(options: { enabled: boolean }): Promise<Record<string, never>>;
  /** [targetNanos] is the native monotonic time the frame will be shown at; the bands then match the sound heard at that moment. */
  readSpectrum(options?: StreamUdpSpectrumRequest): Promise<StreamUdpSpectrumFrame>;
  addListener(eventName: "datagram", listener: (event: StreamUdpDatagramEvent) => void): Promise<PluginListenerHandle>;
  addListener(
    eventName: "audiofocus",
    listener: (event: StreamUdpAudioFocusEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "videoframe",
    listener: (event: StreamUdpVideoFrameEvent) => void,
  ): Promise<PluginListenerHandle>;
}

export const StreamUdp = registerPlugin<StreamUdpPlugin>("StreamUdp");
