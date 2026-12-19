/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import java.io.IOException
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** The ident part of a search: what counts as an answer, who owns its connections, and how it ends. */
@RunWith(RobolectricTestRunner::class)
class DeviceDiscoveryIdentSearchTest {
  private lateinit var plugin: DeviceDiscoveryPlugin
  private val token = "t".repeat(32)
  private val network = IdentNetwork("wlan0", ip("192.168.1.20"), 24)
  private val infoAnswer = """{"product":"Ultimate 64","hostname":"u64","unique_id":"abc123"}"""

  @Before
  fun setUp() {
    plugin = offlineDiscoveryPlugin()
    plugin.identNetworks = { listOf(network) }
    plugin.identToken = { token }
  }

  private fun ip(text: String) = InetAddress.getByName(text) as Inet4Address

  private fun identBody(product: String? = "C64 Ultimate") =
    if (product == null) """{"your_string":"$token"}""" else """{"product":"$product","your_string":"$token"}"""

  /** Answers once, a little after the broadcast, with the given body from each address. */
  private class AnsweringSocket(private val answers: List<Pair<String, String>>, private val delayMs: Long = 0) :
    IdentSocket {
    @Volatile private var sent = false
    private var next = 0

    override fun send(payload: ByteArray, to: Inet4Address, port: Int) {
      sent = true
    }

    @Synchronized
    override fun receive(timeoutMs: Int): IdentDatagram? {
      if (sent && next < answers.size) {
        Thread.sleep(delayMs)
        val (from, body) = answers[next++]
        return IdentDatagram(InetAddress.getByName(from), body.toByteArray(StandardCharsets.UTF_8), false)
      }
      Thread.sleep(minOf(timeoutMs, 20).toLong())
      return null
    }

    override fun close() {}
  }

  private class Connection(
    url: URL,
    private val answerAfterMs: Long,
    private val body: String,
    private val onConnect: () -> Unit,
    private val failsToConnect: Boolean = false,
  ) : HttpURLConnection(url) {
    private val closed = CountDownLatch(1)

    override fun connect() {
      onConnect()
      if (failsToConnect) throw IOException("refused")
      if (closed.await(answerAfterMs, TimeUnit.MILLISECONDS)) throw IOException("closed")
    }

    override fun disconnect() = closed.countDown()

    override fun usingProxy() = false

    override fun getResponseCode() = 200

    override fun getInputStream() = body.byteInputStream(StandardCharsets.UTF_8)
  }

  // ---- answers that name no product are not answers --------------------------------------------------------

  @Test
  fun `an answer that names no product is not a hint`() {
    val broadcast = IdentBroadcast({ listOf(network) }, { throw AssertionError() }, { token }, { _, _ -> })
    val datagram = IdentDatagram(ip("192.168.1.77"), identBody(null).toByteArray(), false)

    assertNull(broadcast.answerToHint(network, token, datagram))
  }

  @Test
  fun `a product that is not a non-blank string is not a hint`() {
    val broadcast = IdentBroadcast({ listOf(network) }, { throw AssertionError() }, { token }, { _, _ -> })
    listOf("null", "123", "true", """{"name":"C64"}""", "[]", "\"\"", "\"   \"").forEach { product ->
      val body = """{"product":$product,"your_string":"$token"}"""
      val datagram = IdentDatagram(ip("192.168.1.77"), body.toByteArray(), false)

      assertNull("product $product was taken as a hint", broadcast.answerToHint(network, token, datagram))
    }
  }

  @Test
  fun `answers that name no product do not use up the allowance that later genuine answers need`() {
    val junk = (1..IdentBroadcast.MAX_ANSWERS + 8).map { "192.168.1.${it + 100}" to identBody(null) }
    val genuine = "192.168.1.50" to identBody()
    val hints = Collections.synchronizedList(mutableListOf<IdentHint>())
    IdentBroadcast({ listOf(network) }, { AnsweringSocket(junk + genuine) }, { token }, { _, _ -> })
      .find(1_500, { false }) { hints.add(it) }

    assertEquals(listOf("192.168.1.50"), hints.map { it.address })
  }

  // ---- the confirmation of an answer is owned by the ident search -------------------------------------------

  @Test
  fun `an answer is still confirmed when the ordinary probes have ended before its connection answers`() {
    plugin.identSocketFactory = { AnsweringSocket(listOf("192.168.1.77" to identBody())) }
    plugin.httpConnectionFactory = { url ->
      if (url.host == "192.168.1.77") Connection(url, 400, infoAnswer, {}) else Connection(url, 0, "", {}, failsToConnect = true)
    }

    val run = plugin.runDiscovery(listOf("saved.invalid"), false, 5_000, 1_000, 4, ScanHandle()) { }

    assertEquals(listOf("192.168.1.77"), run.candidates.map { it.address })
  }

  @Test
  fun `an address that a probe of the search has answered is not asked again on the port it answered`() {
    val asked = Collections.synchronizedList(mutableListOf<String>())
    plugin.identSocketFactory = { AnsweringSocket(listOf("192.168.1.77" to identBody()), delayMs = 500) }
    plugin.httpConnectionFactory = { url ->
      Connection(url, 0, infoAnswer, { asked.add(url.host) })
    }

    val run = plugin.runDiscovery(listOf("192.168.1.77"), false, 5_000, 300, 4, ScanHandle()) { }

    assertEquals(listOf("192.168.1.77"), asked.toList())
    assertEquals(1, run.candidates.size)
  }

  // ---- the end of a search cleans up whatever way it comes -------------------------------------------------

  private fun liveThreads(name: String) = Thread.getAllStackTraces().keys.count { it.name == name && it.isAlive }

  @Test
  fun `destroying the plugin while a search awaits an answer leaves no worker and closes the connection`() {
    val connecting = CountDownLatch(1)
    val disconnected = CountDownLatch(1)
    plugin.identSocketFactory = { AnsweringSocket(listOf("192.168.1.77" to identBody())) }
    plugin.httpConnectionFactory = { url ->
      object : HttpURLConnection(url) {
        override fun connect() {
          connecting.countDown()
          val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30)
          var closed = false
          while (!closed) {
            val remaining = deadline - System.nanoTime()
            if (remaining <= 0) throw IOException("never closed")
            try {
              closed = disconnected.await(remaining, TimeUnit.NANOSECONDS)
            } catch (interrupted: InterruptedException) {
              continue
            }
          }
          throw IOException("closed")
        }

        override fun disconnect() = disconnected.countDown()

        override fun usingProxy() = false
      }
    }
    val baseline = liveThreads("device-discovery-hint")
    val call = org.mockito.Mockito.mock(com.getcapacitor.PluginCall::class.java)
    org.mockito.Mockito.`when`(call.getBoolean("includeLanScan")).thenReturn(false)
    org.mockito.Mockito.`when`(call.getInt("timeoutMs")).thenReturn(20_000)
    plugin.discover(call)
    assertTrue(connecting.await(5, TimeUnit.SECONDS))

    plugin.shutDown()

    assertTrue("the confirmation connection was not closed", disconnected.await(3, TimeUnit.SECONDS))
    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(3)
    while (System.nanoTime() < deadline && liveThreads("device-discovery-hint") > baseline) Thread.sleep(20)
    assertEquals("a worker of the ident search survived", baseline, liveThreads("device-discovery-hint"))
  }

  @Test
  fun `canceling the search ends the wait for a confirmation that ignores interrupts and closed connections`() {
    val connecting = CountDownLatch(1)
    val release = CountDownLatch(1)
    plugin.identSocketFactory = { AnsweringSocket(listOf("192.168.1.77" to identBody())) }
    plugin.httpConnectionFactory = { url ->
      object : HttpURLConnection(url) {
        override fun connect() {
          connecting.countDown()
          var released = false
          while (!released) {
            try {
              released = release.await(30, TimeUnit.SECONDS)
            } catch (interrupted: InterruptedException) {
              continue
            }
          }
        }

        override fun disconnect() {}

        override fun usingProxy() = false
      }
    }
    val scan = ScanHandle()
    val returned = CountDownLatch(1)
    Thread {
        plugin.runDiscovery(emptyList(), false, 20_000, 5_000, 4, scan) { }
        returned.countDown()
      }
      .apply { isDaemon = true }
      .start()
    assertTrue(connecting.await(5, TimeUnit.SECONDS))
    Thread.sleep(IdentBroadcast.IDENT_WINDOW_MS + 500L)

    scan.cancel()
    val returnedInTime = returned.await(3, TimeUnit.SECONDS)
    release.countDown()

    assertTrue("the search waited for a confirmation that cannot end", returnedInTime)
  }

  // ---- the probe limit is shared by every instance of the plugin ---------------------------------------------

  @Test
  fun `a plugin created while the probes of another are still blocked does not add a pool on top of them`() {
    val blocking = CountDownLatch(DeviceDiscoveryPlugin.MAX_PROBE_CONCURRENCY)
    val release = CountDownLatch(1)
    plugin.httpConnectionFactory = { url ->
      object : HttpURLConnection(url) {
        override fun connect() {
          blocking.countDown()
          release.await(10, TimeUnit.SECONDS)
          throw IOException("released")
        }

        override fun disconnect() {}

        override fun usingProxy() = false
      }
    }
    val hosts = (1..DeviceDiscoveryPlugin.MAX_PROBE_CONCURRENCY).map { "192.0.2.$it" }
    val first = Thread { plugin.runDiscovery(hosts, false, 15_000, 5_000, 64, null) { } }.apply { start() }
    assertTrue(blocking.await(5, TimeUnit.SECONDS))
    val replacement = offlineDiscoveryPlugin()
    val asked = AtomicInteger()
    replacement.httpConnectionFactory = { url -> Connection(url, 0, infoAnswer, { asked.incrementAndGet() }) }

    val second = Thread { replacement.runDiscovery(listOf("192.0.2.200"), false, 1_000, 300, 4, null) { } }.apply { start() }
    second.join(1_500)
    val askedWhileBlocked = asked.get()
    release.countDown()
    first.join(5_000)

    assertEquals("the replacement asked while every permit was held", 0, askedWhileBlocked)
    assertNotNull(replacement)
    assertFalse(first.isAlive)
  }
}
