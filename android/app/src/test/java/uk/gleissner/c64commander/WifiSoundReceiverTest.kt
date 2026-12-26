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
import org.junit.Assert.assertTrue
import org.junit.Test
import uk.gleissner.c64commander.WifiStreamTestData.BLOCK
import uk.gleissner.c64commander.WifiStreamTestData.tone
import uk.gleissner.c64commander.WifiStreamTestData.toneBlock

class WifiSoundReceiverTest {
  private class FakeSpeaker : SoundSink {
    override var silentPairs = 0L
    var played = ByteArray(0)
    var filled = 0L
    var largestPiece = 0

    override fun offer(data: ByteArray, offset: Int, length: Int) {
      played += data.copyOfRange(offset, offset + length)
      largestPiece = maxOf(largestPiece, length)
    }

    override fun noteFilled(frames: Long) {
      filled += frames
    }
  }

  private val speaker = FakeSpeaker()
  private val arrivals = StreamArrivalMonitor()
  private val packets = mutableListOf<Pair<ByteArray, Long>>()
  private val receiver = WifiSoundReceiver(arrivals, { speaker }) { packet, at -> packets += packet.copyOf() to at }

  private fun receive(block: Int, webListens: Boolean = false, arrivalNanos: Long = block * 8_000_000L) {
    val packet = toneBlock(block)
    receiver.ingest(byteArrayOf(7) + packet, 1, packet.size, arrivalNanos, webListens)
  }

  private fun bytes(samples: ShortArray) =
      ByteArray(2 * samples.size).also { samples.forEachIndexed { at, s -> WifiStreamTestData.putU16(it, 2 * at, s.toInt()) } }

  @Test
  fun `plays the sound in small pieces and calls the web layer only while it listens`() {
    receive(0)
    receive(1)
    assertArrayEquals(bytes(tone(0, 2 * BLOCK)), speaker.played)
    assertEquals(768, speaker.largestPiece)
    assertTrue(packets.isEmpty())
  }

  @Test
  fun `counts a gap as lost in units of 4 ms and as filled`() {
    (0 until 13).forEach { receive(it) }
    receive(15)
    assertEquals(16 * BLOCK * 4, speaker.played.size)
    assertEquals(4L, arrivals.snapshot().lostPackets)
    assertEquals(14L, arrivals.snapshot().packets)
    assertEquals(2L * BLOCK, speaker.filled)
  }

  @Test
  fun `leaves out what the speaker has already played as silence`() {
    (0 until 13).forEach { receive(it) }
    speaker.silentPairs = 400
    receive(15)
    assertEquals((16 * BLOCK - 384) * 4, speaker.played.size)
    assertEquals(4L, arrivals.snapshot().lostPackets)
    assertEquals(2L * BLOCK - 384, speaker.filled)
  }

  @Test
  fun `gives the web layer numbered packets of 4 ms with the time of their own sound`() {
    receive(0, webListens = true)
    receive(1, webListens = true)
    assertEquals(listOf(0, 1, 2, 3), packets.map { VicFormat.u16(it.first, 0) })
    assertEquals(listOf(-4_000_000L, 0L, 4_000_000L, 8_000_000L), packets.map { it.second })
    val sound = packets.fold(ByteArray(0)) { all, (packet, _) -> all + packet.copyOfRange(2, packet.size) }
    assertArrayEquals(bytes(tone(0, 2 * BLOCK)), sound)
  }

  @Test
  fun `reports a sound format that it cannot decode`() {
    receiver.ingest(byteArrayOf(0, 0, 0x20, 0, 1), 0, 5, 0L, false)
    assertEquals(2, receiver.unknownFormat)
  }
}
