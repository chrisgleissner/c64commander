/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import java.io.File
import java.net.DatagramPacket
import java.net.DatagramSocket
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assume
import org.junit.Test

class MockStreamServerTest {
  private val assetDir = File("src/main/assets/demo-stream")

  private fun content() =
          DemoStreamContent.from(
                  File(assetDir, "font8x8.bin").readBytes(),
                  File(assetDir, "tone-ladder.json").readText(),
          )

  private fun server() = MockStreamServer { content() }

  /** Receive `count` datagrams from a fresh loopback socket the server is told to send to. */
  private fun receive(streamName: String, count: Int, timeoutMs: Int = 4000): List<ByteArray> {
    val server = server()
    DatagramSocket(0).use { receiver ->
      receiver.soTimeout = timeoutMs
      try {
        server.start(streamName, "127.0.0.1:${receiver.localPort}")
        return (0 until count).map {
          val buffer = ByteArray(2048)
          val packet = DatagramPacket(buffer, buffer.size)
          receiver.receive(packet)
          buffer.copyOfRange(packet.offset, packet.offset + packet.length)
        }
      } finally {
        server.stopAll()
      }
    }
  }

  @Test
  fun `video sends wire-format packets to the given loopback port`() {
    val packets = receive("video", 4)
    for (packet in packets) {
      assertEquals(
              DemoStreamContent.VIC_HEADER_BYTES +
                      DemoStreamContent.VIC_LINES_PER_PACKET * DemoStreamContent.VIC_BYTES_PER_LINE,
              packet.size,
      )
      assertEquals(DemoStreamContent.VIC_FRAME_WIDTH, DemoStreamContent.readU16LE(packet, 6))
      assertEquals(DemoStreamContent.VIC_LINES_PER_PACKET, packet[8].toInt())
      assertEquals(DemoStreamContent.VIC_BITS_PER_PIXEL, packet[9].toInt())
    }
  }

  @Test
  fun `video sequence numbers advance by one per packet`() {
    // The pre-built packets are reused for the whole run, so the sequence number is patched into
    // them per send. If that patch were dropped, every packet would carry seq 0 and the receiver
    // would report the stream as one endless duplicate.
    val packets = receive("video", 8)
    val sequences = packets.map { DemoStreamContent.readU16LE(it, 0) }
    for (index in 1 until sequences.size) {
      assertEquals("packet $index", (sequences[0] + index) and 0xffff, sequences[index])
    }
  }

  @Test
  fun `video frame numbers advance once per frame`() {
    val perFrame = DemoStreamContent.VIC_PACKETS_PER_FRAME
    val packets = receive("video", perFrame * 2 + 1)
    val frameNumbers = packets.map { DemoStreamContent.readU16LE(it, 2) }

    // Whatever frame the capture started in, the frame number must change exactly where the
    // last-line flag says a frame ended, and nowhere else.
    for (index in 1 until packets.size) {
      val previousWasLastLine = DemoStreamContent.readU16LE(packets[index - 1], 4) and DemoStreamContent.VIC_LAST_LINE_FLAG != 0
      if (previousWasLastLine) {
        assertNotEquals("frame must advance after its last line", frameNumbers[index - 1], frameNumbers[index])
      } else {
        assertEquals("frame must not advance mid-frame", frameNumbers[index - 1], frameNumbers[index])
      }
    }
  }

  @Test
  fun `audio sends SEQ-prefixed stereo PCM to the given loopback port`() {
    val packets = receive("audio", 4)
    val expectedSize =
            DemoStreamContent.AUDIO_SEQ_BYTES +
                    DemoStreamContent.AUDIO_SAMPLES_PER_PACKET * DemoStreamContent.AUDIO_BYTES_PER_FRAME
    for (packet in packets) assertEquals(expectedSize, packet.size)

    val sequences = packets.map { DemoStreamContent.readU16LE(it, 0) }
    for (index in 1 until sequences.size) {
      assertEquals((sequences[0] + index) and 0xffff, sequences[index])
    }
  }

  @Test
  fun `the stream goes silent while the phone is playing the tune`() {
    // The tune's sound comes from the phone's own SID engine, so a stream carrying its own music on
    // top would be two pieces of music at once. The loop keeps running — the sequence numbers stay
    // continuous and the receiver sees no gap — but the samples are zero.
    val server = server()
    DatagramSocket(0).use { receiver ->
      receiver.soTimeout = 4000
      try {
        server.show(MachineScreen.Playing("COMMANDER MARCH", "Usb0"), audible = false)
        server.start("audio", "127.0.0.1:${receiver.localPort}")

        val sequences = mutableListOf<Int>()
        repeat(10) {
          val buffer = ByteArray(2048)
          val packet = DatagramPacket(buffer, buffer.size)
          receiver.receive(packet)
          val payload = buffer.copyOfRange(packet.offset, packet.offset + packet.length)
          sequences += DemoStreamContent.readU16LE(payload, 0)
          for (index in DemoStreamContent.AUDIO_SEQ_BYTES until payload.size) {
            assertEquals("sample byte $index must be silence", 0, payload[index].toInt())
          }
        }
        for (index in 1 until sequences.size) {
          assertEquals("the sequence must stay continuous through the silence", (sequences[0] + index) and 0xffff, sequences[index])
        }
      } finally {
        server.stopAll()
      }
    }
  }

  @Test
  fun `the stream plays its own tune when nothing else is`() {
    val server = server()
    DatagramSocket(0).use { receiver ->
      receiver.soTimeout = 4000
      try {
        server.show(MachineScreen.Ready)
        server.start("audio", "127.0.0.1:${receiver.localPort}")
        var loudest = 0
        // The ladder opens with a half-second silence, which is 125 packets at ~4 ms each, so a
        // short capture would grade the silence and call the stream dead.
        repeat(400) {
          val buffer = ByteArray(2048)
          val packet = DatagramPacket(buffer, buffer.size)
          receiver.receive(packet)
          val payload = buffer.copyOfRange(packet.offset, packet.offset + packet.length)
          for (offset in DemoStreamContent.AUDIO_SEQ_BYTES until payload.size step 4) {
            val sample = DemoStreamContent.readU16LE(payload, offset).toShort().toInt()
            loudest = maxOf(loudest, kotlin.math.abs(sample))
          }
        }
        assertTrue("the idle stream must carry the ladder, not silence: peak was $loudest", loudest > 1000)
      } finally {
        server.stopAll()
      }
    }
  }

  @Test
  fun `switching the machine to NTSC changes the frames on the wire`() {
    // A real Ultimate set to NTSC sends 240-line frames at ~60 Hz, and both the app's decoder and
    // its native receiver read the standard back from nothing but the frame height. Measured off
    // the socket rather than off the loop object, because the send loop reads the cadence and the
    // packets separately and a switch that changed only one of them would still pass a unit check.
    val server = server()
    DatagramSocket(0).use { receiver ->
      receiver.receiveBufferSize = 1 shl 20
      receiver.soTimeout = 4000
      try {
        server.setStandard(VideoStandard.NTSC)
        server.show(MachineScreen.Ready)
        server.start("video", "127.0.0.1:${receiver.localPort}")

        val boundaries = mutableListOf<Long>()
        var packetsSinceBoundary = 0
        val perFrame = mutableListOf<Int>()
        while (boundaries.size < 7) {
          val buffer = ByteArray(2048)
          val packet = DatagramPacket(buffer, buffer.size)
          receiver.receive(packet)
          val payload = buffer.copyOfRange(packet.offset, packet.offset + packet.length)
          packetsSinceBoundary += 1
          if (DemoStreamContent.readU16LE(payload, 4) and DemoStreamContent.VIC_LAST_LINE_FLAG != 0) {
            if (boundaries.isNotEmpty()) perFrame += packetsSinceBoundary
            boundaries += System.nanoTime()
            packetsSinceBoundary = 0
          }
        }

        for (count in perFrame) assertEquals("an NTSC frame is 60 packets", 60, count)
        val fps = (boundaries.size - 1) * 1e9 / (boundaries.last() - boundaries.first())
        assertTrue("NTSC must arrive near 60 fps, measured $fps", fps > 57.0 && fps < 63.0)
      } finally {
        server.stopAll()
      }
    }
  }

  @Test
  fun `the default standard is PAL and its frames are sixty-eight packets`() {
    val server = server()
    assertEquals(VideoStandard.PAL, server.currentStandard())
    DatagramSocket(0).use { receiver ->
      receiver.receiveBufferSize = 1 shl 20
      receiver.soTimeout = 4000
      try {
        server.start("video", "127.0.0.1:${receiver.localPort}")
        var seen = 0
        var packetsSinceBoundary = 0
        val perFrame = mutableListOf<Int>()
        while (seen < 4) {
          val buffer = ByteArray(2048)
          val packet = DatagramPacket(buffer, buffer.size)
          receiver.receive(packet)
          val payload = buffer.copyOfRange(packet.offset, packet.offset + packet.length)
          packetsSinceBoundary += 1
          if (DemoStreamContent.readU16LE(payload, 4) and DemoStreamContent.VIC_LAST_LINE_FLAG != 0) {
            if (seen > 0) perFrame += packetsSinceBoundary
            seen += 1
            packetsSinceBoundary = 0
          }
        }
        for (count in perFrame) assertEquals("a PAL frame is 68 packets", 68, count)
      } finally {
        server.stopAll()
      }
    }
  }

  @Test
  fun `content is built once and reused for every packet`() {
    // The whole point of pre-building is that the send loop does no work per packet. If the loop
    // ever went back to the provider, this device would be rendering nine seconds of audio and 18
    // frames again mid-stream.
    var builds = 0
    val server = MockStreamServer {
      builds += 1
      content()
    }
    DatagramSocket(0).use { receiver ->
      receiver.soTimeout = 4000
      try {
        server.start("video", "127.0.0.1:${receiver.localPort}")
        repeat(20) {
          val packet = DatagramPacket(ByteArray(2048), 2048)
          receiver.receive(packet)
        }
      } finally {
        server.stopAll()
      }
    }
    assertEquals(1, builds)
  }

  @Test
  fun `content is not built until a stream starts`() {
    var builds = 0
    MockStreamServer {
      builds += 1
      content()
    }
    assertEquals("constructing the server must not read assets or render audio", 0, builds)
  }

  @Test
  fun stopEndsTheStream() {
    val server = server()
    DatagramSocket(0).use { receiver ->
      receiver.soTimeout = 4000
      server.start("video", "127.0.0.1:${receiver.localPort}")
      receiver.receive(DatagramPacket(ByteArray(2048), 2048))
      server.stop("video")

      // Drain whatever was already in flight, then require silence.
      receiver.soTimeout = 300
      var drained = 0
      while (drained < 200) {
        try {
          receiver.receive(DatagramPacket(ByteArray(2048), 2048))
          drained += 1
        } catch (_: java.net.SocketTimeoutException) {
          return
        }
      }
      throw AssertionError("stream kept sending after stop")
    }
  }

  @Test
  fun `a missing port falls back to the default for the stream`() {
    val server = server()
    // The claim under test is about a well-known port, so the receiver has to bind that exact port
    // and nothing else. On a shared development machine something else can already hold it, which
    // says nothing about this code — so that case is reported as skipped rather than as a failure.
    val receiver =
            try {
              DatagramSocket(MockStreamServer.DEFAULT_VIDEO_PORT)
            } catch (error: java.net.BindException) {
              Assume.assumeNoException(
                      "UDP ${MockStreamServer.DEFAULT_VIDEO_PORT} is held by another process on this machine",
                      error,
              )
              return
            }
    receiver.use { receiver ->
      receiver.soTimeout = 4000
      try {
        server.start("video", "127.0.0.1")
        val packet = DatagramPacket(ByteArray(2048), 2048)
        receiver.receive(packet)
        assertTrue(packet.length > DemoStreamContent.VIC_HEADER_BYTES)
      } finally {
        server.stopAll()
      }
    }
  }

  @Test
  fun `an unknown stream name is ignored rather than throwing`() {
    val server = server()
    server.start("bogus", "127.0.0.1:11000")
    server.stop("bogus")
    server.stopAll()
  }
}
