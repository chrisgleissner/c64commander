/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Content Explorer capability E — Video Mirror controller.
 *
 * Ties the platform receiver → VicStreamAssembler (or the native onFrame fast path) → a
 * caller-provided frame sink, and drives the device video stream start/stop. Kept as a plain
 * class (deps injected) so the state machine, cadence throttle, coalescing present-queue and fps
 * counter are unit tested without React, a real socket, or a canvas.
 *
 * Presentation model (spec §6/§7.6/§16.3). A completed frame is not rendered inline; it is handed
 * to a coalescing **present queue** of depth one: only the newest ready frame survives to the next
 * present tick, so under a renderer backlog the pipeline **presents the newest frame and drops the
 * stale ones** instead of accumulating lag. This also means a frame that will not be displayed is
 * never decoded/blitted (§1.4). The present tick is an injected scheduler:
 *   - default = synchronous (present immediately — identical to the historical per-frame behaviour);
 *   - production = requestAnimationFrame (coalesce to the display refresh);
 *   - tests = a manual pump (drive bursts deterministically).
 *
 * Every completed source frame is accounted for in exactly one category (§2, never one generic
 * "dropped"): PRESENTED, intentional cadence DECIMATION (the throttle/governor divisor),
 * renderer-BACKLOG replacement (superseded before it could be presented), or frames LOST on the
 * wire (a frame whose last-line packet never arrived — counted by the assembler / native plugin).
 */

import { addLog } from "@/lib/logging";
import { VicStreamAssembler, parseVicHeader } from "./vicStream";
import { videoStandardForHeight, type VideoStandard } from "./vicDecode";
import { createStreamReceiver, type StreamReceiver, type StreamReceiverOptions } from "./streamReceiver";
import type { StreamLink } from "./streamLink";
import { StreamArrivalWatchdog } from "./streamArrivalWatchdog";
import { describeSenderMismatch, detectSenderMismatch, type SenderMismatch } from "./senderMismatch";
import { recordStreamStartResult, recordStreamStopped } from "@/lib/connection/connectionHelpState";
import { describeReceiverOpenFailure, describeStreamStartFailure } from "./streamStartFailure";

export type VideoMirrorState = "off" | "connecting" | "live" | "error";

/** Max in-flight frame-start entries kept (a frame whose last line is lost never completes). */
const FRAME_START_CAP = 12;

/** Default present-queue residence budget (ms) beyond which a presented frame is flagged late. */
export const DEFAULT_MAX_PRESENTATION_AGE_MS = 120;

/**
 * Health/fps snapshot broadcasts are coalesced to at most one per this interval (~10 Hz). The
 * snapshot changes on every completed frame (~50/s), and broadcasting each one re-renders every
 * subscriber 50×/s for no user benefit — HIL showed this per-frame React churn, not the frame
 * decode, was the bulk of the video CPU. State/error transitions bypass the throttle.
 */
export const SNAPSHOT_EMIT_INTERVAL_MS = 100;

/** Monotonic presentation clock; falls back to Date.now where performance is absent. */
const perfNow = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** Clamp a keep-fraction into (0, 1]. 0 or negative would stall video entirely, so floor above 0. */
const clampFraction = (fraction: number): number => {
  if (!Number.isFinite(fraction) || fraction >= 1) return 1;
  return fraction <= 0 ? 0.01 : fraction;
};

export interface VideoMirrorSnapshot {
  state: VideoMirrorState;
  /** Actual PRESENTED frame rate (frames rendered in the last ~1s), spec §12.1. */
  fps: number;
  droppedPackets: number;
  /** Frames LOST — gaps in the VIC frame-number sequence (a frame whose last-line packet never arrived). */
  framesLost: number;
  /** Source frames intentionally not presented by the cadence divisor (throttle/governor). Not a defect. */
  decimated: number;
  /** Ready frames superseded by a newer one before they could be presented (renderer-backlog replacement). */
  backlogReplacements: number;
  /** Frames actually handed to the sink (presented). */
  presented: number;
  /** Source frames received COMPLETE (no missing packets). §9.1 slot outcome. */
  completeFrames: number;
  /**
   * Frames whose assembly had missing line packets → the gaps retain the PREVIOUS frame's pixels
   * (temporal region concealment; the assembler never clears its buffer). §9 partial concealment.
   */
  partialConcealed: number;
  /**
   * Whole source frames LOST (never completed) → the previous frame is held on the canvas (a
   * deliberate temporal repeat). Ensures every source slot has an outcome (§9.1 / no unexplained gaps).
   */
  repeatedFrames: number;
  /** Most recent present-queue residence (ms, presentation clock): ready → presented. */
  renderResidenceMs: number;
  /** Max present-queue residence since start (ms) — the video queue-age bound telemetry (§6). */
  maxResidenceMs: number;
  /** Video standard detected from the actual received frame height (PAL 272 / NTSC 240). */
  standard: VideoStandard;
  error: string | null;
  /**
   * The stream is arriving from an address the native filter is not accepting.
   *
   * Set only when a live stream went silent AND the plugin was dropping packets at that moment, so
   * it explains the silence rather than merely noting a second sender. Carries the address the
   * one-tap recovery adopts.
   */
  senderMismatch: SenderMismatch | null;
  /** The stream was lost and the session is restarting it; the error text says so. */
  reconnecting?: boolean;
}

/** What is known about a stream that went silent, for the log and for the restart decision. */
export interface VideoStreamLossInfo {
  silentMs: number;
  liveForMs: number;
  /** Whether any packet arrived. */
  arrived: boolean;
  lastFps: number;
  framesPresented: number;
  framesLost: number;
  droppedPackets: number;
  pageHidden: boolean;
}

export const VIDEO_RECONNECTING_MESSAGE = "Video lost, reconnecting…";
export const VIDEO_STOPPED_ARRIVING_MESSAGE = "The video stream stopped arriving.";
export const VIDEO_STREAMING_ELSEWHERE_MESSAGE =
  "The C64 is sending its picture to another app. Select Watch to take it back.";

export interface VideoMirrorDeps {
  /** Called when a live stream went silent. Returns true when the owner is restarting it. */
  onStreamLost?: (info: VideoStreamLossInfo) => boolean;
  /** This phone's frames arrived again after the stream was left to another client, so the device still sends here. */
  onStreamReclaimed?: () => void;
  createReceiver?: (options: StreamReceiverOptions) => StreamReceiver;
  startStream: (name: "video", destination: string) => Promise<unknown>;
  stopStream: (name: "video") => Promise<unknown>;
  onChange: (snapshot: VideoMirrorSnapshot) => void;
  /** The device the user selected — the address the sender filter was aimed at. */
  expectedSenderHost?: () => string | null;
  /**
   * Frame sink: receives a full 52224-byte VIC frame, the detected frame height
   * (PAL 272 / NTSC 240) and the wire-arrival timestamp (ms) of the frame's FIRST datagram — for
   * every PRESENTED frame. Frame-start (top of frame) is used because the av-sync tone gate opens
   * at the top raster line, so the video pop and the audio tone onset share the same wire instant.
   */
  renderFrame?: (frame: Uint8Array, height: number, arrivalMs: number) => void;
  /** Present every Nth assembled frame (default 1 = every frame). Overridden at runtime by the governor. */
  frameThrottle?: number;
  /** Injected present scheduler (default synchronous). Production wires requestAnimationFrame. */
  schedulePresent?: (present: () => void) => void;
  /** Present-queue residence budget (ms) above which a presented frame is flagged late. */
  maxPresentationAgeMs?: number;
  /** Injectable presentation clock (defaults to performance.now / Date.now). */
  now?: () => number;
}

interface PendingFrame {
  frame: Uint8Array;
  height: number;
  arrivalMs: number;
  readyMs: number;
}

export class VideoMirrorController {
  private receiver: StreamReceiver | null = null;
  /** Notices that the multicast video stopped arriving; a bound socket reports nothing when it does. */
  private readonly arrivalWatchdog = new StreamArrivalWatchdog({
    now: () => this.now(),
    onStale: (silentMs) => this.reportStreamWentSilent(silentMs),
    onQuietStart: () => void this.lookForRefusedSender(),
  });
  private assembler = new VicStreamAssembler();
  private snapshot: VideoMirrorSnapshot = {
    state: "off",
    fps: 0,
    droppedPackets: 0,
    framesLost: 0,
    decimated: 0,
    backlogReplacements: 0,
    presented: 0,
    completeFrames: 0,
    partialConcealed: 0,
    repeatedFrames: 0,
    renderResidenceMs: 0,
    maxResidenceMs: 0,
    standard: "PAL",
    error: null,
    senderMismatch: null,
  };
  private readonly frameStartByNum = new Map<number, number>();
  private renderTimes: number[] = [];
  /** Coalescing present queue of depth one (§7.6): only the newest ready frame survives. */
  private pending: PendingFrame | null = null;
  private presentScheduled = false;
  private decimated = 0;
  private backlogReplacements = 0;
  private presented = 0;
  private completeFrames = 0;
  private partialConcealed = 0;
  private repeatedFrames = 0;
  /** Cumulative dropped/lost at the previous completed frame, for per-frame slot classification. */
  private prevDroppedPackets = 0;
  private prevFramesLost = 0;
  private maxResidenceMs = 0;
  private wholePicturesOnly = false;
  /** The governor's requested keep-fraction (0,1]. Realised natively when the transport supports it. */
  private requestedKeepFraction: number;
  /** JS-side keep-fraction, (0,1]. 1 when the native transport decimates; else = requested. */
  private keepFraction: number;
  /** Phase accumulator for deterministic JS-side fractional decimation (Bresenham-style). */
  private presentPhase = 0;
  private readonly maxPresentationAgeMs: number;
  private readonly schedulePresent: (present: () => void) => void;
  private readonly now: () => number;

  constructor(private readonly deps: VideoMirrorDeps) {
    this.requestedKeepFraction = clampFraction(1 / Math.max(1, Math.floor(deps.frameThrottle ?? 1)));
    this.keepFraction = this.requestedKeepFraction;
    this.maxPresentationAgeMs = deps.maxPresentationAgeMs ?? DEFAULT_MAX_PRESENTATION_AGE_MS;
    // Default scheduler is synchronous: present immediately, preserving the historical per-frame path.
    this.schedulePresent = deps.schedulePresent ?? ((present) => present());
    this.now = deps.now ?? perfNow;
  }

  /** Over Wi-Fi a picture arrives whole or not at all, so a lost packet costs the picture before the one that arrives. */
  setLink(link: StreamLink | null): void {
    this.wholePicturesOnly = link === "wifi";
  }

  getSnapshot(): VideoMirrorSnapshot {
    return this.snapshot;
  }

  /**
   * Set the fraction of source frames to present, (0,1] (the governor drives this). 1 = every source
   * frame, 0.5 = half, 0.25 = a quarter, 0.73 = ~73%. Realised by a phase-accumulator decimator, so
   * the discrete cases reduce to exact every-Nth cadence and fractional targets average correctly.
   */
  setKeepFraction(fraction: number): void {
    this.requestedKeepFraction = clampFraction(fraction);
    this.applyCadence();
  }

  /** Back-compat: set an integer cadence divisor (N ⇒ present every Nth frame ⇒ keepFraction 1/N). */
  setFrameThrottle(divisor: number): void {
    this.setKeepFraction(1 / Math.max(1, Math.floor(divisor)));
  }

  /**
   * Apply the requested cadence: prefer NATIVE decimation (the transport skips the Base64 encode +
   * bridge of unpresented frames — the real CPU win) and then present every frame JS receives;
   * otherwise decimate in JS. Re-applied on start once the receiver exists.
   */
  private applyCadence(): void {
    const native = this.receiver?.setNativeCadence;
    // Native decimation applies ONLY when the receiver reports it did (assembly on). When the
    // native-assembly escape hatch is off, setNativeCadence returns false — fall back to JS
    // decimation so Auto/50%/25% still cap the rate instead of silently rendering every frame.
    const requested = this.requestedKeepFraction;
    const nativeDecimating = native
      ? native.call(this.receiver, requested, () => {
          if (this.requestedKeepFraction === requested) this.keepFraction = requested;
        })
      : false;
    this.keepFraction = nativeDecimating ? 1 : requested;
  }

  /** Integer divisor view of the current keep-fraction (1/fraction, rounded) — for existing callers. */
  get frameThrottle(): number {
    return Math.max(1, Math.round(1 / this.requestedKeepFraction));
  }

  get keepFractionValue(): number {
    return this.keepFraction;
  }

  private lastEmitMs = -Infinity;
  private liveSinceMs = 0;
  /** A start was sent and no other client has since been found holding the stream; see the audio controller. */
  private deviceStreamOwned = false;
  /** The stream was left to another client; frames arriving again prove the device still sends it here. */
  private leftToOtherClient = false;

  private update(patch: Partial<VideoMirrorSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    if (patch.state !== undefined || patch.error !== undefined) {
      recordStreamStopped(
        "video",
        this.snapshot.state === "error" && this.snapshot.error === VIDEO_STOPPED_ARRIVING_MESSAGE,
      );
    }
    // Always keep getSnapshot() current (above); throttle only the React BROADCAST. State/error
    // transitions emit immediately; per-frame health/fps updates coalesce to ~10 Hz. Stats reads
    // live via the session tick, so it does not lose freshness.
    const important = patch.state !== undefined || patch.error !== undefined || patch.senderMismatch !== undefined;
    const now = this.now();
    if (important || now - this.lastEmitMs >= SNAPSHOT_EMIT_INTERVAL_MS) {
      this.lastEmitMs = now;
      this.deps.onChange(this.snapshot);
    }
  }

  /**
   * A complete frame is ready (from the native fast path or JS assembly). Update health for EVERY
   * frame, then either intentionally decimate it (cadence divisor) or enqueue it for coalesced
   * presentation. `arrivalMs` is the frame-start wire time; health counters always advance so
   * dropped/lost stay live even for decimated frames.
   */
  private handleCompletedFrame(
    frame: Uint8Array,
    height: number,
    arrivalMs: number,
    droppedPackets: number,
    framesLost: number,
    present = true,
  ): void {
    const standard = videoStandardForHeight(height);
    // Presentation-slot accounting (§9.1): classify this source frame, and account for any whole
    // source frames LOST just before it as repeats (the previous frame is held on the canvas). These
    // classify every source slot so there are no unexplained missing presentation slots (§16.3).
    const deltaLost = Math.max(0, framesLost - this.prevFramesLost);
    const deltaDropped = Math.max(0, droppedPackets - this.prevDroppedPackets);
    this.prevFramesLost = framesLost;
    this.prevDroppedPackets = droppedPackets;
    this.repeatedFrames += deltaLost;
    if (deltaDropped > 0 && !this.wholePicturesOnly) this.partialConcealed += 1;
    else this.completeFrames += 1;

    // Native decimation: the transport already decided to skip this frame (payload elided). Count it
    // as intentional cadence decimation and render nothing — the JS cadence is a no-op (keepFraction 1).
    if (present === false) {
      this.decimated += 1;
      this.update({ droppedPackets, framesLost, decimated: this.decimated, standard, ...this.slotCounts() });
      return;
    }
    // JS-side fractional cadence (web path, or native transport that isn't decimating): accumulate
    // the keep-fraction and present when it crosses 1 (subtract 1, keeping the remainder so the
    // long-run average equals the target). A small epsilon absorbs float error (0.1×10 lands one).
    this.presentPhase += this.keepFraction;
    if (this.presentPhase + 1e-9 < 1) {
      // Intentional cadence decimation — not a defect, counted separately (§2/§16.3).
      this.decimated += 1;
      this.update({ droppedPackets, framesLost, decimated: this.decimated, standard, ...this.slotCounts() });
      return;
    }
    this.presentPhase -= 1;
    this.enqueueForPresent({ frame, height, arrivalMs, readyMs: this.now() });
    this.update({ droppedPackets, framesLost, standard, ...this.slotCounts() });
  }

  /** The presentation-slot classification counters (§9.1), for the snapshot patch. */
  private slotCounts(): Pick<VideoMirrorSnapshot, "completeFrames" | "partialConcealed" | "repeatedFrames"> {
    return {
      completeFrames: this.completeFrames,
      partialConcealed: this.partialConcealed,
      repeatedFrames: this.repeatedFrames,
    };
  }

  /** Coalesce into the depth-one present queue; a superseded ready frame is a backlog replacement. */
  private enqueueForPresent(next: PendingFrame): void {
    if (this.pending) this.backlogReplacements += 1; // previous ready frame never got presented
    this.pending = next;
    if (!this.presentScheduled) {
      this.presentScheduled = true;
      this.schedulePresent(() => this.present());
    }
  }

  /** Present the newest ready frame (drop-late is implicit: only the newest survives the queue). */
  private present(): void {
    this.presentScheduled = false;
    const frame = this.pending;
    this.pending = null;
    if (!frame || this.snapshot.state === "off") return;
    const residence = Math.max(0, this.now() - frame.readyMs);
    if (residence > this.maxResidenceMs) this.maxResidenceMs = residence;
    this.deps.renderFrame?.(frame.frame, frame.height, frame.arrivalMs);
    this.presented += 1;
    const fps = this.recordRenderedFrame();
    this.update({
      fps,
      presented: this.presented,
      backlogReplacements: this.backlogReplacements,
      renderResidenceMs: residence,
      maxResidenceMs: this.maxResidenceMs,
    });
  }

  /** Record a presented frame and return the frame count in the last ~1s (actual presented fps). */
  private recordRenderedFrame(): number {
    const now = this.now();
    this.renderTimes.push(now);
    const cutoff = now - 1000;
    while (this.renderTimes.length > 0 && this.renderTimes[0] < cutoff) this.renderTimes.shift();
    return this.renderTimes.length;
  }

  async start(): Promise<void> {
    if (this.snapshot.state === "connecting" || this.snapshot.state === "live") return;
    this.leftToOtherClient = false;
    this.assembler.reset();
    this.resetPresentation();
    this.update({
      state: "connecting",
      error: null,
      reconnecting: false,
      senderMismatch: null,
      fps: 0,
      droppedPackets: 0,
      framesLost: 0,
      decimated: 0,
      backlogReplacements: 0,
      presented: 0,
      completeFrames: 0,
      partialConcealed: 0,
      repeatedFrames: 0,
      renderResidenceMs: 0,
      maxResidenceMs: 0,
    });
    // A session that ended in "error" still holds its native receiver, which keeps decoding every frame.
    const failedReceiver = this.receiver;
    this.receiver = null;
    failedReceiver?.close();

    const receiver = (this.deps.createReceiver ?? createStreamReceiver)({ name: "video" });
    this.receiver = receiver;

    receiver.onStateChange((connection) => {
      if (this.receiver !== receiver) return;
      if (connection === "open") {
        this.liveSinceMs = this.now();
        this.update({ state: "live" });
        this.arrivalWatchdog.start();
      } else if (connection === "error") {
        this.arrivalWatchdog.stop();
        this.update({ state: "error", error: "Lost the video stream connection." });
      } else if (connection === "closed" && this.snapshot.state !== "off") {
        this.arrivalWatchdog.stop();
        this.update({ state: "off" });
      }
    });

    // Native fast path: the Android plugin reassembles VIC datagrams into whole frames and crosses
    // the Capacitor bridge once per FRAME (~50/s) instead of once per PACKET (~3400/s). When the
    // receiver assembles frames it fires `onFrame`; otherwise it fires `onDatagram` and we assemble
    // in JS. Only one path is active per receiver, so registering both is safe.
    receiver.onFrame?.((frame, height, arrivalMs, droppedPackets, framesLost, present) => {
      // Drop a late frame that crosses the Capacitor bridge AFTER stop()/restart swapped the receiver
      // out: close() is fire-and-forget, so a `videoframe` already queued would otherwise push a
      // non-zero fps/framesLost into an off-state snapshot (and the shared session other surfaces read).
      if (this.receiver !== receiver) return;
      this.arrivalWatchdog.noteArrival();
      this.reclaimStreamIfLeftToOtherClient();
      this.handleCompletedFrame(frame, height, arrivalMs, droppedPackets, framesLost, present);
    });
    // Push the current governor cadence to the native transport now that the receiver exists (so a
    // decimating build skips the encode+bridge of unpresented frames from the start).
    this.applyCadence();

    receiver.onDatagram((bytes, arrivalMs) => {
      // A datagram from a receiver already swapped out by stop()/restart must not mutate the snapshot
      // (nor feed the assembler for the new session), same as the onFrame guard above.
      if (this.receiver !== receiver) return;
      this.arrivalWatchdog.noteArrival();
      this.reclaimStreamIfLeftToOtherClient();
      // Stamp each frame with the EARLIEST wire arrival of any of its packets (keyed by the VIC
      // frame number), so cross-frame reordering cannot skew the frame-start time the analyzer uses.
      const header = parseVicHeader(bytes);
      const frameNum = header ? header.frame : -1;
      const prevStart = this.frameStartByNum.get(frameNum);
      if (prevStart === undefined || arrivalMs < prevStart) this.frameStartByNum.set(frameNum, arrivalMs);

      const frame = this.assembler.ingest(bytes);
      if (!frame) return;
      const frameArrivalMs = this.frameStartByNum.get(frameNum) ?? arrivalMs;
      this.frameStartByNum.delete(frameNum);
      while (this.frameStartByNum.size > FRAME_START_CAP) {
        const oldest = this.frameStartByNum.keys().next().value;
        if (oldest === undefined) break;
        this.frameStartByNum.delete(oldest);
      }
      this.handleCompletedFrame(
        frame,
        this.assembler.frameHeight,
        frameArrivalMs,
        this.assembler.stats.droppedPackets,
        this.assembler.stats.lostFrames,
      );
    });

    let socketOpen = false;
    try {
      await receiver.ready?.(); // native binds a UDP socket first, learning its destination
      // Without one, the start would only take the stream from whoever has it.
      if (!receiver.destination) throw new Error("This device cannot receive a stream");
      socketOpen = true;
      // Owned before the reply: a start that timed out may still have reached the device.
      this.deviceStreamOwned = true;
      await this.deps.startStream("video", receiver.destination);
      recordStreamStartResult("video", null);
    } catch (error) {
      recordStreamStartResult("video", error);
      addLog("warn", socketOpen ? "Video Mirror: device stream start failed" : "Video Mirror: receive socket failed", {
        error: (error as Error)?.message ?? String(error),
      });
      const reason = socketOpen
        ? await describeStreamStartFailure(error, "video")
        : describeReceiverOpenFailure("video");
      await this.stop();
      this.update({
        state: "error",
        error: reason,
      });
    }
  }

  /**
   * The stream went quiet while the mirror still believed it was live.
   *
   * Reported as an error rather than silently switched off: the picture the user is looking at is
   * frozen, and "Watching" over a frozen picture is the one outcome that sends them to look at the
   * C64, the cable and the device instead of at the network.
   */
  private reportStreamWentSilent(silentMs: number): void {
    if (this.snapshot.state !== "live") return;
    const info: VideoStreamLossInfo = {
      silentMs: Math.round(silentMs),
      liveForMs: Math.round(this.now() - this.liveSinceMs),
      arrived: this.arrivalWatchdog.arrived,
      lastFps: this.snapshot.fps,
      framesPresented: this.presented,
      framesLost: this.snapshot.framesLost,
      droppedPackets: this.snapshot.droppedPackets,
      pageHidden: typeof document !== "undefined" && document.visibilityState === "hidden",
    };
    addLog("warn", "Video Mirror: no video arrived for long enough to call the stream lost", { ...info });
    const reconnecting = this.deps.onStreamLost?.(info) === true;
    this.update({
      state: "error",
      error: reconnecting ? VIDEO_RECONNECTING_MESSAGE : VIDEO_STOPPED_ARRIVING_MESSAGE,
      reconnecting,
    });
    // Reported first, diagnosed second: the plugin read crosses the bridge, and a call that never
    // answers must not be able to leave the silence unreported.
    void this.diagnoseSilence();
  }

  /** No restart will follow a lost stream: replace "reconnecting" with the plain fact. */
  abandonReconnect(): void {
    if (this.snapshot.state !== "error" || !this.snapshot.reconnecting) return;
    this.update({ reconnecting: false, error: VIDEO_STOPPED_ARRIVING_MESSAGE });
  }

  /** The device answers but streams to another client: say so instead of the plain loss. */
  reportStreamingElsewhere(): void {
    if (this.snapshot.state !== "error") return;
    this.deviceStreamOwned = false;
    this.leftToOtherClient = true;
    this.update({ reconnecting: false, error: VIDEO_STREAMING_ELSEWHERE_MESSAGE });
  }

  /**
   * Frames arrived after the stream was left to another client: the device still sends to this phone,
   * so the loss was the network. Take the stream back as this phone's, so Stop ends it.
   */
  private reclaimStreamIfLeftToOtherClient(): void {
    if (!this.leftToOtherClient || this.snapshot.state !== "error") return;
    this.leftToOtherClient = false;
    addLog("info", "Video Mirror: packets arrived again after the stream was left to another client");
    this.deviceStreamOwned = true;
    this.liveSinceMs = this.now();
    this.update({ state: "live", error: null, reconnecting: false });
    this.arrivalWatchdog.start();
    this.arrivalWatchdog.noteArrival();
    this.deps.onStreamReclaimed?.();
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
    addLog("info", "Video Mirror: sender filter state after the stream went silent", {
      senders: diagnostics?.senders ?? null,
      rejectedPackets: diagnostics?.rejectedPackets ?? null,
      expectedSource: diagnostics?.expectedSource ?? null,
      receivedPackets: diagnostics?.receivedPackets ?? null,
      msSinceLastPacket: diagnostics?.msSinceLastPacket ?? null,
    });
    const mismatch = detectSenderMismatch(diagnostics, this.deps.expectedSenderHost?.() ?? null);
    if (!mismatch) return;
    addLog("warn", "Video Mirror: the stream is arriving from an address the sender filter refuses", {
      source: mismatch.source,
      expected: mismatch.expected,
      rejectedPackets: mismatch.rejectedPackets,
    });
    this.update({ error: describeSenderMismatch(mismatch, "video"), senderMismatch: mismatch, reconnecting: false });
  }

  /** Nothing has arrived since the start: report a refused sender now rather than after the full timeout. */
  private async lookForRefusedSender(): Promise<void> {
    const receiver = this.receiver;
    const diagnostics = (await receiver?.readDiagnostics?.()) ?? null;
    if (this.receiver !== receiver || this.snapshot.state !== "live") return;
    const mismatch = detectSenderMismatch(diagnostics, this.deps.expectedSenderHost?.() ?? null);
    if (!mismatch) return;
    addLog("info", "Video Mirror: a new stream is arriving from an address the sender filter refuses", {
      source: mismatch.source,
      expected: mismatch.expected,
      rejectedPackets: mismatch.rejectedPackets,
    });
    this.update({ senderMismatch: mismatch });
  }

  /**
   * Accept the machine that is actually sending, on the socket that is already bound.
   *
   * The assembler is reset with it: the frames it holds were built from packets the filter was
   * about to start refusing, so continuing to complete them would mix two frame-number spaces.
   */
  async adoptSender(source: string): Promise<void> {
    const receiver = this.receiver;
    if (!receiver?.setExpectedSource || this.snapshot.state === "off") return;
    await receiver.setExpectedSource(source);
    if (this.receiver !== receiver) return;
    this.assembler.reset();
    this.update({ state: "live", error: null, senderMismatch: null });
    this.arrivalWatchdog.start();
  }

  private async stopDeviceStream(): Promise<void> {
    try {
      await this.deps.stopStream("video");
      this.deviceStreamOwned = false;
    } catch (error) {
      // The Ultimate may still be sending to the shared multicast group, so this is not ignorable.
      addLog("warn", "Video Mirror: device stream stop failed; the device may still be streaming", {
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
    }
  }

  private resetPresentation(): void {
    this.presentPhase = 0;
    this.frameStartByNum.clear();
    this.renderTimes = [];
    this.pending = null;
    this.presentScheduled = false;
    this.decimated = 0;
    this.backlogReplacements = 0;
    this.presented = 0;
    this.completeFrames = 0;
    this.partialConcealed = 0;
    this.repeatedFrames = 0;
    this.prevDroppedPackets = 0;
    this.prevFramesLost = 0;
    this.maxResidenceMs = 0;
  }

  async stop(): Promise<void> {
    this.arrivalWatchdog.stop();
    this.leftToOtherClient = false;
    if (this.deviceStreamOwned) await this.stopDeviceStream();
    else addLog("info", "Video Mirror: releasing only the phone's side; this phone does not hold the device stream");
    this.receiver?.close();
    this.receiver = null;
    this.assembler.reset();
    this.resetPresentation();
    this.update({
      state: "off",
      fps: 0,
      framesLost: 0,
      decimated: 0,
      backlogReplacements: 0,
      presented: 0,
      completeFrames: 0,
      partialConcealed: 0,
      repeatedFrames: 0,
      renderResidenceMs: 0,
      maxResidenceMs: 0,
      error: null,
      reconnecting: false,
      senderMismatch: null,
    });
  }
}
