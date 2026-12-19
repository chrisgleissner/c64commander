/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import java.io.IOException
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.Mockito.any
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.mock
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner

/** How a search ends: cancelled, past its deadline while queued, when its plugin is destroyed, and what it counts. */
@RunWith(RobolectricTestRunner::class)
class DeviceDiscoveryLifecycleTest {
  private lateinit var plugin: DeviceDiscoveryPlugin

  @Before
  fun setUp() {
    plugin = offlineDiscoveryPlugin()
  }

  private val infoAnswer = """{"product":"Ultimate 64","hostname":"u64","unique_id":"abc123"}"""

  private fun ip(text: String) = InetAddress.getByName(text) as Inet4Address

  /** connect() holds until disconnect() unless [ignoresDisconnect], and for at most [holdMs]. */
  private inner class HoldingConnection(
    url: URL,
    private val holdMs: Long,
    private val ignoresDisconnect: Boolean = false,
    private val onConnect: () -> Unit = {},
  ) : HttpURLConnection(url) {
    private val released = CountDownLatch(1)

    override fun connect() {
      onConnect()
      val endsAt = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(holdMs)
      while (System.nanoTime() < endsAt) {
        try {
          if (released.await(20, TimeUnit.MILLISECONDS)) throw IOException("closed")
        } catch (interrupted: InterruptedException) {
          // Like a socket connect, this connection keeps holding when it is interrupted.
        }
      }
    }

    override fun disconnect() {
      if (!ignoresDisconnect) released.countDown()
    }

    override fun usingProxy() = false

    override fun getResponseCode() = 200

    override fun getInputStream() = infoAnswer.byteInputStream(StandardCharsets.UTF_8)
  }

  private fun discoverCall(
    scanId: String,
    host: String,
    results: MutableMap<String, JSObject>,
    done: CountDownLatch,
    timeoutMs: Int = 8_000,
    answered: MutableMap<String, Long>? = null,
  ): PluginCall {
    val call = mock(PluginCall::class.java)
    `when`(call.getArray("knownHosts")).thenReturn(JSArray().apply { put(host) })
    `when`(call.getBoolean("includeLanScan")).thenReturn(false)
    `when`(call.getInt("timeoutMs")).thenReturn(timeoutMs)
    `when`(call.getInt("connectTimeoutMs")).thenReturn(5_000)
    `when`(call.getString("scanId")).thenReturn(scanId)
    doAnswer { invocation ->
      results[scanId] = invocation.getArgument(0) as JSObject
      answered?.put(scanId, System.nanoTime())
      done.countDown()
      null
    }.`when`(call).resolve(any())
    return call
  }

  private fun cancelCall(scanId: String): PluginCall {
    val call = mock(PluginCall::class.java)
    `when`(call.getString("scanId")).thenReturn(scanId)
    return call
  }

  @Test
  fun `destroying the plugin ends a running search and a queued one and refuses new ones`() {
    val connecting = CountDownLatch(1)
    val probed = Collections.synchronizedList(mutableListOf<String>())
    plugin.httpConnectionFactory = { url ->
      probed.add(url.host)
      HoldingConnection(url, holdMs = 10_000, onConnect = { connecting.countDown() })
    }
    val results = ConcurrentHashMap<String, JSObject>()
    val done = CountDownLatch(2)
    plugin.discover(discoverCall("running", "192.0.2.50", results, done))
    assertTrue(connecting.await(5, TimeUnit.SECONDS))
    plugin.discover(discoverCall("queued", "192.0.2.60", results, done))

    plugin.shutDown()

    assertTrue("a search was left running after the plugin was destroyed", done.await(3, TimeUnit.SECONDS))
    assertTrue(results.getValue("running").getBoolean("cancelled"))
    assertTrue(results.getValue("queued").getBoolean("cancelled"))
    assertFalse("the queued search probed ${probed.toList()}", probed.contains("192.0.2.60"))
    val late = mock(PluginCall::class.java)
    `when`(late.getArray("knownHosts")).thenReturn(null)
    plugin.discover(late)
    verify(late).reject(org.mockito.ArgumentMatchers.eq("Device discovery is shut down"), org.mockito.ArgumentMatchers.isNull<Exception>())
  }

  @Test
  fun `a search interrupted while it ends after a cancel is reported as canceled and not as a failure`() {
    val connecting = CountDownLatch(1)
    val releaseIdent = CountDownLatch(1)
    plugin.identNetworks = {
      releaseIdent.await(20, TimeUnit.SECONDS)
      emptyList()
    }
    plugin.httpConnectionFactory = { url -> HoldingConnection(url, holdMs = 10_000, onConnect = { connecting.countDown() }) }
    val results = ConcurrentHashMap<String, JSObject>()
    val done = CountDownLatch(1)
    val call = discoverCall("interrupted", "192.0.2.50", results, done, timeoutMs = 20_000)
    plugin.discover(call)
    assertTrue(connecting.await(5, TimeUnit.SECONDS))
    plugin.cancelDiscovery(cancelCall("interrupted"))
    awaitThreadIn(IdentSearch::class.java.name)

    plugin.shutDown()

    assertTrue("the cancelled search was not reported as cancelled", done.await(3, TimeUnit.SECONDS))
    assertTrue(results.getValue("interrupted").getBoolean("cancelled"))
    releaseIdent.countDown()
  }

  private fun awaitThreadIn(className: String) {
    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
    while (Thread.getAllStackTraces().values.none { stack -> stack.any { it.className == className && it.methodName == "await" } }) {
      assertTrue("no thread reached $className.await", System.nanoTime() < deadline)
      Thread.sleep(10)
    }
  }

  @Test
  fun `canceling while an ident answer is being probed ends the search at once`() {
    val probing = CountDownLatch(1)
    plugin.identNetworks = { listOf(IdentNetwork("wlan0", ip("192.168.1.20"), 24)) }
    plugin.identToken = { "t".repeat(32) }
    plugin.identSocketFactory = { AnsweringSocket("192.168.1.77", """{"product":"C64 Ultimate","your_string":"${"t".repeat(32)}"}""") }
    plugin.httpConnectionFactory = { url ->
      HoldingConnection(url, holdMs = 10_000, ignoresDisconnect = true, onConnect = { probing.countDown() })
    }
    val results = ConcurrentHashMap<String, JSObject>()
    val answered = ConcurrentHashMap<String, Long>()
    val done = CountDownLatch(1)
    plugin.discover(discoverCall("ident", "192.0.2.50", results, done, answered = answered))
    assertTrue(probing.await(5, TimeUnit.SECONDS))
    val cancelledAt = System.nanoTime()

    plugin.cancelDiscovery(cancelCall("ident"))

    assertTrue("the search kept waiting for the probe of an ident answer", done.await(2, TimeUnit.SECONDS))
    val endedAfterMs = TimeUnit.NANOSECONDS.toMillis(answered.getValue("ident") - cancelledAt)
    assertTrue("ended $endedAfterMs ms after the cancel", endedAfterMs < 1_500)
    assertTrue(results.getValue("ident").getBoolean("cancelled"))
  }

  /** An ident socket that answers the first broadcast from [from] and then stays quiet. */
  private class AnsweringSocket(private val from: String, private val body: String) : IdentSocket {
    @Volatile private var sent = false
    @Volatile private var delivered = false

    override fun send(payload: ByteArray, to: Inet4Address, port: Int) {
      sent = true
    }

    override fun receive(timeoutMs: Int): IdentDatagram? {
      if (sent && !delivered) {
        delivered = true
        return IdentDatagram(InetAddress.getByName(from), body.toByteArray(StandardCharsets.UTF_8), false)
      }
      Thread.sleep(minOf(timeoutMs, 20).toLong())
      return null
    }

    override fun close() {}
  }

  @Test
  fun `a probe canceled before it gets its permit never opens a connection`() {
    val scan = ScanHandle()
    scan.cancel()
    val connects = AtomicInteger()
    plugin.httpConnectionFactory = { url -> HoldingConnection(url, holdMs = 0, onConnect = { connects.incrementAndGet() }) }

    val result = plugin.guardedProbe(DeviceDiscoveryPlugin.DiscoveryTarget("192.0.2.5", 80, "test"), 500, scan)

    assertNull(result.candidate)
    assertEquals("a cancelled probe connected", 0, connects.get())
  }

  @Test
  fun `a probe canceled after its connection was created never connects it`() {
    val scan = ScanHandle()
    val connects = AtomicInteger()
    plugin.httpConnectionFactory = { url ->
      scan.cancel()
      HoldingConnection(url, holdMs = 0, onConnect = { connects.incrementAndGet() })
    }

    val outcome = plugin.probeOutcome(DeviceDiscoveryPlugin.DiscoveryTarget("192.0.2.5", 80, "test"), 500, scan)

    assertNull(outcome.candidate)
    assertEquals("a cancelled probe connected", 0, connects.get())
  }

  @Test
  fun `a search whose time ran out while it waited behind another is answered incomplete without running`() {
    val connecting = CountDownLatch(1)
    val probed = Collections.synchronizedList(mutableListOf<String>())
    plugin.httpConnectionFactory = { url ->
      probed.add(url.host)
      HoldingConnection(url, holdMs = 10_000, onConnect = { connecting.countDown() })
    }
    val results = ConcurrentHashMap<String, JSObject>()
    val answered = ConcurrentHashMap<String, Long>()
    val done = CountDownLatch(1)
    plugin.discover(discoverCall("first", "192.0.2.50", results, CountDownLatch(1)))
    assertTrue(connecting.await(5, TimeUnit.SECONDS))
    val queuedAt = System.nanoTime()

    plugin.discover(discoverCall("late", "192.0.2.60", results, done, timeoutMs = 1_000, answered = answered))

    assertTrue("a search that waited past its deadline stayed unanswered", done.await(3, TimeUnit.SECONDS))
    val answeredAfterMs = TimeUnit.NANOSECONDS.toMillis(answered.getValue("late") - queuedAt)
    assertTrue("answered after $answeredAfterMs ms", answeredAfterMs in 900..2_000)
    assertTrue(results.getValue("late").getBoolean("incomplete"))
    assertFalse(results.getValue("late").getBoolean("cancelled"))
    assertFalse("the late search probed ${probed.toList()}", probed.contains("192.0.2.60"))
    plugin.cancelDiscovery(cancelCall("first"))
  }

  @Test
  fun `a search canceled while it waits behind another is answered at once not when the other ends`() {
    val connecting = CountDownLatch(1)
    plugin.httpConnectionFactory = { url -> HoldingConnection(url, holdMs = 10_000, onConnect = { connecting.countDown() }) }
    val results = ConcurrentHashMap<String, JSObject>()
    val done = CountDownLatch(1)
    plugin.discover(discoverCall("first", "192.0.2.50", results, CountDownLatch(1)))
    assertTrue(connecting.await(5, TimeUnit.SECONDS))
    plugin.discover(discoverCall("queued", "192.0.2.60", results, done))

    plugin.cancelDiscovery(cancelCall("queued"))

    assertTrue("a cancelled queued search stayed unanswered while another ran", done.await(1, TimeUnit.SECONDS))
    assertTrue(results.getValue("queued").getBoolean("cancelled"))
    plugin.cancelDiscovery(cancelCall("first"))
  }

  @Test
  fun `scanned hosts counts ident probes that finished not the ones still waiting`() {
    val hints = (1..8).map { "192.168.1.${70 + it}" }
    plugin.identNetworks = { listOf(IdentNetwork("wlan0", ip("192.168.1.20"), 24)) }
    plugin.identToken = { "t".repeat(32) }
    plugin.identSocketFactory = { ManyAnswersSocket(hints, "t".repeat(32)) }
    plugin.httpConnectionFactory = { url -> HoldingConnection(url, holdMs = 700, ignoresDisconnect = true) }

    val run = plugin.runDiscovery(emptyList(), false, 1_000, 3_000, 8, null) { }

    assertEquals(8, run.plannedTargets)
    assertEquals("only the four probes that finished are scanned", 4, run.completedTargets)
  }

  private class ManyAnswersSocket(private val from: List<String>, private val token: String) : IdentSocket {
    @Volatile private var sent = false
    private var next = 0

    override fun send(payload: ByteArray, to: Inet4Address, port: Int) {
      sent = true
    }

    @Synchronized
    override fun receive(timeoutMs: Int): IdentDatagram? {
      if (sent && next < from.size) {
        val body = """{"product":"C64 Ultimate","your_string":"$token"}"""
        return IdentDatagram(InetAddress.getByName(from[next++]), body.toByteArray(StandardCharsets.UTF_8), false)
      }
      Thread.sleep(minOf(timeoutMs, 20).toLong())
      return null
    }

    override fun close() {}
  }
}
