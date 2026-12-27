/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

import kotlin.math.PI
import kotlin.math.abs
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uk.gleissner.c64commander.WifiStreamTestData.BLOCK
import uk.gleissner.c64commander.WifiStreamTestData.noise
import uk.gleissner.c64commander.WifiStreamTestData.soundPackets
import uk.gleissner.c64commander.WifiStreamTestData.tone
import uk.gleissner.c64commander.WifiStreamTestData.toneBlock

class WifiSoundStreamTest {
  private val toneStep = 8000 * 2 * PI / 109.4

  private fun WifiSoundStream.take(packet: ByteArray) = ingest(packet, 0, packet.size)

  private fun decode(packet: ByteArray) = WifiSoundPacket.decode(packet, 0, packet.size)

  private fun WifiSoundStream.play(packets: List<ByteArray>): ShortArray =
      packets.mapNotNull { take(it) }.fold(ShortArray(0)) { all, part -> all + part }

  private fun ShortArray.pairs(from: Int, until: Int = size / 2) = copyOfRange(2 * from, 2 * until)

  private fun largestStep(sound: ShortArray) = (2 until sound.size).maxOf { abs(sound[it] - sound[it - 2]) }

  private fun peak(sound: ShortArray) = sound.maxOfOrNull { abs(it.toInt()) } ?: 0

  @Test
  fun decodesTheSharedVectorsExactly() {
    assertTrue(WifiStreamTestData.sounds.size >= 4)
    for (vector in WifiStreamTestData.sounds) {
      val packets = vector.packets.map { decode(it)!! }
      assertTrue(packets.all { it.scale == 48000 / vector.rate })
      val samples = packets.flatMap { it.samples.toList() }
      val pcm = ByteArray(2 * samples.size)
      samples.forEachIndexed { index, sample -> WifiStreamTestData.putU16(pcm, 2 * index, sample.toInt()) }
      assertEquals(vector.name, vector.sha256, WifiStreamTestData.sha256(pcm))
    }
  }

  @Test
  fun `takes one more byte of 0 where a packet would have the 770 bytes of an Ethernet packet`() {
    val packet = WifiStreamTestData.sounds.first { it.name == "reserved" }.packets.single()
    assertEquals(771, packet.size)
    assertEquals(768, decode(packet)!!.samples.size)
    assertNull(decode(packet.copyOf(770)))
    assertNull(decode(packet.copyOf().also { it[770] = 1 }))
  }

  @Test
  fun `refuses packets that break the format whatever their length`() {
    val good = toneBlock(1)
    fun with(at: Int, value: Int) = good.copyOf().also { it[at] = value.toByte() }
    assertNotNull(decode(good))
    listOf(with(2, 6), with(2, 0x10), with(3, 192), ByteArray(1441), good + 0).forEach { assertNull(decode(it)) }
    for (length in good.indices) assertNull(decode(good.copyOf(length)))
    // A run of the largest differences leaves the range of 16 bits.
    assertNull(decode(ByteArray(200) { if (it < 4) (if (it == 2) 4 else 0) else -1 }))
  }

  @Test
  fun `passes complete stereo sound through unchanged`() {
    val stream = WifiSoundStream()
    assertArrayEquals(tone(0, 3 * BLOCK), stream.play((0..2).map { toneBlock(it) }))
    assertEquals(0L, stream.lostPackets)
  }

  @Test
  fun `fills gaps from 8 to 136 ms to their exact length without a click`() {
    for (lost in intArrayOf(1, 2, 3, 5, 17)) {
      val stream = WifiSoundStream()
      val after = 13 + lost
      val sound = stream.play(((0 until 13) + (after until after + 3)).map { toneBlock(it) })
      assertEquals((after + 3) * BLOCK, sound.size / 2)
      assertEquals(2L * lost, stream.lostPackets)
      assertEquals(lost.toLong() * BLOCK, stream.filledPairs)
      assertTrue("step in a gap of $lost", largestStep(sound) < 1.5 * toneStep)
      // The sound goes on at first and has faded to silence after 40 ms.
      val gap = sound.pairs(13 * BLOCK, after * BLOCK)
      assertTrue(peak(gap.pairs(0, 200)) > 6000)
      if (lost > 5) assertEquals(0, peak(gap.pairs(1920)))
      // Two milliseconds after the gap the sound is the received one again.
      assertArrayEquals(tone(after * BLOCK + 96, 3 * BLOCK - 96), sound.pairs(after * BLOCK + 96))
    }
  }

  @Test
  fun `continues the waveform in a short gap`() {
    val sound = WifiSoundStream().play(((0 until 13) + 14).map { toneBlock(it) })
    val expected = tone(13 * BLOCK, BLOCK)
    for (pair in 0 until BLOCK step 16) {
      assertTrue(abs(sound[2 * (13 * BLOCK + pair)] - expected[2 * pair] * (1 - pair / 1920.0)) < 1000)
    }
  }

  @Test
  fun `fades out and in when a packet is lost right after the start`() {
    val sound = WifiSoundStream().play(listOf(toneBlock(0), toneBlock(3)))
    assertEquals(4 * BLOCK, sound.size / 2)
    assertTrue(largestStep(sound) < 1.5 * toneStep)
    assertEquals(0, peak(sound.pairs(BLOCK + 48, 3 * BLOCK)))
  }

  @Test
  fun `fills the lost half of a divided block`() {
    val samples = noise(13)
    val packets = soundPackets(13, samples)
    assertEquals(2, packets.size)
    val split = 2 * (packets[1][3].toInt() and 0xFF)
    for (lost in 0..1) {
      val stream = WifiSoundStream()
      val sound = stream.play((0 until 13).map { toneBlock(it) } + packets[1 - lost] + toneBlock(14))
      assertEquals(15 * BLOCK, sound.size / 2)
      assertEquals((if (lost == 0) split else BLOCK - split).toLong(), stream.filledPairs)
      if (lost == 1) assertArrayEquals(samples.pairs(0, split), sound.pairs(13 * BLOCK, 13 * BLOCK + split))
      val after = 14 * BLOCK + (if (lost == 1) 96 else 0)
      assertArrayEquals(tone(after, 15 * BLOCK - after), sound.pairs(after))
    }
  }

  @Test
  fun `joins a divided block and ignores its packets when they are repeated`() {
    val stream = WifiSoundStream()
    val (first, second) = soundPackets(7, noise(7))
    val parts = listOf(first, first, second, second, first).map { stream.take(it) }
    assertEquals(listOf(false, true, false, true, true), parts.map { it == null })
    assertArrayEquals(noise(7), parts[0]!! + parts[2]!!)
  }

  @Test
  fun `changes between stereo and mono without a gap and fills one across the change`() {
    val stream = WifiSoundStream()
    assertEquals(BLOCK, stream.take(toneBlock(0))!!.size / 2)
    assertEquals(false, stream.mono)
    val mono = stream.take(toneBlock(1, mono = true))!!
    assertEquals(true, stream.mono)
    for (pair in 0 until BLOCK) assertEquals(mono[2 * pair], mono[2 * pair + 1])

    val sound = WifiSoundStream().play((0 until 13).map { toneBlock(it) } + toneBlock(15, mono = true))
    assertEquals(16 * BLOCK, sound.size / 2)
    assertTrue(largestStep(sound) < 1.6 * toneStep)
  }

  @Test
  fun `doubles 24 kHz sound to 48 kHz and fills its gaps in the same way`() {
    val stream = WifiSoundStream()
    val sound = stream.play(((0 until 13) + 16 + 17).map { soundPackets(it, tone(it * 192, 192, 54.7), halfRate = true)[0] })
    assertEquals(18 * BLOCK, sound.size / 2)
    assertEquals(3L * BLOCK, stream.filledPairs)
    assertTrue(largestStep(sound) < 1.5 * toneStep)
    // The filter delays the sound by eight pairs of the packet.
    val expected = tone(0, 13 * BLOCK)
    for (pair in 200 until 13 * BLOCK step 7) assertTrue(abs(sound[2 * pair] - expected[2 * (pair - 16)]) < 120)
  }

  @Test
  fun `does not play the part of a gap that has passed in silence`() {
    val stream = WifiSoundStream { 1000L }
    (0 until 13).forEach { stream.take(toneBlock(it)) }
    val late = stream.take(toneBlock(17))!!
    // 1000 pairs are five packets of 192 pairs and a rest, and only whole packets are left out.
    assertEquals(4 * BLOCK - 5 * 192 + BLOCK, late.size / 2)
    assertTrue(abs(late[0].toInt()) < 200)
    assertTrue(largestStep(late) < 1.6 * toneStep)
  }

  @Test
  fun `the part of a gap that has passed in silence fills no later gap`() {
    val random = java.util.Random(1)
    val before = ShortArray(2 * 9_600) { (random.nextInt(600) - 300).toShort() }
    val next = ShortArray(2 * 384) { (random.nextInt(600) - 300).toShort() }
    val filler = LostSoundFiller().apply { append(before) }
    val heard = filler.fill(1_152, next, 960)
    val sameSound = LostSoundFiller().apply { append(before) }.apply { append(heard) }
    assertArrayEquals(sameSound.fill(768, next), filler.fill(768, next))
  }

  @Test
  fun `drops late packets and starts afresh when the block numbers start again`() {
    val stream = WifiSoundStream()
    stream.take(toneBlock(1000))
    assertNull(stream.take(toneBlock(999)))
    assertNull(stream.take(toneBlock(984)))
    assertEquals(2 * BLOCK, stream.take(toneBlock(0))!!.size)
    assertEquals(0L, stream.lostPackets)
    assertArrayEquals(tone(BLOCK, BLOCK), stream.take(toneBlock(1)))
  }

  @Test
  fun `counts over the wrap of the block number`() {
    val stream = WifiSoundStream()
    stream.take(toneBlock(65535))
    assertEquals(2 * BLOCK, stream.take(toneBlock(0))!!.size)
    assertEquals(0L, stream.lostPackets)
  }

  @Test
  fun `plays silence for a block of an unknown sound format and reports the format`() {
    val stream = WifiSoundStream()
    stream.take(toneBlock(0))
    val silence = stream.take(byteArrayOf(1, 0, 0x30, 99, 1, 2, 3))!!
    assertEquals(3, stream.unknownFormat)
    assertEquals(BLOCK, silence.size / 2)
    assertEquals(0, peak(silence.pairs(48)))
    assertTrue(abs(stream.take(toneBlock(2))!![0].toInt()) < 200)
    assertNull(stream.unknownFormat)
  }

  @Test
  fun `ignores a packet that is too short or broken and fills its place later`() {
    val stream = WifiSoundStream()
    stream.take(toneBlock(0))
    assertNull(stream.take(ByteArray(3)))
    assertNull(stream.take(toneBlock(1).copyOf(50)))
    assertEquals(2, stream.ignored)
    assertEquals(4 * BLOCK, stream.take(toneBlock(2))!!.size)
  }
}
