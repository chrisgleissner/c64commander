/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

import java.io.File
import java.security.MessageDigest
import kotlin.math.PI
import kotlin.math.sin

/** Builds packets of the Wi-Fi streams, and reads the vectors that every client of the format shares. */
internal object WifiStreamTestData {
  const val BLOCK = 384

  class PictureVector(val name: String, val sha256: String, val code: ByteArray)

  class SoundVector(val name: String, val rate: Int, val sha256: String, val packets: List<ByteArray>)

  private class Section(val header: List<String>, val lines: MutableList<String> = mutableListOf())

  private val sections: List<Section> by lazy {
    val found = mutableListOf<Section>()
    File("../../tests/fixtures/streams/wifiStreamVectors.txt").forEachLine { line ->
      when {
        line.isBlank() || line.startsWith("#") -> Unit
        line.startsWith("picture ") || line.startsWith("sound ") -> found += Section(line.split(" "))
        else -> found.last().lines += line
      }
    }
    found
  }

  val pictures: List<PictureVector>
    get() =
        sections.filter { it.header[0] == "picture" }
            .map { PictureVector(it.header[1], it.header[3], fromHex(it.lines.joinToString(""))) }

  val sounds: List<SoundVector>
    get() =
        sections.filter { it.header[0] == "sound" }
            .map { SoundVector(it.header[1], it.header[3].toInt(), it.header[4], it.lines.map(::fromHex)) }

  private fun fromHex(text: String) =
      ByteArray(text.length / 2) { text.substring(2 * it, 2 * it + 2).toInt(16).toByte() }

  fun sha256(data: ByteArray): String =
      MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }

  /** One byte per pixel, as the hashes of the vectors are made. */
  fun colorNumbers(frame: ByteArray): ByteArray =
      ByteArray(2 * frame.size) { ((frame[it / 2].toInt() shr (4 * (it and 1))) and 15).toByte() }

  /** The packets that carry one picture. */
  fun picturePackets(code: ByteArray, seq: Int, frame: Int, lines: Int): List<ByteArray> {
    val chunks = code.toList().chunked(1440)
    return chunks.mapIndexed { index, chunk ->
      val last = index == chunks.size - 1
      val header = ByteArray(12)
      putU16(header, 0, seq + index)
      putU16(header, 2, frame)
      putU16(header, 4, index or (if (last) 0x8000 else 0))
      putU16(header, 6, 384)
      header[8] = (if (last) lines / 2 else 0).toByte()
      header[9] = 4
      header[10] = 2
      header + chunk.toByteArray()
    }
  }

  fun palettePacket(): ByteArray =
      ByteArray(60) { 0x55 }.also {
        byteArrayOf(1, 0, 0, 0, 239.toByte(), 0, 0x80.toByte(), 1, 1, 4, 1, 0).copyInto(it)
      }

  fun putU16(data: ByteArray, at: Int, value: Int) {
    data[at] = value.toByte()
    data[at + 1] = (value shr 8).toByte()
  }

  private class BitWriter {
    val bytes = mutableListOf<Byte>()
    var length = 0

    fun write(value: Int, count: Int) {
      for (bit in 0 until count) {
        if (length and 7 == 0) bytes += 0
        if ((value shr bit) and 1 == 1) bytes[length shr 3] = (bytes[length shr 3].toInt() or (1 shl (length and 7))).toByte()
        length++
      }
    }
  }

  /** Packs one block of stereo sound without prediction: one packet, or two when the block is too long. */
  fun soundPackets(number: Int, samples: ShortArray, mono: Boolean = false, halfRate: Boolean = false): List<ByteArray> {
    val pairs = samples.size / 2
    val packets = mutableListOf<ByteArray>()
    var pair = 0
    while (pair < pairs) {
      val from = pair
      val bits = BitWriter()
      val before = IntArray(2)
      val mean = intArrayOf(1024, 1024)
      while (pair < pairs) {
        val left = samples[2 * pair].toInt()
        val right = samples[2 * pair + 1].toInt()
        val values = if (mono) intArrayOf((left + right) shr 1) else intArrayOf(left, right - left)
        values.forEachIndexed { channel, value ->
          val error = value - before[channel]
          before[channel] = value
          val coded = if (error < 0) -2 * error - 1 else 2 * error
          val low = 32 - Integer.numberOfLeadingZeros(mean[channel] shr 4)
          if (coded shr low < 8) {
            bits.write((1 shl (coded shr low)) - 1, (coded shr low) + 1)
            bits.write(coded, low)
          } else {
            bits.write(0xFF, 8)
            bits.write(coded, 20)
          }
          mean[channel] += coded - (mean[channel] shr 3)
        }
        pair++
        if ((pair - from) and 1 == 0 && 32 + bits.length >= 1424 * 8) break
      }
      val header = ByteArray(4)
      putU16(header, 0, number)
      header[2] = ((if (mono) 4 else 0) or (if (halfRate) 8 else 0)).toByte()
      header[3] = (from / 2).toByte()
      val packet = header + bits.bytes.toByteArray()
      packets += if (packet.size == 770) packet + 0 else packet // the length of an Ethernet packet
    }
    return packets
  }

  /** A tone that starts [from] pairs into the sound, half as loud on the right. */
  fun tone(from: Int, pairs: Int, period: Double = 109.4): ShortArray {
    val samples = ShortArray(2 * pairs)
    for (pair in 0 until pairs) {
      val value = Math.round(8000 * sin(2 * PI * (from + pair) / period)).toInt()
      samples[2 * pair] = value.toShort()
      samples[2 * pair + 1] = (value / 2).toShort()
    }
    return samples
  }

  fun toneBlock(block: Int, mono: Boolean = false): ByteArray = soundPackets(block, tone(block * BLOCK, BLOCK), mono)[0]

  /** A block that is cut to the length of a sound packet of the Ethernet stream. No complete one has it. */
  fun blockOfEthernetLength(block: Int): ByteArray =
      (1..400).firstNotNullOf { seed ->
        val quiet = noise(seed)
        for (index in quiet.indices) quiet[index] = (quiet[index] / (100 + seed)).toShort()
        soundPackets(block, quiet, false).singleOrNull { it.size == EthernetPacket.SOUND_BYTES + 1 }?.copyOf(EthernetPacket.SOUND_BYTES)
      }

  /** White noise does not fit in one packet, so its blocks are divided. */
  fun noise(seed: Int): ShortArray {
    var state = 12345 + seed
    return ShortArray(2 * BLOCK) {
      state = (state * 1103515245 + 12345) and 0x7FFFFFFF
      (((state shr 8) and 0x7FFF) - 16384).toShort()
    }
  }
}
