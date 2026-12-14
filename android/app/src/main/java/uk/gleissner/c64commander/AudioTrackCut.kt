/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.media.AudioTrack
import android.os.Build
import android.util.Log

/** Longer than one mix period (1920 frames at 48 kHz on the phones measured), so the pause ramp completes. */
private const val CUT_RAMP_NANOS = 45_000_000L

/**
 * Drop what [track] holds and start it again: pause, let the mixer ramp the outgoing audio down, then flush
 * and play. AudioFlinger fades a pausing track over one mix period, so the cut does not click; flushed at
 * once, the ramp could be cut short. A failure is logged and leaves what the track holds to play out.
 *
 * A flushed track restarts only once its whole buffer, ~2 s for on-device playback, is full again, and the
 * next tune was silent for that long; from API 31 it restarts after [restartAfterFrames] instead.
 */
internal fun cutAudioTrack(track: AudioTrack, clock: PipelineClock, restartAfterFrames: Int, sdkInt: Int) {
  try {
    track.pause()
    clock.park(CUT_RAMP_NANOS)
    track.flush()
    if (sdkInt >= Build.VERSION_CODES.S) track.startThresholdInFrames = restartAfterFrames
    track.play()
  } catch (error: Exception) {
    Log.w("AudioTrackCut", "AudioTrack cut failed; what it holds plays out", error)
  }
}
