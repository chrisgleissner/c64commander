/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.getcapacitor.Bridge
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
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
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class DeviceDiscoveryCancellationTest {
  private lateinit var plugin: DeviceDiscoveryPlugin

  @Before
  fun setUp() {
    plugin = offlineDiscoveryPlugin()
  }

  private val infoAnswer = """{"product":"Ultimate 64","hostname":"u64","unique_id":"abc123"}"""

  /** A connection whose connect() waits until it is disconnected, or until [holdMs] pass when [ignoresDisconnect]. */
  private inner class HangingConnection(
    url: URL,
    private val started: () -> Unit,
    private val ignoresDisconnect: Boolean = false,
    private val holdMs: Long = 10_000,
    private val onDisconnect: () -> Unit = {},
    private val ended: () -> Unit = {},
  ) : HttpURLConnection(url) {
    private val released = CountDownLatch(1)

    override fun connect() {
      started()
      try {
        val endsAt = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(holdMs)
        while (System.nanoTime() < endsAt) {
          try {
            if (released.await(20, TimeUnit.MILLISECONDS)) throw IOException("closed")
          } catch (interrupted: InterruptedException) {
            // A connect() that ignores interrupts, like a socket connect, keeps holding until its own end.
          }
        }
      } finally {
        ended()
      }
    }

    override fun disconnect() {
      onDisconnect()
      if (!ignoresDisconnect) released.countDown()
    }

    override fun usingProxy() = false

    override fun getResponseCode() = 200

    override fun getInputStream() = infoAnswer.byteInputStream(StandardCharsets.UTF_8)
  }

  private fun hostTargets(count: Int) =
    (1..count).map { DeviceDiscoveryPlugin.DiscoveryTarget("192.0.2.$it", 80, "test") }

  private fun discoverCall(scanId: String, host: String, results: MutableMap<String, JSObject>, done: CountDownLatch): PluginCall {
    val call = mock(PluginCall::class.java)
    `when`(call.getArray("knownHosts")).thenReturn(JSArray().apply { put(host) })
    `when`(call.getBoolean("includeLanScan")).thenReturn(false)
    `when`(call.getInt("timeoutMs")).thenReturn(8_000)
    `when`(call.getInt("connectTimeoutMs")).thenReturn(5_000)
    `when`(call.getString("scanId")).thenReturn(scanId)
    doAnswer { invocation ->
      results[scanId] = invocation.getArgument(0) as JSObject
      done.countDown()
      null
    }.`when`(call).resolve(any())
    return call
  }

  private fun cancelCall(scanId: String?): PluginCall {
    val call = mock(PluginCall::class.java)
    `when`(call.getString("scanId")).thenReturn(scanId)
    return call
  }

  @Test
  fun `canceling a running scan closes its connections and ends it without waiting for the deadline`() {
    val connecting = CountDownLatch(1)
    val disconnected = AtomicInteger()
    plugin.httpConnectionFactory = { url ->
      HangingConnection(url, started = { connecting.countDown() }, onDisconnect = { disconnected.incrementAndGet() })
    }
    val results = java.util.concurrent.ConcurrentHashMap<String, JSObject>()
    val done = CountDownLatch(1)
    plugin.discover(discoverCall("scan-a", "192.0.2.50", results, done))
    assertTrue(connecting.await(5, TimeUnit.SECONDS))
    val cancelledAt = System.nanoTime()

    plugin.cancelDiscovery(cancelCall("scan-a"))

    assertTrue("the search did not end", done.await(2, TimeUnit.SECONDS))
    val endedAfterMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - cancelledAt)
    assertTrue("ended $endedAfterMs ms after the cancel", endedAfterMs < 1_500)
    assertTrue(results.getValue("scan-a").getBoolean("cancelled"))
    assertTrue("the open connection was closed", disconnected.get() >= 1)
  }

  @Test
  fun `a scan canceled while queued behind another never probes anything`() {
    val connecting = CountDownLatch(1)
    val probedHosts = java.util.Collections.synchronizedList(mutableListOf<String>())
    plugin.httpConnectionFactory = { url ->
      probedHosts.add(url.host)
      HangingConnection(url, started = { connecting.countDown() })
    }
    val results = java.util.concurrent.ConcurrentHashMap<String, JSObject>()
    val done = CountDownLatch(2)
    plugin.discover(discoverCall("scan-a", "192.0.2.50", results, done))
    assertTrue(connecting.await(5, TimeUnit.SECONDS))
    plugin.discover(discoverCall("scan-b", "192.0.2.60", results, done))

    plugin.cancelDiscovery(cancelCall("scan-b"))
    plugin.cancelDiscovery(cancelCall("scan-a"))

    assertTrue("a search did not end", done.await(3, TimeUnit.SECONDS))
    assertTrue(results.getValue("scan-b").getBoolean("cancelled"))
    assertFalse("the queued scan probed ${probedHosts.toList()}", probedHosts.contains("192.0.2.60"))
  }

  @Test
  fun `canceling a scan that already ended or is unknown does nothing`() {
    val call = cancelCall("never-started")

    plugin.cancelDiscovery(call)

    org.mockito.Mockito.verify(call).resolve()
  }

  @Test
  fun `a cancel without a scan ID is rejected with its reason`() {
    val call = cancelCall(null)

    plugin.cancelDiscovery(call)

    org.mockito.Mockito.verify(call).reject("cancelDiscovery needs a scanId")
  }

  @Test
  fun `a search started after a canceled one never runs more probes than the aggregate cap`() {
    val inFlight = AtomicInteger()
    val peak = AtomicInteger()
    val firstScanRunning = CountDownLatch(DeviceDiscoveryPlugin.MAX_PROBE_CONCURRENCY)
    val enter = {
      peak.accumulateAndGet(inFlight.incrementAndGet()) { a, b -> maxOf(a, b) }
    }
    plugin.httpConnectionFactory = { url ->
      HangingConnection(
        url,
        started = {
          enter()
          firstScanRunning.countDown()
        },
        ignoresDisconnect = true,
        holdMs = 600,
        ended = { inFlight.decrementAndGet() },
      )
    }
    val scan = ScanHandle()
    val first =
      Thread { plugin.runProbesReport(hostTargets(DeviceDiscoveryPlugin.MAX_PROBE_CONCURRENCY), 5_000, 5_000, 64, scan) }
    first.start()
    assertTrue(firstScanRunning.await(5, TimeUnit.SECONDS))
    scan.cancel()
    first.join(3_000)
    val secondTargets = (1..20).map { DeviceDiscoveryPlugin.DiscoveryTarget("192.0.3.$it", 80, "test") }

    plugin.httpConnectionFactory = { url ->
      HangingConnection(url, started = { enter() }, ignoresDisconnect = true, holdMs = 100, ended = { inFlight.decrementAndGet() })
    }
    plugin.runProbesReport(secondTargets, 3_000, 5_000, 24)

    assertTrue("peak ${peak.get()} probes in flight", peak.get() <= DeviceDiscoveryPlugin.MAX_PROBE_CONCURRENCY)
  }

  private class EndlessStream : InputStream() {
    var bytesRead = 0L

    override fun read(): Int {
      bytesRead += 1
      return 'x'.code
    }
  }

  @Test
  fun `an answer that never ends is read only up to the size cap and is not a C64`() {
    val stream = EndlessStream()
    plugin.httpConnectionFactory = { url ->
      object : HttpURLConnection(url) {
        override fun connect() {}

        override fun disconnect() {}

        override fun usingProxy() = false

        override fun getResponseCode() = 200

        override fun getInputStream() = stream
      }
    }

    val candidates = plugin.runProbes(hostTargets(1), 3_000, 1_000, 1)

    assertTrue(candidates.isEmpty())
    assertTrue("read ${stream.bytesRead} bytes", stream.bytesRead <= DeviceDiscoveryPlugin.MAX_RESPONSE_CHARS + 16_384)
  }

  @Test
  fun `a host that blocks inside every socket timeout is abandoned when the probe budget ends`() {
    val closed = CountDownLatch(1)
    plugin.httpConnectionFactory = { url ->
      object : HttpURLConnection(url) {
        override fun connect() {}

        override fun disconnect() {
          closed.countDown()
        }

        override fun usingProxy() = false

        override fun getResponseCode() = 200

        override fun getInputStream() =
          object : InputStream() {
            override fun read(): Int {
              if (!closed.await(10, TimeUnit.SECONDS)) return -1
              throw IOException("closed by the probe watchdog")
            }
          }
      }
    }
    val startedAt = System.nanoTime()

    val candidates = plugin.runProbes(hostTargets(1), 8_000, 300, 1)

    val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt)
    assertTrue(candidates.isEmpty())
    assertTrue("the probe took $elapsedMs ms of a ${plugin.probeBudgetMs(300)} ms budget", elapsedMs < plugin.probeBudgetMs(300) + 1_500)
  }

  @Test
  fun `a probe reports nothing after its scan was canceled`() {
    val scan = ScanHandle()
    scan.cancel()
    plugin.httpConnectionFactory = { url -> HangingConnection(url, started = {}, holdMs = 0) }

    val outcome = plugin.probeOutcome(DeviceDiscoveryPlugin.DiscoveryTarget("192.0.2.5", 80, "test"), 500, scan)

    assertNull(outcome.candidate)
    assertEquals(false, outcome.timedOut)
  }

  @Test
  fun `scanned hosts counts the addresses that were answered not the ones that were planned`() {
    plugin.httpConnectionFactory = { url ->
      HangingConnection(url, started = {}, ignoresDisconnect = true, holdMs = 1_300)
    }

    val run = plugin.runProbesReport(hostTargets(60), 1_000, 5_000, 4, ScanHandle())

    assertEquals(60, run.plannedTargets)
    assertTrue("completed ${run.completedTargets} of 60", run.completedTargets < 60)
    assertEquals(0, run.completedTargets)
  }

  @Test
  fun `scanned hosts counts every address that answered within the deadline`() {
    plugin.httpConnectionFactory = { url -> HangingConnection(url, started = {}, holdMs = 0) }

    val run = plugin.runProbesReport(hostTargets(12), 5_000, 1_000, 4, ScanHandle())

    assertEquals(12, run.plannedTargets)
    assertEquals(12, run.completedTargets)
  }
}
