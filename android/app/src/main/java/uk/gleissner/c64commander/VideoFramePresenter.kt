/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

import android.util.Base64

/**
 * Hands complete pictures to the web layer, for both links alike: keeps the cadence that the frame-rate governor asks
 * for, and sends only the lines that changed. Ethernet pictures come from the receive thread, Wi-Fi ones from the decoder.
 */
internal class VideoFramePresenter(
    private val name: String,
    /** The share of the frames to show, in permille. */
    private val keepPermille: () -> Int,
    private val emit: (String, String, Double, Int, Int, Int, Boolean, Int, Int) -> Unit,
) {
  private val delta = VicFrameDelta(VicFormat.BYTES_PER_LINE, VicFormat.BYTES_PER_FRAME)

  // Bresenham phase accumulator (permille units) for the cadence decimation.
  private var phase = 0

  /** Whether the cadence shows the next frame. Asked once per frame, before any work is spent on it. */
  @Synchronized
  fun claimNext(): Boolean {
    phase += keepPermille()
    if (phase < 1000) return false
    phase -= 1000
    return true
  }

  @Synchronized
  fun show(frame: ByteArray, height: Int, startNanos: Long, dropped: Int, lost: Int) {
    val span = delta.next(frame, height)
    val bytes = span.bytes(VicFormat.BYTES_PER_LINE, VicFormat.BYTES_PER_FRAME)
    val encoded = if (bytes.isEmpty()) "" else Base64.encodeToString(frame, bytes.first, bytes.count(), Base64.NO_WRAP)
    emit(name, encoded, startNanos / NANOS_PER_MS, height, dropped, lost, true, span.firstLine, span.lineCount)
  }

  /** A tiny event for a frame that is not shown, so that the web layer still counts it. */
  fun skip(height: Int, startNanos: Long, dropped: Int, lost: Int) =
      emit(name, "", startNanos / NANOS_PER_MS, height, dropped, lost, false, 0, 0)

  private companion object {
    const val NANOS_PER_MS = 1_000_000.0
  }
}
