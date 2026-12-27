/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { AudioMirrorState } from "./audioMirrorController";
import { IDLE_STREAM_LINK, type DeviceStreamLinkState } from "./deviceStreamControl";
import type { SenderMismatch } from "./senderMismatch";
import type { GovernorState, GovernorTransition } from "./streamGovernor";
import type { StreamName } from "./streamReceiver";
import type { TelemetrySessionSummary } from "./streamTelemetry";
import type { VideoStandard } from "./vicDecode";
import type { VideoMirrorState } from "./videoMirrorController";

export interface AvMirrorSnapshot {
  /** Which way each stream comes, and who else has it. */
  links: Record<StreamName, DeviceStreamLinkState>;
  /** Why the video was stopped to protect the sound, or null while it was not. Cleared when video starts again. */
  videoPausedForAudio: string | null;
  /** The C64 sends sound that this app cannot decode, or null. */
  soundFormatNotice: string | null;
  audio: {
    state: AudioMirrorState;
    droppedPackets: number;
    error: string | null;
    /** A second Ultimate is streaming into our group and would not stop when asked. */
    foreignSenderNotice: string | null;
    /** The stream is arriving from an address the native sender filter refuses. */
    senderMismatch: SenderMismatch | null;
    reconnecting?: boolean;
  };
  video: {
    state: VideoMirrorState;
    fps: number;
    droppedPackets: number;
    framesLost: number;
    standard: VideoStandard;
    error: string | null;
    /** The stream is arriving from an address the native sender filter refuses. */
    senderMismatch: SenderMismatch | null;
    /** The stream was lost and is being restarted. */
    reconnecting?: boolean;
  };
}

export type AvMirrorFrameHandler = (frame: Uint8Array, height: number, arrivalMs: number) => void;
export type AvMirrorAudioHandler = (samples: Int16Array, arrivalMs: number) => void;
export type AvMirrorListener = (snapshot: AvMirrorSnapshot) => void;

/**
 * Live Stats snapshot (governor + telemetry) — a SEPARATE channel from {@link AvMirrorSnapshot} so
 * existing surfaces keep their lightweight state/health payload and only the Stats screen pays for
 * the richer view. Produced on the low-rate {@link AvMirrorSession.tick} (~4 Hz).
 */
export interface AvStatsSnapshot {
  governor: GovernorState;
  transitions: readonly GovernorTransition[];
  summary: TelemetrySessionSummary;
  /** Instantaneous values captured at the last tick. */
  live: {
    fps: number;
    audioBufferMs: number;
    audioUnderruns: number;
    audioConcealed: number;
    renderResidenceMs: number;
    maxResidenceMs: number;
    presented: number;
    decimated: number;
    backlogReplacements: number;
    completeFrames: number;
    partialConcealed: number;
    repeatedFrames: number;
    framesLost: number;
    /** Video packets lost on the wire, counted from sequence gaps by the VIC assembler. */
    droppedPackets: number;
    /**
     * Audio packets lost on the wire.
     *
     * Separate from `droppedPackets`, and not derivable from it: the two mirrors are separate
     * multicast streams with separate sequence spaces, and video streaming is what costs the audio
     * stream its packets, so the numbers move in opposite directions.
     */
    audioLostPackets: number;
    /**
     * Audio packets the native sender filter refused because they came from another address.
     *
     * Reported beside the loss counters because it is the number that separates a stream that is
     * not arriving from one that is arriving and being thrown away.
     */
    audioRejectedPackets: number;
    standard: VideoStandard;
  };
}

export type AvStatsListener = (snapshot: AvStatsSnapshot) => void;

export const INITIAL_AV_MIRROR_SNAPSHOT: AvMirrorSnapshot = {
  links: { audio: IDLE_STREAM_LINK, video: IDLE_STREAM_LINK },
  videoPausedForAudio: null,
  soundFormatNotice: null,
  audio: { state: "off", droppedPackets: 0, error: null, foreignSenderNotice: null, senderMismatch: null },
  video: {
    state: "off",
    fps: 0,
    droppedPackets: 0,
    framesLost: 0,
    standard: "PAL",
    error: null,
    senderMismatch: null,
  },
};
