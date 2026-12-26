/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import uk.gleissner.c64commander.WifiStreamTestData.palettePacket
import uk.gleissner.c64commander.WifiStreamTestData.picturePackets

class WifiPictureCollectorTest {
  private val collector = WifiPictureCollector()

  private fun code(length: Int) = ByteArray(length) { (it * 7).toByte() }

  private fun picture(seq: Int, frame: Int, lines: Int = 272, length: Int = 100) =
      picturePackets(code(length), seq, frame, lines)

  /** Every packet lies in the middle of a larger buffer, as it does in a receive buffer that is used again. */
  private fun feed(packets: List<ByteArray>, arrivalNanos: Long = 0): List<WifiPictureCode> =
      packets.mapIndexedNotNull { index, packet ->
        collector.ingest(byteArrayOf(9, 9, 9) + packet + byteArrayOf(9), 3, packet.size, arrivalNanos + index)
      }

  @Test
  fun `joins the packets of a picture also when they arrive out of order`() {
    val packets = picture(0, 9, length = 3000)
    val pictures = feed(listOf(packets[1], packets[0], packets[2]), 5)
    assertEquals(1, pictures.size)
    assertArrayEquals(code(3000), pictures[0].code)
    assertEquals(Triple(272, 272, 5L), pictures[0].run { Triple(lines, height, arrivalNanos) })
    assertEquals(0, collector.droppedPackets)
    assertEquals(0, collector.lostFrames)
  }

  @Test
  fun `counts a missing packet and the picture that it belongs to across the wrap of the numbers`() {
    val first = picture(65534, 65535, length = 3000)
    assertEquals(0, feed(listOf(first[0], first[2])).size)
    assertEquals(1, feed(picture(1, 0)).size)
    assertEquals(1, collector.droppedPackets)
    assertEquals(1, collector.lostFrames)
  }

  @Test
  fun `counts a picture that is lost as a whole but not one that the device leaves out`() {
    feed(picture(0, 10) + picture(1, 12) + picture(2, 14))
    assertEquals(0, collector.lostFrames)
    feed(picture(4, 18))
    assertEquals(1, collector.lostFrames)
  }

  @Test
  fun `ignores repeated packets and late ones of an older picture`() {
    val first = picture(0, 1, length = 2000)
    val second = picture(2, 2, length = 2000)
    assertEquals(1, feed(listOf(first[0], first[0], first[1], first[1])).size)
    assertEquals(1, feed(listOf(second[0], first[1], second[1])).size)
    assertEquals(0, collector.droppedPackets)
  }

  @Test
  fun `takes 240 lines as NTSC until a taller picture came and forgets it when the stream starts again`() {
    val heights = listOf(
      picture(2000, 1, 240), picture(2001, 2, 272), picture(2002, 3, 240), picture(0, 4, 240),
    ).map { feed(it)[0].height }
    assertEquals(listOf(240, 272, 272, 240), heights)
    assertEquals(0, collector.droppedPackets)
  }

  @Test
  fun `shows NTSC at once when the stream starts again after any packet number`() {
    for ((last, first) in listOf(65000 to 0, 65530 to 0, 3 to 0, 0 to 0, 65000 to 2, 30000 to 2)) {
      val fresh = WifiPictureCollector()
      val heights = (picture(last, 7, 272) + picture(first, 8, 240)).map { fresh.ingest(it, 0, it.size, 0)?.height }
      assertEquals("$last to $first", listOf(272, 240), heights)
      assertEquals("$last to $first", first.toLong(), fresh.droppedPackets.toLong())
    }
  }

  @Test
  fun `keeps the picture before when the device could store no line`() {
    assertEquals(1, feed(picture(0, 1)).size)
    assertEquals(0, feed(picture(1, 1, lines = 0)).size)
    assertEquals(0, collector.lostFrames)
  }

  @Test
  fun `ignores packets that do not follow the format`() {
    val (first, last) = picture(0, 1, length = 2000)
    fun ByteArray.with(at: Int, value: Int) = copyOf().also { it[at] = value.toByte() }
    val broken = listOf(
      ByteArray(5), first.copyOf(12), first.copyOf(1000), first.with(10, 0), first.with(6, 1), first.with(9, 8),
      first.with(4, 48), last.with(8, 137), ByteArray(1500) { 2 },
    )
    assertEquals(0, feed(broken).size)
    assertEquals(broken.size, collector.ignored)
    assertEquals(0, collector.droppedPackets)
  }

  @Test
  fun `does not take a packet beyond the last one as part of the picture`() {
    val packets = picture(0, 1, length = 5000)
    val last = packets[1].copyOf().also { it[5] = 0x80.toByte(); it[8] = 136.toByte() }
    assertEquals(0, feed(listOf(packets[2], last)).size)
    assertEquals(1, collector.lostFrames)
  }

  @Test
  fun `tells a coded picture, a palette and an Ethernet packet apart`() {
    val coded = picture(0, 239, length = 48)[0]
    val all = listOf(coded, palettePacket(), ByteArray(780))
    assertEquals(listOf(true, false, false), all.map { WifiPictureCollector.isPicturePacket(it, 0, it.size) })
    assertEquals(listOf(false, true, false), all.map { WifiPictureCollector.isPalettePacket(it, 0, it.size) })
    assertFalse(WifiPictureCollector.isPicturePacket(coded, 0, 12))
    assertTrue(coded.size == 60)
  }
}
