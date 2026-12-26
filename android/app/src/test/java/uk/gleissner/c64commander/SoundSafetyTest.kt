/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.content.Context
import android.media.AudioTrack
import android.util.Base64
import androidx.test.core.app.ApplicationProvider
import com.getcapacitor.Bridge
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.JSObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.util.Random
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentMatchers.any
import org.mockito.ArgumentMatchers.anyInt
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner
import uk.gleissner.c64commander.WifiStreamTestData.BLOCK
import uk.gleissner.c64commander.WifiStreamTestData.putU16
import uk.gleissner.c64commander.WifiStreamTestData.soundPackets

/**
 * Misread sound is noise at full volume, which can damage the hearing. A quiet tone comes over a real socket while
 * everything around it goes wrong, and the test looks at what the plugin hands to the [AudioTrack] and the web layer.
 */
@RunWith(RobolectricTestRunner::class)
class SoundSafetyTest {
  private val plugin = StreamUdpPlugin()
  private val random = Random(1)
  private var sockets = mapOf("ethernet" to socketAt("127.0.0.1"), "wifi" to socketAt("127.0.0.2"))
  private lateinit var pipeline: AudioPipeline
  private var port = 0

  @Volatile private var heardPeak = 0
  @Volatile private var webPeak = 0
  @Volatile private var webPackets = 0

  private fun socketAt(address: String) = DatagramSocket(0, InetAddress.getByName(address))

  @Before
  fun setUp() {
    val bridge = mock(Bridge::class.java)
    `when`(bridge.context).thenReturn(ApplicationProvider.getApplicationContext<Context>())
    Plugin::class.java.getDeclaredField("bridge").apply { isAccessible = true }.set(plugin, bridge)
    plugin.emitDatagram = { _, data, _ ->
      val packet = Base64.decode(data, Base64.NO_WRAP)
      // The web layer makes the same check before it plays or analyses a packet.
      if (!SoundCheck.looksLikeData(packet, 2, packet.size - 2)) webPeak = maxOf(webPeak, peak(packet, 2, packet.size - 2))
      webPackets++
    }
    val track = mock(AudioTrack::class.java)
    `when`(track.sampleRate).thenReturn(RATE)
    `when`(track.write(any(ByteArray::class.java), anyInt(), anyInt(), anyInt())).thenAnswer {
      val length = it.getArgument<Int>(2)
      heardPeak = maxOf(heardPeak, peak(it.getArgument(0), it.getArgument(1), length))
      Thread.sleep(1)
      length
    }
    pipeline = AudioPipeline(RATE, 40, trackFactory = { _, _ -> track })
    StreamUdpPlugin::class.java.getDeclaredField("audioPipeline").apply { isAccessible = true }.set(plugin, pipeline)
    pipeline.start()
    bind()
  }

  /** Opens a socket for the sound, as each start does, and closes the one before. */
  private fun bind() {
    val bind = call("name" to "audio")
    `when`(bind.getInt("port")).thenReturn(0)
    doAnswer { port = it.getArgument<JSObject>(0).getInteger("port")!!; null }.`when`(bind).resolve(any())
    plugin.bind(bind)
  }

  @After
  fun tearDown() {
    plugin.close(call("name" to "audio"))
    plugin.closeAudioTrack(call())
    sockets.values.forEach { it.close() }
  }

  private fun call(vararg strings: Pair<String, String>): PluginCall {
    val call = mock(PluginCall::class.java)
    strings.forEach { (key, value) -> `when`(call.getString(key)).thenReturn(value) }
    return call
  }

  private fun setLink(link: String?) {
    val strings = mutableListOf("name" to "audio")
    if (link != null) strings += listOf("link" to link, "source" to sockets.getValue(link).localAddress.hostAddress!!)
    plugin.setStreamLink(call(*strings.toTypedArray()))
  }

  private fun peak(data: ByteArray, offset: Int, length: Int): Int =
      (offset until offset + length - 1 step 2).maxOfOrNull { abs(PcmS16.read(data, it).toInt()) } ?: 0

  private fun send(link: String, packet: ByteArray, to: Int = port) =
      sockets.getValue(link).send(DatagramPacket(packet, packet.size, InetAddress.getByName("127.0.0.1"), to))

  private fun tone(from: Int, pairs: Int, level: Int = TONE_LEVEL, frequency: Double = 440.0): ShortArray =
      ShortArray(2 * pairs) { (level * sin(2 * PI * frequency * (from + it / 2) / RATE)).toInt().toShort() }

  private fun wired(number: Int, samples: ShortArray): ByteArray {
    val packet = ByteArray(2 + 2 * samples.size)
    putU16(packet, 0, number and 0xFFFF)
    samples.forEachIndexed { at, sample -> putU16(packet, 2 + 2 * at, sample.toInt()) }
    return packet
  }

  /** The two packets, or the one, that carry [block] of the tone. */
  private fun toneOver(link: String, block: Int): List<ByteArray> =
      if (link == "wifi") soundPackets(block, tone(block * BLOCK, BLOCK))
      else listOf(2 * block, 2 * block + 1).map { wired(it, tone(it * 192, 192)) }

  private fun numberAt(link: String, block: Int) = if (link == "wifi") block else 2 * block

  /** Plays the tone over [link] while [among] adds packets, and expects the tone and nothing louder. */
  private fun play(link: String, blocks: Int = 150, among: (block: Int) -> Unit = {}) {
    heardPeak = 0
    webPeak = 0
    webPackets = 0
    for (block in 0 until blocks) {
      toneOver(link, block).forEach { send(link, it) }
      among(block)
      // Slowly enough for the socket, and faster than the tone, so that the ring overflows as well.
      Thread.sleep(2)
    }
    Thread.sleep(60)
    assertTrue("only $webPackets packets of $blocks blocks over $link reached the web layer", webPackets > blocks)
    assertTrue("the tone was not heard: $heardPeak", heardPeak > TONE_LEVEL / 2)
    assertTrue("the speaker got $heardPeak", heardPeak <= LOUDEST)
    assertTrue("the web layer got $webPeak", webPeak <= LOUDEST)
  }

  private fun randomBytes(length: Int) = ByteArray(length).also { random.nextBytes(it) }

  private fun numbered(number: Int, packet: ByteArray) = packet.also { putU16(it, 0, number and 0xFFFF) }

  private val otherLink = mapOf("ethernet" to "wifi", "wifi" to "ethernet")

  @Test
  fun `late packets of the other link are not heard after a change of link`() {
    val longBlocks = (0 until 40).map { WifiStreamTestData.blockOfEthernetLength(it) }
    for (link in listOf("ethernet", "wifi", "ethernet", "wifi")) {
      setLink(null)
      setLink(link)
      play(link) { block ->
        val other = otherLink.getValue(link)
        val number = numberAt(link, block)
        if (other == "wifi") send(other, longBlocks[block % longBlocks.size])
        else send(other, wired(number, tone(block * 192, 192, level = 30_000)))
        toneOver(other, block).forEach { send(other, it) }
      }
    }
  }

  @Test
  fun `late packets are not heard when both links of the C64 have one address`() {
    sockets.getValue("wifi").close()
    sockets = mapOf("ethernet" to sockets.getValue("ethernet"), "wifi" to sockets.getValue("ethernet"))
    val longBlocks = (0 until 40).map { WifiStreamTestData.blockOfEthernetLength(it) }
    for (link in listOf("wifi", "ethernet", "wifi", "ethernet")) {
      val before = port
      bind()
      assertNotEquals(before, port)
      setLink(link)
      heardPeak = 0
      webPackets = 0
      // Nothing but late packets comes, so nothing at all may be heard.
      for (number in longBlocks.indices) {
        send(link, if (link == "ethernet") longBlocks[number] else wired(number, tone(0, 192, level = 30_000)), before)
        Thread.sleep(1)
      }
      Thread.sleep(40)
      assertEquals(0, webPackets)
      assertEquals(0, heardPeak)
      play(link) { block -> send(link, longBlocks[block % longBlocks.size], before) }
    }
  }

  @Test
  fun `a filled gap is not louder on either side than the last 20 ms`() {
    for (round in 0 until 200) {
      val filler = LostSoundFiller()
      filler.append(ShortArray(96 * (10 + random.nextInt(80))) { (random.nextInt(64_000) - 32_000).toShort() })
      val levels = intArrayOf(1 + random.nextInt(3_000), 1 + random.nextInt(300))
      val recent = ShortArray(2 * 960) { (random.nextInt(2 * levels[it % 2]) - levels[it % 2]).toShort() }
      filler.append(recent)
      val filled = filler.fill(48 * (1 + random.nextInt(60)), ShortArray(2 * BLOCK))
      for (side in 0..1) {
        val loudest = { sound: ShortArray -> sound.filterIndexed { at, _ -> at % 2 == side }.maxOf { abs(it.toInt()) } }
        assertTrue("round $round, side $side", loudest(filled) <= loudest(recent))
      }
    }
  }

  @Test
  fun `a second packet that ends before its block does is refused`() {
    val (first, second) = soundPackets(0, ShortArray(2 * BLOCK) { (random.nextInt(60_000) - 30_000).toShort() })
    assertNotNull(WifiSoundPacket.decode(first, 0, first.size))
    assertNotNull(WifiSoundPacket.decode(second, 0, second.size))
    first[3] = 1
    assertNull(WifiSoundPacket.decode(first, 0, first.size))
  }

  @Test
  fun `damaged and foreign packets of the right sender are not heard`() {
    for (link in listOf("ethernet", "wifi")) {
      setLink(link)
      // Packets are held back until three in a row prove a stream, so it has to run before anything comes between.
      play(link, blocks = 600) { block ->
        if (block < 5) return@play
        val number = numberAt(link, block)
        val long = soundPackets(block, WifiStreamTestData.noise(block))[0]
        val packets =
            listOf(
                randomBytes(770),
                numbered(number, randomBytes(770)),
                numbered(number, randomBytes(4 + random.nextInt(1450))),
                randomBytes(1 + random.nextInt(1450)),
                numbered(number, long.copyOf(770)),
                numbered(number, randomBytes(780)),
                numbered(number, randomBytes(1444)),
                byteArrayOf(number.toByte()),
            )
        packets.forEach { send(link, it) }
        if (link == "wifi") {
          send(link, wired(number, tone(0, 192, level = 32_000, frequency = 3000.0)))
          val damaged = soundPackets(block, tone(block * BLOCK, BLOCK, level = 90))[0]
          val bit = random.nextInt(8 * damaged.size)
          damaged[bit shr 3] = (damaged[bit shr 3].toInt() xor (1 shl (bit and 7))).toByte()
          send(link, damaged)
        }
      }
    }
  }

  @Test
  fun `nothing is heard before a link is named and after it is taken back`() {
    toneOver("ethernet", 0).forEach { send("ethernet", it) }
    setLink("ethernet")
    play("ethernet")
    setLink(null)
    Thread.sleep(60)
    heardPeak = 0
    webPackets = 0
    for (block in 150 until 200) toneOver("ethernet", block).forEach { send("ethernet", it) }
    Thread.sleep(100)
    assertEquals(0, webPackets)
    assertEquals(0, heardPeak)
  }

  @Test
  fun `a change of rate and channels from block to block adds no noise`() {
    setLink("wifi")
    for (block in 0 until 200) {
      val halfRate = block % 5 < 2
      val samples = tone(block * BLOCK, BLOCK)
      val sent = if (halfRate) ShortArray(BLOCK) { samples[2 * (it - it % 2) + it % 2] } else samples
      soundPackets(block, sent, mono = block % 3 == 0, halfRate = halfRate).forEach { send("wifi", it) }
      Thread.sleep(2)
    }
    Thread.sleep(60)
    assertTrue("the tone was not heard: $heardPeak", heardPeak > TONE_LEVEL / 2)
    assertTrue("the speaker got $heardPeak", heardPeak <= LOUDEST)
  }

  @Test
  fun `a gap is never filled louder than the sound around it`() {
    val filler = LostSoundFiller()
    for (round in 0 until 400) {
      val level = 1 + random.nextInt(32_767)
      val before = ShortArray(2 * (1 + random.nextInt(4_000))) { (random.nextInt(2 * level) - level).toShort() }
      val after = ShortArray(2 * BLOCK) { (random.nextInt(2 * level) - level).toShort() }
      filler.append(ShortArray(2 * 9_600))
      filler.append(before)
      val filled = filler.fill(1 + random.nextInt(6_000), after, skip = 0)
      val loudest = (before.asSequence() + after.asSequence()).maxOf { abs(it.toInt()) }
      assertTrue("round $round", filled.maxOf { abs(it.toInt()) } <= loudest)
    }
  }

  @Test
  fun `loud sound of a C64 is not taken for data`() {
    val sounds =
        listOf<(Int) -> Double>(
            { 8_000 * sin(2 * PI * 1067 * it / RATE) },
            { 32_767 * sin(2 * PI * 3000 * it / RATE) },
            { if (it % 48 < 24) 30_000.0 else -30_000.0 },
            { random.nextInt(60_000) - 30_000.0 },
        )
    for ((index, sound) in sounds.withIndex()) {
      for (number in 0 until 2_000) {
        val samples = ShortArray(384)
        for (pair in 0 until 192) {
          samples[2 * pair] = sound(number * 192 + pair).toInt().toShort()
          samples[2 * pair + 1] = samples[2 * pair]
        }
        assertFalse("sound $index", SoundCheck.looksLikeData(wired(number, samples), 2, 768))
      }
    }
  }

  private companion object {
    const val RATE = 48_000
    const val TONE_LEVEL = 300

    /** The filter for 24 kHz sound adds a little where a block of another rate or channel mode comes before. */
    const val LOUDEST = 315
  }
}
