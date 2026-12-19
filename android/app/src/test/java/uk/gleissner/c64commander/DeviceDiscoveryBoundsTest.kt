/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.Mockito.any
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner
import org.robolectric.shadows.ShadowLog

/** What a search may ask: built-in names only inside a private network, no sweep unless asked, and its limits. */
@RunWith(RobolectricTestRunner::class)
class DeviceDiscoveryBoundsTest {
  private lateinit var plugin: DeviceDiscoveryPlugin

  @Before
  fun setUp() {
    plugin = offlineDiscoveryPlugin()
  }

  private val infoAnswer = """{"product":"Ultimate 64","hostname":"u64","unique_id":"abc123"}"""

  private fun ip(text: String) = InetAddress.getByName(text) as Inet4Address

  private class AnsweringConnection(url: URL, private val body: String, private val onConnect: () -> Unit = {}) :
    HttpURLConnection(url) {
    override fun connect() = onConnect()

    override fun disconnect() {}

    override fun usingProxy() = false

    override fun getResponseCode() = 200

    override fun getInputStream() = body.byteInputStream(StandardCharsets.UTF_8)
  }

  // ---- built-in names stay inside a private network --------------------------------------------------------

  private fun namesAsked(resolved: Map<String, String>, builtIn: List<String>, known: List<String> = emptyList()): List<String> {
    val asked = Collections.synchronizedList(mutableListOf<String>())
    plugin.hostResolver = { host -> resolved[host]?.let { InetAddress.getByName(it) } }
    plugin.httpConnectionFactory = { url -> AnsweringConnection(url, infoAnswer, onConnect = { asked.add(url.host) }) }
    plugin.runDiscovery(known, false, 3_000, 300, 4, null, builtIn) { }
    return asked.toList()
  }

  @Test
  fun `a built-in name that resolves to a public address is never asked`() {
    val asked = namesAsked(mapOf("c64u" to "93.184.216.34"), listOf("c64u"))

    assertEquals(emptyList<String>(), asked)
  }

  @Test
  fun `a built-in name that resolves inside a private or link-local network is asked`() {
    val asked = namesAsked(mapOf("c64u" to "192.168.1.64", "u64" to "169.254.7.8", "Ultimate" to "10.1.2.3"), listOf("c64u", "u64", "Ultimate"))

    assertEquals(setOf("c64u", "u64", "Ultimate"), asked.toSet())
  }

  @Test
  fun `a built-in name that does not resolve is not asked`() {
    assertEquals(emptyList<String>(), namesAsked(emptyMap(), listOf("c64u")))
  }

  @Test
  fun `a name that a person saved or typed is asked wherever it resolves`() {
    val asked = namesAsked(mapOf("my-c64.example.org" to "93.184.216.34"), emptyList(), known = listOf("my-c64.example.org"))

    assertEquals(listOf("my-c64.example.org"), asked)
  }

  @Test
  fun `a saved name is not restricted when the built-in list holds the same name`() {
    val asked = namesAsked(mapOf("c64u" to "93.184.216.34"), listOf("c64u"), known = listOf("c64u"))

    assertEquals(listOf("c64u"), asked)
  }

  // ---- no sweep unless the caller asks ---------------------------------------------------------------------

  @Test
  fun `a search that does not say whether to sweep asks no address of the network`() {
    val enumerated = AtomicInteger()
    plugin.lanHostEnumerator = { enumerated.incrementAndGet(); listOf("192.168.1.9") }
    plugin.httpConnectionFactory = { url -> AnsweringConnection(url, infoAnswer) }
    val call = mock(PluginCall::class.java)
    `when`(call.getBoolean("includeLanScan")).thenReturn(null)
    `when`(call.getInt("timeoutMs")).thenReturn(1_000)
    val done = CountDownLatch(1)
    val payload = arrayOfNulls<JSObject>(1)
    doAnswer { invocation ->
      payload[0] = invocation.getArgument(0) as JSObject
      done.countDown()
      null
    }.`when`(call).resolve(any())

    plugin.discover(call)

    assertTrue(done.await(5, TimeUnit.SECONDS))
    assertEquals(0, enumerated.get())
    assertFalse(payload[0]!!.getBoolean("incomplete"))
  }

  // ---- probe permits are given back ------------------------------------------------------------------------

  @Test
  fun `more probes than the permits allow are all answered because every permit is given back`() {
    val asked = AtomicInteger()
    plugin.httpConnectionFactory = { url -> AnsweringConnection(url, infoAnswer, onConnect = { asked.incrementAndGet() }) }
    val hosts = (1..DeviceDiscoveryPlugin.MAX_PROBE_CONCURRENCY * 2 + 10).map { "192.0.2.$it" }

    val run = plugin.runDiscovery(hosts, false, 20_000, 300, 64, null) { }

    assertEquals(hosts.size, asked.get())
    assertEquals(hosts.size, run.completedTargets)
  }

  @Test
  fun `a probe that fails gives its permit back too`() {
    val asked = AtomicInteger()
    plugin.httpConnectionFactory = { url ->
      AnsweringConnection(url, infoAnswer, onConnect = { asked.incrementAndGet(); throw IOException("refused") })
    }
    val hosts = (1..DeviceDiscoveryPlugin.MAX_PROBE_CONCURRENCY + 20).map { "192.0.2.$it" }

    plugin.runDiscovery(hosts, false, 20_000, 300, 64, null) { }
    plugin.runDiscovery(hosts.take(10), false, 5_000, 300, 64, null) { }

    assertEquals(hosts.size + 10, asked.get())
  }

  // ---- the ident search sees the widest and the narrowest networks ------------------------------------------

  private fun lanInterface(prefix: Int) = LanInterface("wlan0", ip("192.168.1.20"), prefix, LanLinkKind.WIFI)

  @Test
  fun `identNetworks cover prefixes from eight to thirty`() {
    val inventory = NetworkInventory(null) { _, _ -> }

    assertEquals(listOf(30), inventory.identNetworks(listOf(lanInterface(30))).map { it.prefixLength })
    assertEquals(listOf(8), inventory.identNetworks(listOf(lanInterface(8))).map { it.prefixLength })
    assertTrue(inventory.identNetworks(listOf(lanInterface(31))).isEmpty())
    assertTrue(inventory.identNetworks(listOf(lanInterface(32))).isEmpty())
    assertTrue(inventory.identNetworks(listOf(lanInterface(7))).isEmpty())
  }

  @Test
  fun `a slash 30 network has two usable hosts and the broadcast of its own block`() {
    val network = IdentNetwork("wlan0", ip("192.168.1.21"), 30)

    assertEquals(ip("192.168.1.23"), network.broadcast)
    assertTrue(network.contains(ip("192.168.1.22")))
    assertFalse(network.contains(ip("192.168.1.24")))
    assertFalse(network.contains(ip("192.168.1.19")))
  }

  // ---- a canceled scan closes the connection it is handed ---------------------------------------------------

  @Test
  fun `a connection tracked by an already canceled scan is closed and refused`() {
    val disconnected = AtomicInteger()
    val connection =
      object : HttpURLConnection(URL("http://192.0.2.1/v1/info")) {
        override fun connect() {}

        override fun disconnect() {
          disconnected.incrementAndGet()
        }

        override fun usingProxy() = false
      }
    val scan = ScanHandle()
    scan.cancel()

    assertFalse(scan.track(connection))
    assertEquals(1, disconnected.get())
  }

  // ---- an ident answer after the search ended -------------------------------------------------------------

  private class LateAnswerSocket(private val from: String, private val token: String, private val release: CountDownLatch) :
    IdentSocket {
    @Volatile private var sent = false

    @Volatile private var delivered = false

    override fun send(payload: ByteArray, to: Inet4Address, port: Int) {
      sent = true
    }

    override fun receive(timeoutMs: Int): IdentDatagram? {
      if (sent && !delivered) {
        release.await()
        delivered = true
        val body = """{"product":"C64 Ultimate","your_string":"$token"}"""
        return IdentDatagram(InetAddress.getByName(from), body.toByteArray(StandardCharsets.UTF_8), false)
      }
      Thread.sleep(minOf(timeoutMs, 10).toLong())
      return null
    }

    override fun close() {}
  }

  @Test
  fun `an ident answer that comes in after the search has ended is not an error of the ident thread`() {
    ShadowLog.clear()
    val release = CountDownLatch(1)
    val token = "t".repeat(32)
    plugin.identNetworks = { listOf(IdentNetwork("wlan0", ip("10.0.4.9"), 22)) }
    plugin.identToken = { token }
    plugin.identSocketFactory = { LateAnswerSocket("10.0.4.77", token, release) }
    plugin.httpConnectionFactory = { url -> AnsweringConnection(url, infoAnswer) }
    val identThreadsBefore = Thread.getAllStackTraces().keys.count { it.name == "device-discovery-ident" }

    try {
      plugin.runDiscovery(emptyList(), false, 1_000, 300, 4, null) { }
    } finally {
      release.countDown()
    }
    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(3)
    while (System.nanoTime() < deadline && Thread.getAllStackTraces().keys.count { it.name == "device-discovery-ident" } > identThreadsBefore) {
      Thread.sleep(20)
    }

    val identWarnings = ShadowLog.getLogs().filter { it.msg?.contains("ident") == true && it.type >= android.util.Log.WARN }
    assertEquals("no warning about the ident search: ${identWarnings.map { it.msg }}", 0, identWarnings.size)
  }
}
