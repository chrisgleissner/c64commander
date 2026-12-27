/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

import android.util.Log

/**
 * Per-second frame-progression measurement (the c64stream network/obs-CSV analysis, delivered
 * through logcat). One `Log.i` a second reports packets/s, frames/s and cumulative drops so a
 * `adb logcat -s StreamUdpPlugin` capture shows the wire rate and whether the pipeline keeps up.
 */
internal class StreamRateLog(private val logTag: String, private val name: String, private val mode: String) {
  private var windowStartNanos = 0L
  private var packets = 0
  private var frames = 0

  fun record(arrivalNanos: Long, framesCompleted: Int, dropped: Int, lost: Int) {
    if (windowStartNanos == 0L) windowStartNanos = arrivalNanos
    packets += 1
    frames += framesCompleted
    val elapsed = arrivalNanos - windowStartNanos
    if (elapsed >= 1_000_000_000L) {
      val secs = elapsed / 1_000_000_000.0
      Log.i(
        logTag,
        "progression name=$name mode=$mode fps=%.1f pkts/s=%.0f dropped=%d lost=%d".format(
          frames / secs,
          packets / secs,
          dropped,
          lost,
        ),
      )
      windowStartNanos = arrivalNanos
      packets = 0
      frames = 0
    }
  }
}
