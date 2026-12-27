/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Which audio buffer the governor is judged on, and the nominal depth that describes it.
 *
 * Whichever path is closer to running dry is the one to protect — and the nominal has to come from
 * THAT path, or the governor scales its health thresholds for one buffer while reading another. A
 * reported nominal moves the "critical" bar from 25 ms to 0, because a small native buffer is expected
 * rather than starvation; so dropping it while feeding the mirror's shallow depth is exactly how a
 * healthy native buffer gets read as starving.
 *
 * Not academic: the two depths differ by three orders of magnitude by design. On-device playback holds
 * seconds so a busy JS thread cannot starve it; the native mirror sink holds tens of milliseconds so
 * input stays in step. The minimum is therefore almost always the mirror's — which is precisely the
 * case where the nominal used to be dropped.
 *
 * Exported so a test can exercise this decision directly. It was previously inline, and the tests for
 * it reimplemented the arithmetic, which left them green against the unfixed wiring.
 */
export const chooseAudioBufferSignals = (input: {
  localActive: boolean;
  localBufferedMs: number;
  mirrorLive: boolean;
  mirrorBufferedMs: number;
  mirrorNominalBufferMs?: number;
}): { audioBufferMs: number; audioNominalBufferMs?: number } => {
  const mirrorIsTighter = !input.localActive || (input.mirrorLive && input.mirrorBufferedMs <= input.localBufferedMs);
  return mirrorIsTighter
    ? { audioBufferMs: input.mirrorBufferedMs, audioNominalBufferMs: input.mirrorNominalBufferMs }
    : { audioBufferMs: input.localBufferedMs, audioNominalBufferMs: undefined };
};
