/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

import kotlin.math.abs
import kotlin.math.sqrt
import uk.gleissner.c64commander.HalfbandUpsampler.Companion.clampSample

/**
 * Fills the gaps that lost packets leave in 48 kHz stereo sound.
 *
 * The sound of the last 20 ms goes on with the period, from 2 to 80 ms, that matches it best. It fades to silence
 * over 40 ms and blends into the next sound over 2 ms, and no side of it gets louder than it was in those 20 ms. A gap
 * keeps its length. `lostSoundFiller.ts` is the TypeScript twin.
 *
 * [AudioPipeline.concealLostPackets] serves the Ethernet stream, whose gaps are mostly one packet of 4 ms. It looks
 * for a period of at most 12 ms in what the ring still holds, which is too little for the 8 ms and more that a lost
 * Wi-Fi packet takes with it.
 */
internal class LostSoundFiller {
  /** The newest sound, oldest pair first; the last [known] pairs are valid. */
  private val history = ShortArray(2 * HISTORY_PAIRS)
  private var known = 0

  /** Notes sound that follows without a gap and returns it unchanged. */
  fun append(next: ShortArray): ShortArray {
    val keep = history.size - next.size
    if (keep > 0) {
      System.arraycopy(history, next.size, history, 0, keep)
      System.arraycopy(next, 0, history, keep, next.size)
    } else {
      System.arraycopy(next, -keep, history, 0, history.size)
    }
    known = minOf(HISTORY_PAIRS, known + next.size / 2)
    return next
  }

  /** Notes sound that does not continue the sound before it, and takes the step out of its start. */
  fun join(next: ShortArray): ShortArray = append(withoutStep(next, lastSample(0), lastSample(1)))

  /**
   * The sound for [missing] pairs, followed by [next]. The first [skip] pairs of the gap are left out because they
   * have been heard as silence.
   */
  fun fill(missing: Int, next: ShortArray, skip: Int = 0): ShortArray {
    val out = ShortArray(2 * missing + next.size)
    System.arraycopy(next, 0, out, 2 * missing, next.size)
    val period = period()
    if (period == 0) {
      val fade = withoutStep(ShortArray(2 * missing), lastSample(0), lastSample(1))
      System.arraycopy(fade, 0, out, 0, fade.size)
      val start = withoutStep(next, fade[fade.size - 2].toInt(), fade[fade.size - 1].toInt())
      System.arraycopy(start, 0, out, fade.size, start.size)
    } else {
      val from = HISTORY_PAIRS - period
      val peaks = intArrayOf(peak(0), peak(1))
      val end = missing + minOf(BLEND_PAIRS, next.size / 2)
      for (pair in 0 until end) {
        val level = maxOf(0.0, 1.0 - pair.toDouble() / FADE_PAIRS)
        val source = 2 * (from + pair % period)
        val nextShare = if (pair < missing) 0.0 else (pair - missing).toDouble() / (end - missing - 1)
        for (channel in 0 until 2) {
          val at = 2 * pair + channel
          val before = history[source + channel].toInt().coerceIn(-peaks[channel], peaks[channel])
          out[at] = clampSample(out[at] * nextShare + before * level * (1 - nextShare))
        }
      }
    }
    return append(if (skip > 0) withoutStep(out.copyOfRange(2 * skip, out.size), 0, 0) else out)
  }

  fun reset() {
    history.fill(0)
    known = 0
  }

  private fun lastSample(channel: Int): Int = if (known > 0) history[2 * (HISTORY_PAIRS - 1) + channel].toInt() else 0

  /** The highest level of one side in the last 20 ms. */
  private fun peak(channel: Int): Int =
      (history.size - 2 * MATCH_PAIRS + channel until history.size step 2).maxOf { abs(history[it].toInt()) }

  private fun withoutStep(samples: ShortArray, left: Int, right: Int): ShortArray {
    val out = samples.copyOf()
    val joined = minOf(JOIN_PAIRS, samples.size / 2)
    for ((channel, last) in intArrayOf(left, right).withIndex()) {
      val step = last - samples[channel]
      // The correction must not make the side louder than it is before and after the step.
      var peak = abs(last)
      for (pair in 0 until joined) peak = maxOf(peak, abs(samples[2 * pair + channel].toInt()))
      for (pair in 0 until joined) {
        val at = 2 * pair + channel
        val share = 1 - (pair + 1).toDouble() / JOIN_PAIRS
        out[at] = clampSample((samples[at] + step * share).coerceIn(-peak.toDouble(), peak.toDouble()))
      }
    }
    return out
  }

  /** The distance at which the sound before is most similar to the last 20 ms, or 0 with too little sound. */
  private fun period(): Int {
    if (known < MATCH_PAIRS + SHORTEST_PERIOD) return 0
    val offset = HISTORY_PAIRS - known
    val sum = DoubleArray(known) { (history[2 * (offset + it)] + history[2 * (offset + it) + 1]).toDouble() }
    // The search runs at half the rate, which takes a quarter of the time, and is then refined to one pair.
    val half = DoubleArray(known / 2) { sum[2 * it] + sum[2 * it + 1] }
    val coarse = bestDistance(half, MATCH_PAIRS / 2, SHORTEST_PERIOD / 2, LONGEST_PERIOD / 2)
    return bestDistance(
        sum,
        MATCH_PAIRS,
        maxOf(SHORTEST_PERIOD, 2 * coarse - 1),
        minOf(LONGEST_PERIOD, 2 * coarse + 1),
    )
  }

  private companion object {
    const val PAIRS_PER_MS = 48
    const val MATCH_PAIRS = 20 * PAIRS_PER_MS
    const val SHORTEST_PERIOD = 2 * PAIRS_PER_MS
    const val LONGEST_PERIOD = 80 * PAIRS_PER_MS
    const val FADE_PAIRS = 40 * PAIRS_PER_MS
    const val BLEND_PAIRS = 2 * PAIRS_PER_MS
    const val JOIN_PAIRS = PAIRS_PER_MS
    const val HISTORY_PAIRS = MATCH_PAIRS + LONGEST_PERIOD

    /** A longer period must match better by this much, or a multiple of the true period could win. */
    const val BETTER_MATCH = 1e-3

    /** The distance from [low] to [high] with the largest normalized correlation, the shortest of about equal ones. */
    fun bestDistance(sound: DoubleArray, span: Int, low: Int, high: Int): Int {
      val start = sound.size - span
      val energy = DoubleArray(sound.size + 1)
      for (index in sound.indices) energy[index + 1] = energy[index] + sound[index] * sound[index]
      val own = energy[sound.size] - energy[start]
      var best = -2.0
      var distance = low
      for (candidate in low..minOf(high, start)) {
        var product = 0.0
        for (index in start until sound.size) product += sound[index] * sound[index - candidate]
        val power = own * (energy[sound.size - candidate] - energy[start - candidate])
        val match = if (power > 0) product / sqrt(power) else 0.0
        if (match > best + BETTER_MATCH) {
          best = match
          distance = candidate
        }
      }
      return distance
    }
  }
}
