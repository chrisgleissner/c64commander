/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

import android.content.Context
import android.util.Base64
import androidx.test.core.app.ApplicationProvider
import com.getcapacitor.Bridge
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentMatchers.any
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.mock
import org.mockito.Mockito.mockingDetails
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner
import uk.gleissner.c64commander.WifiStreamTestData.picturePackets
import uk.gleissner.c64commander.WifiStreamTestData.toneBlock

/** The plugin with the packets of a Wi-Fi stream on a real socket. */
@RunWith(RobolectricTestRunner::class)
class StreamUdpPluginWifiTest {
  private data class Frame(val data: ByteArray, val height: Int, val dropped: Int, val lost: Int, val present: Boolean)

  private val plugin = StreamUdpPlugin()
  private val datagrams = CopyOnWriteArrayList<ByteArray>()
  private val frames = CopyOnWriteArrayList<Frame>()

  @Before
  fun setUp() {
    val bridge = mock(Bridge::class.java)
    `when`(bridge.context).thenReturn(ApplicationProvider.getApplicationContext<Context>())
    Plugin::class.java.getDeclaredField("bridge").apply { isAccessible = true }.set(plugin, bridge)
    plugin.emitDatagram = { _, data, _ -> datagrams += Base64.decode(data, Base64.NO_WRAP) }
    plugin.emitFrame = { _, data, _, height, dropped, lost, present, _, _ ->
      frames += Frame(Base64.decode(data, Base64.NO_WRAP), height, dropped, lost, present)
    }
  }

  @After
  fun tearDown() {
    for (name in listOf("audio", "video")) plugin.close(call("name" to name).first)
    plugin.closeAudioTrack(call().first)
  }

  private fun call(vararg strings: Pair<String, String>): Pair<PluginCall, () -> JSObject?> {
    val call = mock(PluginCall::class.java)
    strings.forEach { (key, value) -> `when`(call.getString(key)).thenReturn(value) }
    var resolved: JSObject? = null
    doAnswer { resolved = it.getArgument(0); null }.`when`(call).resolve(any())
    return call to { resolved }
  }

  private fun bind(name: String): Int {
    val (call, resolved) = call("name" to name)
    `when`(call.getInt("port")).thenReturn(0)
    `when`(call.getBoolean("assemble", false)).thenReturn(name == "video")
    plugin.bind(call)
    return resolved()!!.getInteger("port")!!
  }

  private fun setLink(link: String, name: String = "audio", source: String? = "127.0.0.1") {
    val strings = mutableListOf("name" to name, "link" to link)
    if (source != null) strings += "source" to source
    plugin.setStreamLink(call(*strings.toTypedArray()).first)
  }

  private fun audioStats(): JSObject {
    val (call, resolved) = call()
    plugin.readAudioStats(call)
    return resolved()!!
  }

  private fun send(port: Int, packets: List<ByteArray>, from: String = "127.0.0.1") =
      DatagramSocket(0, InetAddress.getByName(from)).use { socket ->
        packets.forEach { socket.send(DatagramPacket(it, it.size, InetAddress.getByName("127.0.0.1"), port)) }
      }

  private fun waitFor(what: String, condition: () -> Boolean) {
    val deadline = System.currentTimeMillis() + 5000
    while (!condition()) {
      assertTrue("timed out waiting for $what", System.currentTimeMillis() < deadline)
      Thread.sleep(5)
    }
  }

  @Test
  fun `a coded picture comes out as the same frame that Ethernet delivers`() {
    val vector = WifiStreamTestData.pictures.last()
    val port = bind("video")
    setLink("wifi", "video")
    send(port, picturePackets(vector.code, 0, 1, 272))
    waitFor("the picture") { frames.size == 1 }
    assertEquals(vector.sha256, WifiStreamTestData.sha256(WifiStreamTestData.colorNumbers(frames[0].data)))
    assertEquals(listOf(272, 0, 0, true), frames[0].run { listOf(height, dropped, lost, present) })
  }

  @Test
  fun `a lost picture is counted and a palette is handed on without counting as a gap`() {
    val port = bind("video")
    setLink("wifi", "video")
    val code = WifiStreamTestData.pictures.first().code
    send(port, picturePackets(code, 0, 1, 240))
    waitFor("the first picture") { frames.size == 1 }
    send(port, listOf(WifiStreamTestData.palettePacket()) + picturePackets(code, 2, 3, 240))
    waitFor("the second picture") { frames.size == 2 }
    assertEquals(listOf(240, 1, 1), frames[1].run { listOf(height, dropped, lost) })
    assertArrayEquals(WifiStreamTestData.palettePacket(), datagrams.single())
  }

  @Test
  fun `the governor's cadence leaves out pictures before they are decoded`() {
    val keep = call("name" to "video").first
    `when`(keep.getInt("permille")).thenReturn(500)
    plugin.setKeepFraction(keep)
    val port = bind("video")
    setLink("wifi", "video")
    val code = WifiStreamTestData.pictures.first().code
    for (number in 0 until 4) {
      send(port, picturePackets(code, number, number, 272))
      waitFor("picture $number") { frames.size == number + 1 }
    }
    assertEquals(listOf(false, true, false, true), frames.map { it.present })
    assertTrue(frames.filter { !it.present }.all { it.data.isEmpty() })
  }

  private fun wiredSound(seq: Int) = ByteArray(770) { if (it == 0) seq.toByte() else if (it == 1) 0 else 0x22 }

  private fun wiredPicture(seq: Int, encoding: Int = 0): ByteArray {
    val packet = ByteArray(780)
    packet[0] = seq.toByte()
    // Line 268, the last one of a picture of 384 pixels.
    byteArrayOf(0x0C, 0x81.toByte(), 0x80.toByte(), 1, 4, 4, encoding.toByte()).copyInto(packet, 4)
    return packet
  }

  private fun speaker(): AudioPipeline {
    val pipeline = mock(AudioPipeline::class.java)
    StreamUdpPlugin::class.java.getDeclaredField("audioPipeline").apply { isAccessible = true }.set(plugin, pipeline)
    return pipeline
  }

  private fun offered(pipeline: AudioPipeline): List<Int> =
      mockingDetails(pipeline).invocations.filter { it.method.name == "offer" }.map { it.getArgument<ByteArray>(0)[4].toInt() }

  @Test
  fun `sound of the other link never reaches the speaker or the web layer`() {
    val port = bind("audio")
    val pipeline = speaker()
    setLink("ethernet")
    send(port, listOf(toneBlock(0), wiredSound(5), toneBlock(2), wiredSound(6), wiredSound(7)))
    waitFor("the Ethernet packets") { datagrams.size == 3 }
    assertArrayEquals(wiredSound(5), datagrams[0])
    assertEquals(listOf(0x22, 0x22, 0x22), offered(pipeline))

    setLink("wifi")
    datagrams.clear()
    send(port, (8..10).map { wiredSound(it).apply { this[2] = 0x10 } })
    send(port, listOf(toneBlock(0), toneBlock(1), toneBlock(2)))
    waitFor("the Wi-Fi sound") { datagrams.size == 6 }
    assertTrue(datagrams.none { it[4].toInt() == 0x22 && it[5].toInt() == 0x22 })
    assertEquals(null, audioStats().opt("unknownSoundFormat"))
  }

  @Test
  fun `Wi-Fi sound plays without a named sender`() {
    val port = bind("audio")
    setLink("wifi", source = null)
    send(port, (0..2).map { toneBlock(it) }, from = "127.0.0.2")
    waitFor("the Wi-Fi sound") { datagrams.size == 6 }
  }

  @Test
  fun `isolated Ethernet sized packets do not establish a sound stream`() {
    val port = bind("audio")
    setLink("ethernet")
    send(port, listOf(10, 11, 20, 21, 22).map(::wiredSound))
    waitFor("the consecutive Ethernet packets") { datagrams.size >= 3 }
    assertEquals(listOf(20, 21, 22), datagrams.map { it[0].toInt() })
  }

  @Test
  fun `pictures of the other link never reach the screen`() {
    val port = bind("video")
    val vector = WifiStreamTestData.pictures.last()
    setLink("wifi", "video")
    send(port, listOf(wiredPicture(3)) + picturePackets(vector.code, 0, 1, 272))
    waitFor("the Wi-Fi picture") { frames.isNotEmpty() }
    assertEquals(vector.sha256, WifiStreamTestData.sha256(WifiStreamTestData.colorNumbers(frames[0].data)))

    setLink("ethernet", "video")
    val lost = listOf(wiredPicture(1, encoding = 2)) + picturePackets(vector.code, 5, 2, 272)
    send(port, lost + WifiStreamTestData.palettePacket() + wiredPicture(2))
    waitFor("the Ethernet picture") { frames.size == 2 }
    assertEquals(0, frames[1].dropped)
    assertTrue(datagrams.isEmpty())
  }

  @Test
  fun `sound over Wi-Fi reaches the web layer as packets of the Ethernet stream`() {
    val port = bind("audio")
    setLink("wifi")
    send(port, listOf(toneBlock(0), toneBlock(1), toneBlock(2), toneBlock(4)))
    waitFor("the sound") { datagrams.size == 10 }
    assertEquals((0 until 10).toList(), datagrams.map { VicFormat.u16(it, 0) })
    assertTrue(datagrams.all { it.size == 770 })
    assertEquals(2, audioStats().getJSObject("arrival")!!.getInteger("lostPackets"))
  }

  @Test
  fun `sound stays in the native player and an unknown format is reported`() {
    val open = call().first
    `when`(open.getInt("sampleRate")).thenReturn(48000)
    plugin.openAudioTrack(open)
    val port = bind("audio")
    setLink("wifi")
    send(port, listOf(toneBlock(0), toneBlock(1), toneBlock(2), byteArrayOf(3, 0, 0x20, 0, 1)))
    waitFor("the unknown format") { audioStats().getInteger("unknownSoundFormat") == 2 }
    assertTrue(audioStats().getDouble("bufferedMs") >= 16.0)
    assertTrue(datagrams.isEmpty())
  }

  @Test
  fun `a change back to Ethernet hands the packets on as they are`() {
    val port = bind("audio")
    setLink("wifi")
    setLink("ethernet")
    val packets = (0 until 3).map { seq -> ByteArray(770) { if (it == 0) seq.toByte() else if (it == 1) 0 else it.toByte() } }
    send(port, packets)
    waitFor("the packets") { datagrams.size == 3 }
    packets.forEachIndexed { at, packet -> assertArrayEquals(packet, datagrams[at]) }
  }

  @Test
  fun `takes no packet until a link is named, and rejects a source that is no address`() {
    val port = bind("audio")
    send(port, listOf(wiredSound(0), wiredSound(1), wiredSound(2)))
    waitFor("the packets") { diagnostics().getInteger("receivedPackets") == 3 }
    assertTrue(datagrams.isEmpty())
    val (call, _) = call("name" to "audio", "link" to "wifi", "source" to "c64u")
    plugin.setStreamLink(call)
    verify(call).reject("source is no IPv4 address")
  }

  private fun diagnostics(): JSObject {
    val (call, resolved) = call("name" to "audio")
    plugin.readStreamDiagnostics(call)
    return resolved()!!
  }

  @Test
  fun setStreamLinkRejectsMissingName() {
    val (call, _) = call()
    plugin.setStreamLink(call)
    verify(call).reject("name is required")
  }
}
