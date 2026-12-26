/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

/**
 * Decodes one picture of the Wi-Fi video stream into the 4 bit frame layout of the Ethernet stream.
 *
 * docs/c64/c64u-stream-spec.md describes the code. `wifiPictureDecoder.ts` is the TypeScript twin. A picture does
 * not depend on the one before. An instance keeps its tables between pictures and belongs to one thread.
 */
internal class WifiPictureDecoder {
  private val first = ShortArray(TABLE_SIZE)
  private val second = ShortArray(TABLE_SIZE)
  private val firstAddress = ShortArray(TABLE_SIZE)
  private val secondAddress = ShortArray(TABLE_SIZE)
  private val start = ShortArray(TABLE_SIZE)
  private val picture = ByteArray(STRIDE * (VicFormat.PAL_HEIGHT + 1))

  init {
    for (context in 0 until TABLE_SIZE) {
      firstAddress[context] = (context xor rotate(context, 1) xor rotate(context, 9)).toShort()
      secondAddress[context] = (context xor rotate(context, 3) xor rotate(context, 11)).toShort()
      val node = context and 15
      if (node > 0) start[context] = startValue(context shr 8, (context shr 4) and 15, node).toShort()
    }
  }

  /** Bytes past the end of [code] read as 0, so any code decodes to a complete picture. */
  fun decode(code: ByteArray, frame: ByteArray) {
    first.fill(UNUSED)
    second.fill(UNUSED)
    frame.fill(0)
    val end = code.size
    var at = 3
    var range = 0xFFFFFF
    var value = 0
    for (index in 0 until 3) value = (value shl 8) or (if (index < end) code[index].toInt() and 0xFF else 0)
    var out = 0
    for (y in 1..VicFormat.PAL_HEIGHT) {
      var position = y * STRIDE + 1
      var left = 0
      for (x in 0 until VicFormat.WIDTH) {
        val above = picture[position - STRIDE].toInt()
        val near = left or (above shl 4)
        val a = firstAddress[near or (picture[position - STRIDE - 1].toInt() shl 8)].toInt()
        val b = secondAddress[near or (picture[position - STRIDE + 1].toInt() shl 8)].toInt()
        val startAt = (above shl 8) or (left shl 4)
        var node = 1
        while (node < 16) {
          val ai = a xor node
          val bi = b xor node
          var p = first[ai].toInt()
          var q = second[bi].toInt()
          if (p == UNUSED.toInt()) p = start[startAt or node].toInt()
          if (q == UNUSED.toInt()) q = start[startAt or node].toInt()
          val bound = (range ushr 9) * ((p + q) shr 1)
          if (value < bound) {
            range = bound
            node = (node shl 1) or 1
            p += towards(511 - p)
            q += towards(511 - q)
          } else {
            value -= bound
            range -= bound
            node = node shl 1
            p -= towards(p - 1, p)
            q -= towards(q - 1, q)
          }
          first[ai] = p.toShort()
          second[bi] = q.toShort()
          while (range < 0x10000) {
            value = (value shl 8) or (if (at < end) code[at].toInt() and 0xFF else 0)
            at++
            range = range shl 8
          }
        }
        left = node and 15
        picture[position] = left.toByte()
        if (x and 1 == 1) {
          frame[out] = (frame[out].toInt() or (left shl 4)).toByte()
          out++
        } else {
          frame[out] = left.toByte()
        }
        position++
      }
    }
  }

  private companion object {
    const val TABLE_SIZE = 4096
    const val UNUSED: Short = 256

    /** Pictures are decoded with a border of color 0 above, to the left and to the right. */
    const val STRIDE = VicFormat.WIDTH + 2

    /** An eighth of [distance], but at least 1 while there is [room] to move. */
    fun towards(room: Int, distance: Int = room): Int = if (room == 0) 0 else maxOf(1, distance shr 3)

    fun rotate(value: Int, by: Int): Int = ((value shl by) or (value shr (12 - by))) and (TABLE_SIZE - 1)

    /** The value of an unused entry, from the color above, the color to the left and the bits decoded so far. */
    fun startValue(above: Int, left: Int, node: Int): Int {
      val bit = Integer.numberOfLeadingZeros(node) - 28
      val aboveAgrees = (16 or above) shr (bit + 1) == node
      val leftAgrees = (16 or left) shr (bit + 1) == node
      val aboveBit = (above shr bit) and 1
      val leftBit = (left shr bit) and 1
      return when {
        aboveAgrees && leftAgrees && aboveBit != leftBit -> if (aboveBit == 1) 300 else 212
        aboveAgrees -> if (aboveBit == 1) 480 else 32
        leftAgrees -> if (leftBit == 1) 480 else 32
        else -> 256
      }
    }
  }
}
