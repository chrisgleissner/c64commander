/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * Doubles the rate of 24 kHz stereo sound with a half-band filter of 16 taps, which delays it by a third of a
 * millisecond. `halfbandUpsampler.ts` is the TypeScript twin.
 */
internal class HalfbandUpsampler {
  /** The last `TAPS - 1` pairs of the packet before. */
  private val tail = ShortArray(2 * (TAPS - 1))
  private var primed = false

  fun process(samples: ShortArray): ShortArray {
    if (samples.isEmpty()) return samples
    if (!primed) {
      // As if the first pair had been there before, so that the sound does not start with a step.
      for (index in tail.indices) tail[index] = samples[index and 1]
      primed = true
    }
    val joined = tail + samples
    val out = ShortArray(2 * samples.size)
    for (index in samples.indices) {
      var sum = 0.0
      for (tap in 0 until TAPS) sum += MIDPOINT_TAPS[tap] * joined[index + 2 * tap]
      val channel = index and 1
      val at = 2 * (index - channel) + channel
      out[at] = joined[index + TAPS - 2]
      out[at + 2] = clampSample(sum)
    }
    joined.copyInto(tail, 0, joined.size - tail.size)
    return out
  }

  fun reset() {
    primed = false
  }

  companion object {
    private const val TAPS = 16

    /** The taps for the new samples between two old ones: a windowed sinc, scaled so that a constant stays the same. */
    private val MIDPOINT_TAPS =
        DoubleArray(TAPS) { index ->
              val distance = index - (TAPS - 1) / 2.0
              val window = cos(PI * distance / (TAPS + 1))
              sin(PI * distance) / (PI * distance) * window * window
            }
            .let { taps -> DoubleArray(TAPS) { taps[it] / taps.sum() } }

    fun clampSample(value: Double): Short = Math.round(value).coerceIn(-32768L, 32767L).toShort()
  }
}
