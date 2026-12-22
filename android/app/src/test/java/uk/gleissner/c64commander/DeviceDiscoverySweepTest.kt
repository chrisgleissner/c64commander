/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.net.Network
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.SocketTimeoutException
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.Mockito.mock
import org.robolectric.RobolectricTestRunner

/** What one tap on "Search this network" asks, how long it may take, and how an ident answer is confirmed. */
@RunWith(RobolectricTestRunner::class)
class DeviceDiscoverySweepTest {
  private lateinit var plugin: DeviceDiscoveryPlugin

  @Before
  fun setUp() {
    plugin = offlineDiscoveryPlugin()
  }

  private val token = "0123456789abcdef0123456789abcdef"
  private val c64Answer = """{"product":"C64 Ultimate","hostname":"c64u","unique_id":"abc123"}"""

  private fun ip(text: String) = InetAddress.getByName(text) as Inet4Address

  private class ScriptedConnection(
    url: URL,
    private val onConnect: () -> Unit,
    private val answer: String,
  ) : HttpURLConnection(url) {
    override fun connect() = onConnect()

    override fun disconnect() {}

    override fun usingProxy() = false

    override fun getResponseCode() = 200

    override fun getInputStream() = answer.byteInputStream(StandardCharsets.UTF_8)
  }

  private fun hosts(prefix: String, count: Int) = (1..count).map { "$prefix.$it" }

  // ---- one tap asks each address once ----------------------------------------------------------------------

  @Test
  fun `a sweep asks each address once on port eighty and does not ask the ones that stayed silent again`() {
    val attempts = ConcurrentHashMap<String, AtomicInteger>()
    plugin.lanHostEnumerator = { hosts("192.168.1", 40) }
    plugin.httpConnectionFactory = { url ->
      ScriptedConnection(
        url,
        onConnect = {
          attempts.computeIfAbsent("${url.host}:${url.port}") { AtomicInteger() }.incrementAndGet()
          throw SocketTimeoutException("silent")
        },
        answer = c64Answer,
      )
    }

    val run = plugin.runDiscovery(emptyList(), true, 8_000, 300, 8, null) { }

    assertEquals(40, attempts.size)
    assertEquals("an address was asked more than once", emptyList<String>(), attempts.filter { it.value.get() != 1 }.keys.toList())
    assertEquals(40, run.completedTargets)
    assertFalse(run.incomplete)
  }

  @Test
  fun `an address of a local network beside mobile data is asked through that network`() {
    val wifi = mock(Network::class.java)
    val overWifi = Collections.synchronizedSet(mutableSetOf<String>())
    val overDefault = Collections.synchronizedSet(mutableSetOf<String>())
    plugin.lanHostEnumerator = { hosts("192.168.1", 3) }
    plugin.localRoutes = { { address -> wifi.takeIf { address.hostAddress.orEmpty().startsWith("192.168.1.") } } }
    plugin.networkConnectionFactory = { network, url ->
      assertEquals(wifi, network)
      ScriptedConnection(url, onConnect = { overWifi.add(url.host) }, answer = c64Answer)
    }
    plugin.httpConnectionFactory = { url ->
      ScriptedConnection(url, onConnect = { overDefault.add(url.host); throw ConnectException("refused") }, answer = c64Answer)
    }

    val run = plugin.runDiscovery(listOf("10.0.0.5"), true, 8_000, 300, 8, null) { }

    assertEquals(hosts("192.168.1", 3).toSet(), overWifi)
    assertEquals(setOf("10.0.0.5"), overDefault)
    assertEquals(1, run.candidates.size)
  }

  @Test
  fun `a saved hostname that timed out is still retried once because it is not an address of the sweep`() {
    val attempts = AtomicInteger()
    plugin.httpConnectionFactory = { url ->
      ScriptedConnection(url, onConnect = { attempts.incrementAndGet(); throw SocketTimeoutException("slow") }, answer = c64Answer)
    }

    plugin.runDiscovery(listOf("c64u"), false, 8_000, 300, 8, null) { }

    assertEquals(2, attempts.get())
  }

  @Test
  fun `a saved custom port is asked once on every address only after port eighty is done`() {
    val order = Collections.synchronizedList(mutableListOf<Pair<String, Int>>())
    plugin.lanHostEnumerator = { hosts("192.168.1", 20) }
    plugin.httpConnectionFactory = { url ->
      ScriptedConnection(
        url,
        onConnect = {
          if (url.host == "192.168.1.20" && url.port == 80) Thread.sleep(100)
          order.add(url.host to url.port)
          throw ConnectException("refused")
        },
        answer = c64Answer,
      )
    }
    // A shorter timeout adds a second worker, which can record a custom-port probe before the last one on port 80.
    val timeoutMs = 60_000
    assertEquals(1, plugin.effectiveConcurrency(41, timeoutMs, 300, 1))

    plugin.runDiscovery(listOf("10.9.9.9:8080"), true, timeoutMs, 300, 1, null) { }

    val lanAttempts = order.filter { it.first.startsWith("192.168.1.") }
    assertEquals(20, lanAttempts.count { it.second == 80 })
    assertEquals(20, lanAttempts.count { it.second == 8080 })
    assertEquals("port 80 first", List(20) { 80 }, lanAttempts.take(20).map { it.second })
  }

  // ---- the deadline fits the plan ---------------------------------------------------------------------------

  @Test
  fun `the deadline of a sweep is sized for the whole plan at the widest concurrency`() {
    assertEquals(13_000, plugin.sweepBudgetMs(1_012, 650))
    assertEquals(6_500, plugin.sweepBudgetMs(506, 650))
    assertEquals(DeviceDiscoveryPlugin.MAX_SWEEP_MS, plugin.sweepBudgetMs(100_000, 650))
  }

  @Test
  fun `a sweep of two networks and a saved custom port completes inside the deadline the caller asked for`() {
    plugin.lanHostEnumerator = { hosts("10.0.0", 253) + hosts("192.168.1", 253) }
    plugin.httpConnectionFactory = { url ->
      ScriptedConnection(url, onConnect = { Thread.sleep(100); throw SocketTimeoutException("silent") }, answer = c64Answer)
    }

    val run = plugin.runDiscovery(listOf("10.0.0.9:8080"), true, 1_000, 200, 8, null) { }

    assertEquals(run.plannedTargets, run.completedTargets)
    assertTrue("planned ${run.plannedTargets}", run.plannedTargets > 1_000)
    assertFalse(run.incomplete)
  }

  @Test
  fun `a sweep that could not ask every address in its time is reported incomplete not as nothing found`() {
    plugin.lanHostEnumerator = { hosts("192.168.1", 100) }
    plugin.httpConnectionFactory = { url ->
      object : HttpURLConnection(url) {
        override fun connect() {
          Thread.sleep(2_000)
        }

        override fun disconnect() {}

        override fun usingProxy() = false

        override fun getResponseCode() = 200
      }
    }

    val sweep = plugin.runDiscovery(emptyList(), true, 1_000, 200, 8, null) { }
    val light = plugin.runDiscovery(listOf("192.0.2.9"), false, 1_000, 200, 8, null) { }

    assertTrue(sweep.incomplete)
    assertFalse("a search that does not sweep never claims to be incomplete", light.incomplete)
  }

  // ---- an ident answer is confirmed on the right ports, through the right network ----------------------------

  private class OneAnswerSocket(private val from: String, private val token: String, private val delayMs: Long = 0) :
    IdentSocket {
    @Volatile private var sent = false
    @Volatile private var delivered = false

    override fun send(payload: ByteArray, to: Inet4Address, port: Int) {
      sent = true
    }

    override fun receive(timeoutMs: Int): IdentDatagram? {
      if (sent && !delivered) {
        Thread.sleep(delayMs)
        delivered = true
        val body = """{"product":"C64 Ultimate","your_string":"$token"}"""
        return IdentDatagram(InetAddress.getByName(from), body.toByteArray(StandardCharsets.UTF_8), false)
      }
      Thread.sleep(minOf(timeoutMs, 20).toLong())
      return null
    }

    override fun close() {}
  }

  @Test
  fun `an address that answers the broadcast is also asked on the custom port of a saved C64`() {
    plugin.identNetworks = { listOf(IdentNetwork("wlan0", ip("10.0.4.9"), 22)) }
    plugin.identToken = { token }
    plugin.identSocketFactory = { OneAnswerSocket("10.0.5.77", token) }
    val asked = Collections.synchronizedList(mutableListOf<String>())
    plugin.httpConnectionFactory = { url ->
      ScriptedConnection(
        url,
        onConnect = {
          asked.add("${url.host}:${url.port}")
          if (url.host == "c64-old-name" || (url.host == "10.0.5.77" && url.port == 80)) throw ConnectException("refused")
        },
        answer = c64Answer,
      )
    }

    val run = plugin.runDiscovery(listOf("c64-old-name:8080"), false, 3_000, 300, 8, null) { }

    val found = run.candidates.single { it.address == "10.0.5.77" }
    assertEquals(8080, found.httpPort)
    assertTrue(asked.indexOf("10.0.5.77:80") < asked.indexOf("10.0.5.77:8080"))
  }

  @Test
  fun `an ident answer is confirmed over the network it came from and not over the default one`() {
    val androidNetwork = mock(Network::class.java)
    plugin.identNetworks = { listOf(IdentNetwork("eth0", ip("192.168.1.20"), 24, androidNetwork)) }
    plugin.identToken = { token }
    plugin.identSocketFactory = { OneAnswerSocket("192.168.1.77", token) }
    val usedNetworks = Collections.synchronizedList(mutableListOf<Network>())
    plugin.networkConnectionFactory = { network, url ->
      usedNetworks.add(network)
      ScriptedConnection(url, onConnect = {}, answer = c64Answer)
    }
    plugin.httpConnectionFactory = { throw AssertionError("an ident answer was confirmed over the default network") }

    val run = plugin.runDiscovery(emptyList(), false, 3_000, 300, 8, null) { }

    assertNotNull(run.candidates.singleOrNull { it.address == "192.168.1.77" })
    assertEquals(listOf(androidNetwork), usedNetworks.toList())
  }

  @Test
  fun `two networks that both use the same address range are each asked through their own network`() {
    val ethernet = mock(Network::class.java)
    val wifi = mock(Network::class.java)
    plugin.identNetworks =
      { listOf(IdentNetwork("eth0", ip("192.168.1.20"), 24, ethernet), IdentNetwork("wlan0", ip("192.168.1.30"), 24, wifi)) }
    plugin.identToken = { token }
    plugin.identSocketFactory = { network -> OneAnswerSocket("192.168.1.77", token, if (network.name == "wlan0") 800 else 0) }
    val usedNetworks = Collections.synchronizedList(mutableListOf<Network>())
    plugin.networkConnectionFactory = { network, url ->
      usedNetworks.add(network)
      ScriptedConnection(url, onConnect = {}, answer = c64Answer)
    }

    plugin.runDiscovery(emptyList(), false, 3_000, 300, 8, null) { }

    assertEquals(setOf(ethernet, wifi), usedNetworks.toSet())
    assertEquals(2, usedNetworks.size)
  }

  // ---- a 401 is not an Ultimate ------------------------------------------------------------------------------

  private fun probeAnswering(code: Int, body: String): DiscoveryCandidate? {
    plugin.httpConnectionFactory = { url ->
      object : HttpURLConnection(url) {
        override fun connect() {}

        override fun disconnect() {}

        override fun usingProxy() = false

        override fun getResponseCode() = code

        override fun getErrorStream() = body.byteInputStream(StandardCharsets.UTF_8)
      }
    }
    return plugin.runProbes(listOf(DeviceDiscoveryPlugin.DiscoveryTarget("192.0.2.5", 80, "test")), 3_000, 500, 1).firstOrNull()
  }

  @Test
  fun `a password-protected Ultimate is only what answers 403 with its forbidden envelope`() {
    assertNotNull(probeAnswering(403, """{"errors":["Forbidden."]}"""))
    assertTrue(probeAnswering(403, """{"errors":["Forbidden."]}""")!!.requiresPassword)
  }

  @Test
  fun `a generic 401 is not a password-protected Ultimate whatever its body says`() {
    assertNull(probeAnswering(401, ""))
    assertNull(probeAnswering(401, "<html>Unauthorized</html>"))
    assertNull(probeAnswering(401, """{"errors":["Forbidden."]}"""))
  }

  @Test
  fun `a forbidden JSON that is not the Ultimate's error is not an Ultimate`() {
    assertNull(probeAnswering(403, """{"errors":["Something else"]}"""))
    assertNull(probeAnswering(403, """{"errors":"Forbidden."}"""))
    assertNull(probeAnswering(403, """{"error":"Forbidden."}"""))
  }
}
