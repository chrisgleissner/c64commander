/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

/**
 * One decoded packet of the Wi-Fi sound stream.
 *
 * [first] is the number of its first pair within the block, [samples] holds left and right in turn at the rate of the
 * packet, and [scale] says how many pairs at 48 kHz one of its pairs stands for.
 */
internal class WifiSoundPacket(val first: Int, val samples: ShortArray, val mono: Boolean, val scale: Int) {
  companion object {
    const val BLOCK_PAIRS = 384
    const val HEADER_BYTES = 4
    const val MAX_PACKET_BYTES = 1440

    /** A packet ends after an even number of pairs once it has this many complete bytes. */
    private const val FULL_PACKET_BITS = 1424 * 8

    /** Decodes one packet of a known format, or returns null when it breaks the rules of the format. */
    fun decode(data: ByteArray, offset: Int, length: Int): WifiSoundPacket? {
      if (length <= HEADER_BYTES || length > MAX_PACKET_BYTES || length == EthernetPacket.SOUND_BYTES) return null
      val flags = data[offset + 2].toInt() and 0xFF
      if (flags shr 4 != 0 || flags and 6 == 6) return null
      val mono = flags and 4 != 0
      val scale = if (flags and 8 != 0) 2 else 1
      val size = BLOCK_PAIRS / scale
      val first = 2 * (data[offset + 3].toInt() and 0xFF)
      // Only a stereo block at 48 kHz can be so long that it is divided.
      if (first >= size || (first > 0 && flags and 12 != 0)) return null
      val samples = ShortArray(2 * (size - first))
      val bits = BitReader(data, offset, length)
      val value = IntArray(2)
      val difference = IntArray(2)
      val mean = intArrayOf(1024, 1024)
      var pairs = 0
      while (pairs < size - first) {
        for (channel in 0 until if (mono) 1 else 2) {
          val coded = bits.readCoded(32 - Integer.numberOfLeadingZeros(mean[channel] shr 4))
          if (bits.pastEnd) return null
          var step = if (coded and 1 == 1) -(coded shr 1) - 1 else coded shr 1
          if ((flags shr channel) and 1 == 1 && pairs >= 2) step += difference[channel]
          value[channel] += step
          difference[channel] = step
          mean[channel] += coded - (mean[channel] shr 3)
        }
        val left = value[0]
        val right = if (mono) left else left + value[1]
        if (left !in SAMPLE_RANGE || right !in SAMPLE_RANGE) return null
        samples[2 * pairs] = left.toShort()
        samples[2 * pairs + 1] = right.toShort()
        pairs++
        if (pairs and 1 == 0 && bits.at >= FULL_PACKET_BITS) break
      }
      // A block is divided into two packets at most.
      if (first > 0 && pairs < size - first) return null
      val used = (bits.at + 7) shr 3
      // A packet that would have the length of an Ethernet sound packet ends with one more byte of 0.
      val padded = used == EthernetPacket.SOUND_BYTES
      if (used + (if (padded) 1 else 0) != length || !bits.restIsZero()) return null
      if (padded && data[offset + used].toInt() != 0) return null
      return WifiSoundPacket(first, if (2 * pairs == samples.size) samples else samples.copyOf(2 * pairs), mono, scale)
    }

    private val SAMPLE_RANGE = Short.MIN_VALUE..Short.MAX_VALUE
  }

  /** Reads bits from the lowest of each byte. Bits past the end of the packet read as 0. */
  private class BitReader(private val data: ByteArray, private val offset: Int, private val length: Int) {
    var at = HEADER_BYTES * 8
      private set

    val pastEnd: Boolean
      get() = at > length * 8

    /** A number whose [low] lowest bits are stored as they are, after the rest as a run of ones. */
    fun readCoded(low: Int): Int {
      var ones = 0
      while (ones < 8 && at < length * 8 && read(1) == 1) ones++
      return if (ones == 8) read(20) else (ones shl low) or read(low)
    }

    /** Whether the unused bits of the last byte are 0, as the format says. */
    fun restIsZero(): Boolean = at and 7 == 0 || (data[offset + (at shr 3)].toInt() and 0xFF) shr (at and 7) == 0

    private fun read(count: Int): Int {
      var result = 0
      var done = 0
      while (done < count) {
        val index = at shr 3
        val shift = at and 7
        val take = minOf(8 - shift, count - done)
        val byte = if (index < length) data[offset + index].toInt() and 0xFF else 0
        result = result or (((byte shr shift) and ((1 shl take) - 1)) shl done)
        done += take
        at += take
      }
      return result
    }
  }
}
