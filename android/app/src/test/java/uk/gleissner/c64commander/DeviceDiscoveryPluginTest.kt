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
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import org.json.JSONException
import java.nio.charset.StandardCharsets
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.shadows.ShadowLog
import org.mockito.Mockito.any
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.mock
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class DeviceDiscoveryPluginTest {
  private lateinit var plugin: DeviceDiscoveryPlugin
  private val servers = mutableListOf<ServerSocket>()
  private val events = java.util.Collections.synchronizedList(mutableListOf<Pair<String, String>>())

  @Before
  fun setUp() {
    plugin = DeviceDiscoveryPlugin()
    setPluginBridge(plugin, ApplicationProvider.getApplicationContext())
  }

  @After
  fun tearDown() {
    servers.forEach { runCatching { it.close() } }
    servers.clear()
  }

  // ---- Helpers -------------------------------------------------------------

  private fun setPluginBridge(target: DeviceDiscoveryPlugin, context: Context) {
    val bridge = mock(Bridge::class.java)
    `when`(bridge.context).thenReturn(context)
    val field = Plugin::class.java.getDeclaredField("bridge")
    field.isAccessible = true
    field.set(target, bridge)
  }

  /**
   * Start an ephemeral loopback HTTP responder that answers every request with
   * [code]/[body]. A raw `ServerSocket` is used because Robolectric runs against
   * `android.jar`, which omits `com.sun.net.httpserver`.
   */
  private fun startInfoServer(code: Int, body: String): Int {
    val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    servers.add(server)
    val bytes = body.toByteArray(StandardCharsets.UTF_8)
    val thread = Thread {
      while (!server.isClosed) {
        val socket =
          try {
            server.accept()
          } catch (_: Exception) {
            break
          }
        // Each connection is served on its own daemon thread so concurrent probes
        // (e.g. the merge-by-unique-id case) never block on one another.
        Thread {
          socket.use { client ->
            runCatching {
              val reader = BufferedReader(InputStreamReader(client.getInputStream(), StandardCharsets.UTF_8))
              var line = reader.readLine()
              while (line != null && line.isNotEmpty()) line = reader.readLine()
              val out = client.getOutputStream()
              val header =
                "HTTP/1.1 $code OK\r\n" +
                  "Content-Type: application/json\r\n" +
                  "Content-Length: ${bytes.size}\r\n" +
                  "Connection: close\r\n\r\n"
              out.write(header.toByteArray(StandardCharsets.UTF_8))
              if (bytes.isNotEmpty()) out.write(bytes)
              out.flush()
            }
          }
        }.apply { isDaemon = true }.start()
      }
    }
    thread.isDaemon = true
    thread.start()
    return server.localPort
  }

  /** A guaranteed-closed loopback port (bound then released). */
  private fun closedPort(): Int {
    val socket = ServerSocket(0)
    val port = socket.localPort
    socket.close()
    return port
  }

  private fun target(host: String, port: Int) =
    DeviceDiscoveryPlugin.DiscoveryTarget(host = host, port = port, source = "test")

  private fun ultimateInfoJson(
    product: String = "Ultimate 64",
    uniqueId: String = "abc123",
    hostname: String = "u64",
  ): String =
    """
    {"product":"$product","firmware_version":"3.12","fpga_version":"1.2",
     "core_version":"1.4B","hostname":"$hostname","unique_id":"$uniqueId"}
    """.trimIndent()

  // ---- probing one address ---------------------------------------------------

  private fun probeOne(target: DeviceDiscoveryPlugin.DiscoveryTarget, connectTimeoutMs: Int) =
    plugin.runProbes(listOf(target), 5_000, connectTimeoutMs, 1).firstOrNull()

  @Test
  fun probeParsesFullUltimateInfo() {
    val port = startInfoServer(200, ultimateInfoJson())
    val candidate = probeOne(target("127.0.0.1", port), 1_000)

    assertNotNull(candidate)
    assertEquals("127.0.0.1", candidate!!.address)
    assertEquals("Ultimate 64", candidate.product)
    assertEquals("3.12", candidate.firmwareVersion)
    assertEquals("1.2", candidate.fpgaVersion)
    assertEquals("1.4B", candidate.coreVersion)
    assertEquals("u64", candidate.hostname)
    assertEquals("abc123", candidate.uniqueId)
    assertFalse(candidate.requiresPassword)
    assertEquals(setOf("test"), candidate.sources)
    // An IPv4-literal host is never echoed back as a hostname.
    assertNull(candidate.host)
  }

  @Test
  fun probeDisconnectsWhenBodyReadFails() {
    // Regression (HARD9-076): only the explicit success/4xx paths called
    // disconnect() - an exception thrown while reading the response body
    // (e.g. the device dropping mid-transfer under load) skipped all of
    // them, leaking the connection's socket/FD. A `finally` must cover this
    // path too.
    val connection = mock(HttpURLConnection::class.java)
    plugin.httpConnectionFactory = { connection }
    `when`(connection.responseCode).thenReturn(200)
    `when`(connection.inputStream).thenThrow(IOException("mid-body read failure"))

    val candidate = probeOne(target("127.0.0.1", 8080), 1_000)

    assertNull(candidate)
    verify(connection).disconnect()
  }

  @Test
  fun probeKeepsHostnameForNamedHost() {
    val port = startInfoServer(200, """{"product":"C64 Ultimate"}""")
    val candidate = probeOne(target("localhost", port), 1_000)

    assertNotNull(candidate)
    assertEquals("localhost", candidate!!.host)
    assertEquals("C64 Ultimate", candidate.product)
    assertNull(candidate.coreVersion)
  }

  @Test
  fun probeAcceptsC64uProduct() {
    val port = startInfoServer(200, """{"product":"c64u"}""")
    assertNotNull(probeOne(target("127.0.0.1", port), 1_000))
  }

  @Test
  fun probeRejectsNonUltimateProduct() {
    val port = startInfoServer(200, """{"product":"Some NAS"}""")
    assertNull(probeOne(target("127.0.0.1", port), 1_000))
  }

  @Test
  fun probeRejectsMissingProduct() {
    val port = startInfoServer(200, """{"hostname":"x"}""")
    assertNull(probeOne(target("127.0.0.1", port), 1_000))
  }

  @Test
  fun probeTreats401AsReachableNeedingPassword() {
    val port = startInfoServer(401, "")
    val candidate = probeOne(target("127.0.0.1", port), 1_000)

    assertNotNull(candidate)
    assertTrue(candidate!!.requiresPassword)
    assertEquals("C64 Ultimate", candidate.product)
    assertEquals("127.0.0.1", candidate.address)
  }

  @Test
  fun probe401KeepsNamedHost() {
    // `localhost` resolves to the loopback server and is not an IPv4 literal, so the
    // probe echoes it back as the named host/hostname for a password-gated device.
    val port = startInfoServer(401, "")
    val candidate = probeOne(target("localhost", port), 1_000)
    assertEquals("localhost", candidate!!.host)
    assertEquals("localhost", candidate.hostname)
  }

  @Test
  fun probeTreats403WithUltimateErrorBodyAsNeedingPassword() {
    // Password-protected Ultimate firmware answers an unauthenticated /v1/info with
    // 403 Forbidden and a JSON error envelope (see 1541ultimate/software/api/routes.h).
    val port = startInfoServer(403, """{"errors":["Forbidden."]}""")
    val candidate = probeOne(target("127.0.0.1", port), 1_000)

    assertNotNull(candidate)
    assertTrue(candidate!!.requiresPassword)
    assertEquals("C64 Ultimate", candidate.product)
    assertEquals("127.0.0.1", candidate.address)
  }

  @Test
  fun probe403KeepsNamedHost() {
    val port = startInfoServer(403, """{"errors":["Forbidden."]}""")
    val candidate = probeOne(target("localhost", port), 1_000)
    assertNotNull(candidate)
    assertTrue(candidate!!.requiresPassword)
    assertEquals("localhost", candidate.host)
    assertEquals("localhost", candidate.hostname)
  }

  @Test
  fun probeRejects403WithoutUltimateErrorBody() {
    // A generic 403 (e.g. a router admin page or proxy) must not appear as a device.
    val port = startInfoServer(403, "<html><body>Forbidden</body></html>")
    assertNull(probeOne(target("127.0.0.1", port), 1_000))
  }

  @Test
  fun readErrorBodyLogsAFailedReadInsteadOfDroppingItSilently() {
    ShadowLog.clear()
    val failing = object : java.io.InputStream() {
      override fun read(): Int = throw IOException("connection reset")
    }
    val connection = mock(HttpURLConnection::class.java)
    org.mockito.Mockito.`when`(connection.errorStream).thenReturn(failing)

    assertEquals("", plugin.readErrorBody(connection))
    assertTrue(
      ShadowLog.getLogsForTag("DeviceDiscoveryPlugin").any {
        it.msg.contains("Could not read the error body") && it.throwable?.message == "connection reset"
      },
    )
  }

  @Test
  fun looksLikeUltimateErrorBodyRecognisesJsonEnvelope() {
    assertTrue(plugin.looksLikeUltimateErrorBody("""{"errors":["Forbidden."]}"""))
    assertFalse(plugin.looksLikeUltimateErrorBody("<html>Forbidden</html>"))
    assertFalse(plugin.looksLikeUltimateErrorBody(""))
    assertFalse(plugin.looksLikeUltimateErrorBody("   "))
  }

  @Test
  fun probeRejectsServerError() {
    val port = startInfoServer(500, "boom")
    assertNull(probeOne(target("127.0.0.1", port), 1_000))
  }

  @Test
  fun probeRejectsMalformedJson() {
    val port = startInfoServer(200, "definitely not json")
    assertNull(probeOne(target("127.0.0.1", port), 1_000))
  }

  @Test
  fun probeReturnsNullOnConnectionRefused() {
    assertNull(probeOne(target("127.0.0.1", closedPort()), 300))
  }

  @Test
  fun isExpectedProbeMissTreatsNetworkFailuresAsExpected() {
    // The common LAN-scan misses are demoted to debug so they do not flood logcat.
    assertTrue(plugin.isExpectedProbeMiss(ConnectException("refused")))
    assertTrue(plugin.isExpectedProbeMiss(SocketTimeoutException("timeout")))
    assertTrue(plugin.isExpectedProbeMiss(UnknownHostException("no dns")))
    assertTrue(plugin.isExpectedProbeMiss(IOException("reset")))
  }

  @Test
  fun isExpectedProbeMissTreatsUnexpectedFailuresAsActionable() {
    // Malformed JSON from a reachable host (or any non-IO error) must stay surfaced.
    assertFalse(plugin.isExpectedProbeMiss(JSONException("bad json")))
    assertFalse(plugin.isExpectedProbeMiss(IllegalStateException("boom")))
  }

  // ---- runProbes -----------------------------------------------------------

  @Test
  fun runProbesReturnsEmptyForNoTargets() {
    assertTrue(plugin.runProbes(emptyList(), 1_000, 500, 4).isEmpty())
  }

  @Test
  fun runProbesCollectsCandidate() {
    val port = startInfoServer(200, ultimateInfoJson(uniqueId = "solo"))
    val candidates = plugin.runProbes(listOf(target("127.0.0.1", port)), 2_000, 1_000, 4)
    assertEquals(1, candidates.size)
    assertEquals("solo", candidates[0].uniqueId)
  }

  @Test
  fun runProbesMergesCandidatesSharingUniqueId() {
    val port = startInfoServer(200, ultimateInfoJson(uniqueId = "dup"))
    val candidates =
      plugin.runProbes(
        listOf(
          DeviceDiscoveryPlugin.DiscoveryTarget(host = "127.0.0.1", port = port, source = "hostname"),
          DeviceDiscoveryPlugin.DiscoveryTarget(host = "127.0.0.1", port = port, source = "lan-scan"),
        ),
        2_000,
        1_000,
        4,
      )
    assertEquals(1, candidates.size)
    assertEquals(setOf("hostname", "lan-scan"), candidates[0].sources)
  }

  private fun delayedInfoConnection(body: String, delayMs: Long): HttpURLConnection {
    val connection = mock(HttpURLConnection::class.java)
    doAnswer {
      Thread.sleep(delayMs)
      null
    }.`when`(connection).connect()
    `when`(connection.responseCode).thenReturn(200)
    `when`(connection.inputStream).thenAnswer { body.byteInputStream(StandardCharsets.UTF_8) }
    return connection
  }

  // One Ultimate on Ethernet and Wi-Fi: the saved (known) address answers last, and must still win.
  @Test
  fun runProbesPrefersTheKnownHostOfADualHomedDeviceWhateverAnswersFirst() {
    val knownAddress = delayedInfoConnection(ultimateInfoJson(uniqueId = "dual"), delayMs = 400)
    val otherAddress = delayedInfoConnection(ultimateInfoJson(uniqueId = "dual"), delayMs = 0)
    plugin.httpConnectionFactory = { url -> if (url.host == "198.51.100.20") knownAddress else otherAddress }

    val candidates =
      plugin.runProbes(
        listOf(
          DeviceDiscoveryPlugin.DiscoveryTarget(host = "198.51.100.20", source = "hostname"),
          DeviceDiscoveryPlugin.DiscoveryTarget(host = "192.0.2.10", source = "lan-scan"),
        ),
        3_000,
        1_000,
        4,
      )

    assertEquals(1, candidates.size)
    assertEquals("198.51.100.20", candidates[0].address)
    assertEquals(setOf("192.0.2.10", "198.51.100.20"), candidates[0].addresses)
  }

  // The unique id is user-configurable, so two separate Ultimates can report the same one.
  @Test
  fun runProbesKeepsTwoDevicesThatShareACustomUniqueIdButNotAHostname() {
    val desk = delayedInfoConnection(ultimateInfoJson(uniqueId = "custom", hostname = "ultimate-desk"), delayMs = 0)
    val attic = delayedInfoConnection(ultimateInfoJson(uniqueId = "custom", hostname = "ultimate-attic"), delayMs = 0)
    plugin.httpConnectionFactory = { url -> if (url.host == "192.0.2.10") desk else attic }

    val candidates =
      plugin.runProbes(
        listOf(
          DeviceDiscoveryPlugin.DiscoveryTarget(host = "192.0.2.10", source = "lan-scan"),
          DeviceDiscoveryPlugin.DiscoveryTarget(host = "203.0.113.40", source = "lan-scan"),
        ),
        3_000,
        1_000,
        4,
      )

    assertEquals(2, candidates.size)
    assertEquals(
      mapOf("ultimate-desk" to setOf("192.0.2.10"), "ultimate-attic" to setOf("203.0.113.40")),
      candidates.associate { it.hostname to it.addresses },
    )
  }

  @Test
  fun candidateGroupKeyNeedsBothUniqueIdAndHostname() {
    val known = scannedCandidate("192.0.2.10")
    assertEquals("id:dual@u64", plugin.candidateGroupKey(known.copy(uniqueId = " DUAL ", hostname = "U64")))
    assertEquals("address:192.0.2.10", plugin.candidateGroupKey(known.copy(hostname = null)))
    assertEquals("address:192.0.2.10", plugin.candidateGroupKey(known.copy(uniqueId = " ")))
  }

  @Test
  fun mergeCandidateGroupIsIndependentOfCompletionOrder() {
    val first = scannedCandidate("198.51.100.20")
    val second = scannedCandidate("192.0.2.10")

    val forward = plugin.mergeCandidateGroup(listOf(first, second))
    val reverse = plugin.mergeCandidateGroup(listOf(second, first))

    assertEquals("192.0.2.10", forward.address)
    assertEquals(forward, reverse)
  }

  private fun scannedCandidate(address: String) =
    DeviceDiscoveryPlugin.DiscoveryCandidate(
      address = address,
      host = null,
      httpPort = 80,
      sources = setOf("lan-scan"),
      product = "Ultimate 64",
      firmwareVersion = null,
      fpgaVersion = null,
      coreVersion = null,
      hostname = "u64",
      uniqueId = "dual",
      requiresPassword = false,
    )

  @Test
  fun runProbesHonoursDeadline() {
    // 1 ms budget against a closed port: the poll loop must return promptly with nothing.
    val candidates = plugin.runProbes(listOf(target("127.0.0.1", closedPort())), 1, 200, 2)
    assertTrue(candidates.isEmpty())
  }

  // ---- retry of timed-out addresses ----------------------------------------

  private class ScriptedConnection(
    url: URL,
    private val onConnect: () -> Unit,
    private val answer: String?,
    private val onResponse: () -> Unit = {},
  ) : HttpURLConnection(url) {
    override fun connect() = onConnect()

    override fun disconnect() {}

    override fun usingProxy() = false

    override fun getResponseCode(): Int {
      onResponse()
      return 200
    }

    override fun getInputStream() = (answer ?: "").byteInputStream(StandardCharsets.UTF_8)
  }

  private val infoAnswer = """{"product":"Ultimate 64","hostname":"u64","unique_id":"abc123"}"""

  /** Records every attempt as `host#n` in order; [script] decides what each attempt on a host does. */
  private fun scriptProbes(attempts: MutableList<String>, script: (host: String, attempt: Int) -> Unit) {
    val perHost = java.util.concurrent.ConcurrentHashMap<String, java.util.concurrent.atomic.AtomicInteger>()
    plugin.httpConnectionFactory = { url ->
      ScriptedConnection(
        url,
        onConnect = {
          val attempt = perHost.computeIfAbsent(url.host) { java.util.concurrent.atomic.AtomicInteger() }.incrementAndGet()
          synchronized(attempts) { attempts.add("${url.host}#$attempt") }
          script(url.host, attempt)
        },
        answer = infoAnswer,
      )
    }
  }

  @Test
  fun anAddressThatTimedOutOnceIsTriedAgainAndFoundOnTheSecondAttempt() {
    val attempts = mutableListOf<String>()
    scriptProbes(attempts) { _, attempt -> if (attempt == 1) throw SocketTimeoutException("connect timed out") }

    val candidates = plugin.runProbes(listOf(target("192.0.2.7", 80)), 3_000, 300, 2)

    assertEquals(1, candidates.size)
    assertEquals(listOf("192.0.2.7#1", "192.0.2.7#2"), attempts)
  }

  @Test
  fun anAddressThatTimesOutTwiceIsNotTriedAThirdTime() {
    val attempts = mutableListOf<String>()
    scriptProbes(attempts) { _, _ -> throw SocketTimeoutException("connect timed out") }

    val candidates = plugin.runProbes(listOf(target("192.0.2.7", 80)), 3_000, 300, 2)

    assertTrue(candidates.isEmpty())
    assertEquals(listOf("192.0.2.7#1", "192.0.2.7#2"), attempts)
  }

  @Test
  fun aRefusedAddressIsNotRetried() {
    val attempts = mutableListOf<String>()
    scriptProbes(attempts) { _, _ -> throw ConnectException("Connection refused") }

    plugin.runProbes(listOf(target("192.0.2.7", 80)), 3_000, 300, 2)

    assertEquals(listOf("192.0.2.7#1"), attempts)
  }

  @Test
  fun anAddressThatAnsweredIsNotProbedAgain() {
    val attempts = mutableListOf<String>()
    scriptProbes(attempts) { _, _ -> }

    val candidates = plugin.runProbes(listOf(target("192.0.2.7", 80)), 3_000, 300, 2)

    assertEquals(1, candidates.size)
    assertEquals(listOf("192.0.2.7#1"), attempts)
  }

  @Test
  fun retriesRunOnlyAfterEveryFirstAttempt() {
    val attempts = mutableListOf<String>()
    scriptProbes(attempts) { host, attempt -> if (host == "192.0.2.1" && attempt == 1) throw SocketTimeoutException("t") }

    // One worker, so submission order is execution order.
    plugin.runProbes(
      listOf(target("192.0.2.1", 80), target("192.0.2.2", 80), target("192.0.2.3", 80)),
      timeoutMs = 3_000,
      connectTimeoutMs = 300,
      maxConcurrency = 1,
    )

    assertEquals(listOf("192.0.2.1#1", "192.0.2.2#1", "192.0.2.3#1", "192.0.2.1#2"), attempts)
  }

  @Test
  fun aSearchWhereNothingTimesOutSendsOneRequestPerAddress() {
    val attempts = mutableListOf<String>()
    scriptProbes(attempts) { host, _ -> if (host.endsWith(".9")) throw ConnectException("refused") }
    val targets = (1..40).map { target("192.0.2.$it", 80) }

    plugin.runProbes(targets, 3_000, 300, 8)

    assertEquals(targets.size, attempts.size)
  }

  @Test
  fun retriesStayInsideTheCallersDeadlineWhenEveryAddressIsSilent() {
    val attempts = mutableListOf<String>()
    scriptProbes(attempts) { _, _ ->
      Thread.sleep(150)
      throw SocketTimeoutException("silent")
    }
    val targets = (1..12).map { target("192.0.2.$it", 80) }
    val startedAt = System.nanoTime()

    plugin.runProbes(targets, timeoutMs = 1_000, connectTimeoutMs = 150, maxConcurrency = 4)

    val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt)
    assertTrue("finished after $elapsedMs ms", elapsedMs < 1_000 + 400)
  }

  // ---- early reporting ---------------------------------------------------------

  private class TimedConnection(url: URL, private val delayMs: Long, private val answer: String) : HttpURLConnection(url) {
    override fun connect() {
      if (delayMs > 0) Thread.sleep(delayMs)
    }

    override fun disconnect() {}

    override fun usingProxy() = false

    override fun getResponseCode() = 200

    override fun getInputStream() = answer.byteInputStream(StandardCharsets.UTF_8)
  }

  @Test
  fun aC64IsReportedWhenItAnswersNotWhenTheSearchEnds() {
    plugin.httpConnectionFactory = { url ->
      TimedConnection(url, delayMs = if (url.host == "192.0.2.50") 700 else 0, answer = infoAnswer)
    }
    val startedAt = System.nanoTime()
    val reportedAtMs = mutableMapOf<String, Long>()

    val candidates =
      plugin.runProbes(listOf(target("192.0.2.10", 80), target("192.0.2.50", 80)), 3_000, 1_000, 4) { found ->
        reportedAtMs[found.address] = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt)
      }

    val totalMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt)
    assertEquals(2, reportedAtMs.size)
    assertTrue("first reported after ${reportedAtMs["192.0.2.10"]} ms", reportedAtMs.getValue("192.0.2.10") < 400)
    assertTrue("search ended after $totalMs ms", totalMs >= 700)
    assertEquals(1, candidates.size)
  }

  @Test
  fun everyAddressAC64AnswersOnIsReportedAndTheFinalResultStaysMergedIntoOneDevice() {
    plugin.httpConnectionFactory = { url -> TimedConnection(url, 0, infoAnswer) }
    val reported = java.util.Collections.synchronizedList(mutableListOf<String>())

    val candidates =
      plugin.runProbes(listOf(target("192.0.2.10", 80), target("192.0.2.11", 80)), 3_000, 500, 2) { found ->
        reported.add(found.address)
      }

    assertEquals(setOf("192.0.2.10", "192.0.2.11"), reported.toSet())
    assertEquals(1, candidates.size)
    assertEquals(setOf("192.0.2.10", "192.0.2.11"), candidates.single().addresses)
  }

  @Test
  fun anAddressThatDidNotAnswerIsNotReported() {
    plugin.httpConnectionFactory = { throw ConnectException("refused") }
    val reported = mutableListOf<String>()

    plugin.runProbes(listOf(target("192.0.2.10", 80)), 2_000, 300, 2) { found -> reported.add(found.address) }

    assertTrue(reported.isEmpty())
  }

  @Test
  fun aFailureWhileReportingDoesNotCostTheSearchItsResult() {
    plugin.httpConnectionFactory = { url -> TimedConnection(url, 0, infoAnswer) }

    val candidates =
      plugin.runProbes(listOf(target("192.0.2.10", 80)), 2_000, 300, 2) { throw IllegalStateException("listener failed") }

    assertEquals(1, candidates.size)
  }

  @Test
  fun discoverReportsEachC64ToTheScanThatAskedForItAndStillReturnsTheFinalResult() {
    val port = startInfoServer(200, ultimateInfoJson())
    plugin.candidateEventPublisher = { scanId, candidate -> events.add(scanId to candidate.address) }
    val call = mock(PluginCall::class.java)
    `when`(call.getArray("knownHosts")).thenReturn(JSArray().apply { put("127.0.0.1:$port") })
    `when`(call.getBoolean("includeLanScan")).thenReturn(false)
    `when`(call.getInt("timeoutMs")).thenReturn(2_000)
    `when`(call.getString("scanId")).thenReturn("scan-7")
    val latch = CountDownLatch(1)
    var payload: JSObject? = null
    doAnswer { invocation ->
      payload = invocation.getArgument(0) as JSObject
      latch.countDown()
      null
    }.`when`(call).resolve(any())

    plugin.discover(call)

    assertTrue(latch.await(5, TimeUnit.SECONDS))
    assertEquals(listOf("scan-7" to "127.0.0.1"), events.toList())
    assertEquals(1, payload!!.getJSONArray("candidates").length())
  }

  @Test
  fun discoverReportsNothingEarlyWhenTheCallerGaveNoScanId() {
    val port = startInfoServer(200, ultimateInfoJson())
    plugin.candidateEventPublisher = { scanId, candidate -> events.add(scanId to candidate.address) }
    val call = mock(PluginCall::class.java)
    `when`(call.getArray("knownHosts")).thenReturn(JSArray().apply { put("127.0.0.1:$port") })
    `when`(call.getBoolean("includeLanScan")).thenReturn(false)
    `when`(call.getInt("timeoutMs")).thenReturn(2_000)
    val latch = CountDownLatch(1)
    doAnswer {
      latch.countDown()
      null
    }.`when`(call).resolve(any())

    plugin.discover(call)

    assertTrue(latch.await(5, TimeUnit.SECONDS))
    assertTrue(events.isEmpty())
  }

  // ---- buildTargets / parseKnownHosts -------------------------------------

  @Test
  fun buildTargetsDedupesKnownHostsCaseInsensitively() {
    val targets = plugin.buildTargets(listOf("U64", "u64", "192.0.2.5"), includeLanScan = false)
    assertEquals(2, targets.size)
    // Same host:port key keeps the last entry, so the lowercase "u64" survives.
    assertTrue(targets.any { it.host == "u64" })
    assertTrue(targets.any { it.host == "192.0.2.5" })
  }

  @Test
  fun buildTargetsIncludesLanScanWithoutThrowing() {
    // LAN enumeration walks real interfaces under Robolectric; it must not throw and
    // every known host stays present.
    val targets = plugin.buildTargets(listOf("u64"), includeLanScan = true)
    assertTrue(targets.any { it.host == "u64" })
  }

  @Test
  fun buildTargetsCarriesTheSavedHttpPortOfAKnownHost() {
    // HARD27-020: a saved device on a custom port arrives as "host:port" and must be
    // probed on that port, not on 80.
    val targets = plugin.buildTargets(listOf("c64u:8080", "u64"), includeLanScan = false)
    assertEquals(8080, targets.single { it.host == "c64u" }.port)
    assertEquals(80, targets.single { it.host == "u64" }.port)
  }

  @Test
  fun buildTargetsTreatsAnInvalidOrAbsentPortSuffixAsPartOfTheHost() {
    val targets = plugin.buildTargets(
      listOf("c64u:not-a-port", "c64u:0", "c64u:70000", "fe80::1", "[fe80::2]:8080"),
      includeLanScan = false,
    )
    // An unparseable suffix and a bare IPv6 literal stay verbatim on the default port.
    assertTrue(targets.any { it.host == "c64u:not-a-port" && it.port == 80 })
    assertTrue(targets.any { it.host == "c64u:0" && it.port == 80 })
    assertTrue(targets.any { it.host == "c64u:70000" && it.port == 80 })
    assertTrue(targets.any { it.host == "fe80::1" && it.port == 80 })
    // A bracketed IPv6 literal keeps its brackets and yields its port.
    assertTrue(targets.any { it.host == "[fe80::2]" && it.port == 8080 })
  }

  @Test
  fun buildTargetsSweepsTheLanOnPort80BeforeAnySavedCustomPort() {
    plugin.lanHostEnumerator = { LanHosts(listOf("192.0.2.2", "192.0.2.3")) }
    val targets = plugin.buildTargets(listOf("c64u:8080"), includeLanScan = true)
    val lanTargets = targets.filter { it.source == "lan-scan" }
    // runProbes drains the pool in submission order under one deadline, so the default
    // sweep must be submitted in full before the saved custom port widens it.
    assertEquals(
      listOf("192.0.2.2:80", "192.0.2.3:80", "192.0.2.2:8080", "192.0.2.3:8080"),
      lanTargets.map { "${it.host}:${it.port}" },
    )
  }

  @Test
  fun buildTargetsSweepsTheLanOnlyOnPort80WithoutASavedCustomPort() {
    plugin.lanHostEnumerator = { LanHosts(listOf("192.0.2.2", "192.0.2.3")) }
    val targets = plugin.buildTargets(listOf("c64u"), includeLanScan = true)
    val lanTargets = targets.filter { it.source == "lan-scan" }
    assertEquals(listOf("192.0.2.2:80", "192.0.2.3:80"), lanTargets.map { "${it.host}:${it.port}" })
  }

  @Test
  fun buildTargetsQueuesTheRestOfALargerNetworkAfterTheOwnBlockAndItsSavedPortSweeps() {
    plugin.lanHostEnumerator = { LanHosts(own = listOf("10.0.5.2"), extended = listOf("10.0.6.1", "10.0.4.9")) }

    val targets = plugin.buildTargets(listOf("c64u:8080"), includeLanScan = true)

    val lan = targets.filter { it.source == "lan-scan" }
    assertEquals(
      listOf("10.0.5.2:80#0", "10.0.5.2:8080#0", "10.0.6.1:80#1", "10.0.4.9:80#1"),
      lan.map { "${it.host}:${it.port}#${it.tier}" },
    )
    assertTrue(targets.filter { it.source == "hostname" }.all { it.tier == 0 })
  }

  @Test
  fun everyFirstAttemptRunsBeforeAnyRetry() {
    val attempts = mutableListOf<String>()
    // The second address answers slowly so the retry of the first is queued before the worker is free again.
    scriptProbes(attempts) { host, attempt ->
      if (host == "192.0.2.1" && attempt == 1) throw SocketTimeoutException("t")
      if (host == "192.0.2.2") Thread.sleep(250)
    }

    plugin.runProbes(
      listOf(
        DeviceDiscoveryPlugin.DiscoveryTarget("192.0.2.1", 80, "lan-scan"),
        DeviceDiscoveryPlugin.DiscoveryTarget("192.0.2.2", 80, "lan-scan"),
        DeviceDiscoveryPlugin.DiscoveryTarget("192.0.3.1", 80, "lan-scan", tier = 1),
        DeviceDiscoveryPlugin.DiscoveryTarget("192.0.3.2", 80, "lan-scan", tier = 1),
      ),
      timeoutMs = 3_000,
      connectTimeoutMs = 300,
      maxConcurrency = 1,
    )

    assertEquals(listOf("192.0.2.1#1", "192.0.2.2#1", "192.0.3.1#1", "192.0.3.2#1", "192.0.2.1#2"), attempts)
  }

  @Test
  fun aSilentOwnBlockGetsThreeTimesTheCallersBudgetUpToThirtySeconds() {
    assertEquals(3_000, plugin.extendedDeadlineMs(1_000))
    assertEquals(24_000, plugin.extendedDeadlineMs(8_000))
    assertEquals(30_000, plugin.extendedDeadlineMs(30_000))
  }

  private fun silentBlocks(c64: Set<String>, connectMs: Long) {
    plugin.httpConnectionFactory = { url ->
      ScriptedConnection(
        url,
        onConnect = {
          if (url.host !in c64) {
            Thread.sleep(connectMs)
            throw SocketTimeoutException("connect timed out")
          }
        },
        answer = infoAnswer,
      )
    }
  }

  private fun ownBlock() = (1..253).map { DeviceDiscoveryPlugin.DiscoveryTarget("192.0.2.$it", 80, "lan-scan", ownBlock = true) }

  private fun furtherBlocks() =
    (0 until 768).map { DeviceDiscoveryPlugin.DiscoveryTarget("192.0.${3 + it / 256}.${it % 256}", 80, "lan-scan", tier = 1) }

  // The own blocks of two networks (506 addresses) and the three further blocks of a /22.
  private fun largestPlan() =
    ownBlock() +
      (1..253).map { DeviceDiscoveryPlugin.DiscoveryTarget("192.0.9.$it", 80, "lan-scan", ownBlock = true) } +
      furtherBlocks()

  private fun elapsedMsOf(block: () -> Unit): Long {
    val startedAt = System.nanoTime()
    block()
    return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt)
  }

  // The tests below use a tenth or a fifth of the real durations (8 s budget, 650 ms connect timeout).

  @Test
  fun aSearchThatFoundAC64InTheOwnBlockEndsAtTheCallersDeadlineAlthoughFurtherBlocksArePlanned() {
    silentBlocks(setOf("192.0.2.10"), 65)
    val targets = ownBlock() + furtherBlocks()

    var candidates = emptyList<DeviceDiscoveryPlugin.DiscoveryCandidate>()
    val elapsedMs = elapsedMsOf { candidates = plugin.runProbes(targets, 800, 65, 24) }

    assertEquals(1, candidates.size)
    assertTrue("took $elapsedMs ms", elapsedMs < 1_400)
  }

  @Test
  fun aSearchWhereEveryAddressIsSilentUsesTheExtendedDeadlineForTheFurtherBlocks() {
    silentBlocks(emptySet(), 65)

    val elapsedMs = elapsedMsOf { plugin.runProbes(ownBlock() + furtherBlocks(), 800, 65, 24) }

    assertTrue("took $elapsedMs ms", elapsedMs in 2_000..3_500)
  }

  @Test
  fun aC64AtTheEndOfTheFurtherBlocksIsFoundOnlyWithBothTheOrderAndTheExtendedDeadline() {
    // 1,021 first attempts at 32 workers take 4.15 s here, the extended deadline is 4.8 s, and the 253
    // retries of the own block would add 1 s if they ran ahead of the further blocks. The C64 is the 761st
    // address of the further blocks.
    val c64 = "192.0.5.248"
    silentBlocks(setOf(c64), 130)

    val candidates = plugin.runProbes(ownBlock() + furtherBlocks(), 1_600, 130, 24)

    assertEquals(listOf(c64), candidates.map { it.address })
  }

  @Test
  fun everyFirstAttemptOfTheLargestPlanRunsInsideTheExtendedDeadline() {
    // 1,274 silent addresses; the pool of 40 needs 3.2 s for the first attempts and the extended deadline is 3.6 s.
    val targets = largestPlan()
    val probed = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    plugin.httpConnectionFactory = { url ->
      ScriptedConnection(
        url,
        onConnect = {
          probed.add(url.host)
          Thread.sleep(100)
          throw SocketTimeoutException("connect timed out")
        },
        answer = infoAnswer,
      )
    }

    plugin.runProbes(targets, 1_200, 100, 24)

    assertEquals(targets.size, probed.size)
  }

  @Test
  fun aSavedHostThatAnswersDoesNotCountAsAC64OfTheOwnBlock() {
    silentBlocks(setOf("c64u"), 65)
    val savedHost = DeviceDiscoveryPlugin.DiscoveryTarget("c64u", 80, "hostname")
    val targets = listOf(savedHost) + ownBlock() + furtherBlocks()

    val elapsedMs = elapsedMsOf { plugin.runProbes(targets, 800, 65, 24) }

    assertTrue("took $elapsedMs ms", elapsedMs in 2_000..3_500)
  }

  @Test
  fun aSavedHostWithAnAddressInTheOwnBlockIsTargetedByNameAndCountsAsTheOwnBlock() {
    plugin.lanHostEnumerator = { LanHosts(own = ownBlock().map { it.host }, extended = furtherBlocks().map { it.host }) }

    val targets = plugin.buildTargets(listOf("192.0.2.50", "c64u"), true)

    val savedByAddress = targets.single { it.host == "192.0.2.50" }
    assertEquals("hostname", savedByAddress.source)
    assertTrue(savedByAddress.ownBlock)
    assertFalse(targets.single { it.host == "c64u" }.ownBlock)
    assertTrue(targets.filter { it.tier == 1 }.none { it.ownBlock })
  }

  @Test
  fun aSearchWhoseSavedHostInTheOwnBlockAnswersEndsAtTheCallersDeadline() {
    plugin.lanHostEnumerator = { LanHosts(own = ownBlock().map { it.host }, extended = furtherBlocks().map { it.host }) }
    silentBlocks(setOf("192.0.2.50"), 65)
    val targets = plugin.buildTargets(listOf("192.0.2.50"), true)

    var candidates = emptyList<DeviceDiscoveryPlugin.DiscoveryCandidate>()
    val elapsedMs = elapsedMsOf { candidates = plugin.runProbes(targets, 800, 65, 24) }

    assertEquals(1, candidates.size)
    assertTrue("took $elapsedMs ms", elapsedMs < 1_400)
  }

  @Test
  fun everyAddressOfTheCustomPortPassInTheOwnBlockIsFlaggedAsTheOwnBlock() {
    plugin.lanHostEnumerator = { LanHosts(own = ownBlock().map { it.host }, extended = furtherBlocks().map { it.host }) }

    val targets = plugin.buildTargets(listOf("192.0.2.50:8080"), true)

    val customPort = targets.filter { it.port == 8080 }
    assertEquals(253, customPort.size)
    assertTrue(customPort.all { it.ownBlock })
    assertEquals("hostname", customPort.single { it.host == "192.0.2.50" }.source)
    assertTrue(targets.filter { it.tier == 1 }.none { it.ownBlock })
  }

  @Test
  fun aC64AnsweringOnTheSavedCustomPortInTheOwnBlockEndsTheSearchAtTheCallersDeadline() {
    plugin.lanHostEnumerator = { LanHosts(own = ownBlock().map { it.host }, extended = furtherBlocks().map { it.host }) }
    plugin.httpConnectionFactory = { url ->
      ScriptedConnection(
        url,
        onConnect = {
          if (!(url.host == "192.0.2.60" && url.port == 8080)) {
            Thread.sleep(65)
            throw SocketTimeoutException("connect timed out")
          }
        },
        answer = infoAnswer,
      )
    }
    val targets = plugin.buildTargets(listOf("192.0.2.50:8080"), true)

    var candidates = emptyList<DeviceDiscoveryPlugin.DiscoveryCandidate>()
    val elapsedMs = elapsedMsOf { candidates = plugin.runProbes(targets, 800, 65, 24) }

    assertEquals(1, candidates.size)
    assertTrue("took $elapsedMs ms", elapsedMs < 1_400)
  }

  @Test
  fun aC64OfAFurtherBlockDoesNotEndTheExtensionEarly() {
    // The C64 is the first address of the further blocks, so it answers while the own block is still being probed.
    silentBlocks(setOf("192.0.3.0"), 65)

    val elapsedMs = elapsedMsOf { plugin.runProbes(ownBlock() + furtherBlocks(), 800, 65, 24) }

    assertTrue("took $elapsedMs ms", elapsedMs in 2_000..3_500)
  }

  @Test
  fun aC64ThatConnectedAndThenStoppedAnsweringIsAskedOnlyOnce() {
    val attempts = mutableListOf<String>()
    plugin.httpConnectionFactory = { url ->
      ScriptedConnection(
        url,
        onConnect = { synchronized(attempts) { attempts.add(url.host) } },
        answer = infoAnswer,
        onResponse = { throw SocketTimeoutException("Read timed out") },
      )
    }

    val candidates = plugin.runProbes(listOf(target("192.0.2.7", 80)), 3_000, 300, 2)

    assertTrue(candidates.isEmpty())
    assertEquals(listOf("192.0.2.7"), attempts)
  }

  @Test
  fun aPlainBlockIsSizedForTheCallersDeadlineAlone() {
    assertEquals(26, plugin.probeWorkers(ownBlock(), 8_000, 650, 24))
  }

  @Test
  fun aWidenedSweepOfOneBlockStillGrowsBeyondTheFurtherBlocksCap() {
    val twoPorts = ownBlock() + ownBlock().map { it.copy(port = 8080) }

    assertEquals(plugin.effectiveConcurrency(506, 8_000, 650, 24), plugin.probeWorkers(twoPorts, 8_000, 650, 24))
    assertTrue(plugin.probeWorkers(twoPorts, 8_000, 650, 24) > DeviceDiscoveryPlugin.MAX_FURTHER_BLOCKS_CONCURRENCY)
  }

  @Test
  fun aLargerNetworkIsSizedForItsWholePlanAndNeverAboveFortyWorkers() {
    // 1,021 addresses at 650 ms inside 80% of 24 s need 35 workers; 1,275 would need 44.
    assertEquals(35, plugin.probeWorkers(ownBlock() + furtherBlocks(), 8_000, 650, 24))
    assertEquals(40, plugin.probeWorkers(largestPlan(), 8_000, 650, 24))
  }

  @Test
  fun aLargerNetworkNeverHasMoreProbesInFlightThanItsPool() {
    val inFlight = java.util.concurrent.atomic.AtomicInteger()
    val peak = java.util.concurrent.atomic.AtomicInteger()
    scriptProbes(mutableListOf()) { _, _ ->
      peak.accumulateAndGet(inFlight.incrementAndGet()) { a, b -> maxOf(a, b) }
      Thread.sleep(5)
      inFlight.decrementAndGet()
    }
    val targets = ownBlock() + furtherBlocks()

    plugin.runProbes(targets, timeoutMs = 3_000, connectTimeoutMs = 100, maxConcurrency = 4)

    val pool = plugin.probeWorkers(targets, 3_000, 100, 4)
    assertTrue("peak ${peak.get()} of $pool", peak.get() <= pool && pool <= DeviceDiscoveryPlugin.MAX_FURTHER_BLOCKS_CONCURRENCY)
  }

  @Test
  fun effectiveConcurrencyLeavesASinglePortSweepAtTheRequestedSize() {
    // 254 LAN hosts plus the known hosts, 650ms per probe, a 10s deadline: 24 workers
    // already drain that inside 80% of the budget, so nothing is raised.
    assertEquals(24, plugin.effectiveConcurrency(targetCount = 264, timeoutMs = 10_000, connectTimeoutMs = 650, requested = 24))
  }

  @Test
  fun effectiveConcurrencyGrowsSoAWidenedSweepStillFitsTheDeadline() {
    // The same scan with one saved device on a custom port doubles the target count.
    val concurrency = plugin.effectiveConcurrency(targetCount = 518, timeoutMs = 10_000, connectTimeoutMs = 650, requested = 24)
    assertTrue("Expected more than the requested 24 workers, got $concurrency", concurrency > 24)
    // Every target must be reachable inside 80% of the deadline.
    assertTrue(518L * 650 / concurrency <= 8_000)
  }

  @Test
  fun effectiveConcurrencyIsCappedAndNeverDropsBelowTheRequestedSize() {
    assertEquals(64, plugin.effectiveConcurrency(targetCount = 100_000, timeoutMs = 10_000, connectTimeoutMs = 650, requested = 24))
    // A caller that asks for more than the cap keeps what it asked for.
    assertEquals(64, plugin.effectiveConcurrency(targetCount = 10, timeoutMs = 10_000, connectTimeoutMs = 650, requested = 64))
    assertEquals(8, plugin.effectiveConcurrency(targetCount = 0, timeoutMs = 10_000, connectTimeoutMs = 650, requested = 8))
  }

  @Test
  fun parseKnownHostsTrimsAndDropsBlanks() {
    val call = mock(PluginCall::class.java)
    val array = JSArray().apply {
      put(" u64 ")
      put("")
      put("   ")
      put("192.0.2.9")
    }
    `when`(call.getArray("knownHosts")).thenReturn(array)
    assertEquals(listOf("u64", "192.0.2.9"), plugin.parseKnownHosts(call))
  }

  @Test
  fun parseKnownHostsReturnsEmptyWhenArrayMissing() {
    val call = mock(PluginCall::class.java)
    `when`(call.getArray("knownHosts")).thenReturn(null)
    assertTrue(plugin.parseKnownHosts(call).isEmpty())
  }

  // ---- candidatesToJson ----------------------------------------------------

  @Test
  fun candidatesToJsonSerialisesFields() {
    val candidate =
      DeviceDiscoveryPlugin.DiscoveryCandidate(
        address = "192.0.2.20",
        host = "u64",
        httpPort = 80,
        sources = setOf("hostname", "lan-scan"),
        product = "Ultimate 64",
        firmwareVersion = "3.12",
        fpgaVersion = "1.2",
        coreVersion = "1.4B",
        hostname = "u64",
        uniqueId = "abc",
        requiresPassword = false,
      )
    val json = plugin.candidatesToJson(listOf(candidate))
    assertEquals(1, json.length())
    val item = json.getJSONObject(0)
    assertEquals("192.0.2.20", item.getString("address"))
    assertEquals("Ultimate 64", item.getString("product"))
    assertEquals(80, item.getInt("httpPort"))
    assertEquals(2, item.getJSONArray("source").length())
    assertFalse(item.getBoolean("requiresPassword"))
    assertEquals("192.0.2.20", item.getJSONArray("addresses").getString(0))
  }

  // ---- mergeCandidate ------------------------------------------------------

  @Test
  fun mergeCandidatePrefersLeftAndUnionsSources() {
    val left =
      DeviceDiscoveryPlugin.DiscoveryCandidate(
        address = "192.0.2.20",
        host = null,
        httpPort = 80,
        sources = setOf("lan-scan"),
        product = "Ultimate 64",
        firmwareVersion = null,
        fpgaVersion = null,
        coreVersion = null,
        hostname = null,
        uniqueId = "abc",
        requiresPassword = false,
      )
    val right =
      left.copy(
        host = "u64",
        sources = setOf("hostname"),
        firmwareVersion = "3.12",
        coreVersion = "1.4B",
        hostname = "u64",
        requiresPassword = true,
      )
    val merged = plugin.mergeCandidate(left, right)
    assertEquals("u64", merged.host)
    assertEquals("3.12", merged.firmwareVersion)
    assertEquals("1.4B", merged.coreVersion)
    assertEquals(setOf("lan-scan", "hostname"), merged.sources)
    assertTrue(merged.requiresPassword)
  }

  // ---- pure helpers --------------------------------------------------------

  @Test
  fun isUltimateProductRecognisesKnownProducts() {
    assertTrue(plugin.isUltimateProduct("Ultimate 64"))
    assertTrue(plugin.isUltimateProduct("C64 Ultimate"))
    assertTrue(plugin.isUltimateProduct("c64u"))
    assertTrue(plugin.isUltimateProduct("Ultimate-II+"))
    assertFalse(plugin.isUltimateProduct("Generic NAS"))
    assertFalse(plugin.isUltimateProduct(""))
    assertFalse(plugin.isUltimateProduct(null))
  }

  @Test
  fun isIpv4LiteralDistinguishesAddressesFromNames() {
    assertTrue(plugin.isIpv4Literal("192.0.2.1"))
    assertTrue(plugin.isIpv4Literal("198.51.100.255"))
    assertFalse(plugin.isIpv4Literal("u64"))
    assertFalse(plugin.isIpv4Literal("1.2.3"))
    assertFalse(plugin.isIpv4Literal("1.2.3.4.5"))
  }

  @Test
  fun ipv4ConversionRoundTrips() {
    val bytes = (InetAddress.getByName("10.20.30.40") as Inet4Address).address
    val asInt = plugin.ipv4ToInt(bytes)
    assertEquals("10.20.30.40", plugin.intToIpv4(asInt))
  }

  private fun lanInterface(name: String, address: String, prefix: Int, kind: LanLinkKind) =
    LanInterface(name, InetAddress.getByName(address) as Inet4Address, prefix, kind)

  @Test
  fun lanSearchSkipsMobileDataAndTheVpnTunnelAndSearchesTheWifiBehindTheVpn() {
    plugin.lanInterfaceReader = {
      listOf(
        lanInterface("rmnet_data0", "10.64.12.7", 24, LanLinkKind.EXCLUDED),
        lanInterface("tun0", "10.8.0.2", 24, LanLinkKind.EXCLUDED),
        lanInterface("wlan0", "192.168.1.20", 24, LanLinkKind.WIFI),
      )
    }

    val hosts = plugin.lanHostEnumerator().own

    assertEquals(253, hosts.size)
    assertTrue(hosts.all { it.startsWith("192.168.1.") })
  }

  @Test
  fun lanSearchOfAPhoneOnMobileDataOnlySearchesNothing() {
    plugin.lanInterfaceReader = { listOf(lanInterface("rmnet_data0", "10.64.12.7", 24, LanLinkKind.EXCLUDED)) }

    assertTrue(plugin.lanHostEnumerator().own.isEmpty())
  }

  @Test
  fun lanSearchStillSearchesAPhoneWhoseOnlyNetworkAndroidListsNoTransportFor() {
    plugin.lanInterfaceReader = { listOf(lanInterface("rndis0", "192.168.42.129", 24, LanLinkKind.UNKNOWN)) }

    val hosts = plugin.lanHostEnumerator().own

    assertEquals(253, hosts.size)
    assertTrue(hosts.all { it.startsWith("192.168.42.") })
  }

  @Test
  fun lanSearchOfWifiPlusAnExtraInterfaceListsTheWifiBlockFirstAndNoMoreThanTwoBlocks() {
    plugin.lanInterfaceReader = {
      listOf(
        lanInterface("br0", "172.16.0.2", 24, LanLinkKind.UNKNOWN),
        lanInterface("wlan0", "192.168.1.20", 24, LanLinkKind.WIFI),
        lanInterface("eth0", "192.168.2.20", 24, LanLinkKind.ETHERNET),
      )
    }

    val hosts = plugin.lanHostEnumerator().own

    assertEquals(506, hosts.size)
    assertEquals("192.168.2.1", hosts.first())
    assertEquals(0, hosts.count { it.startsWith("172.16.0.") })
  }

  @Test
  fun lanSearchListsTheEthernetNetworkBeforeTheWifiNetwork() {
    plugin.lanInterfaceReader = {
      listOf(
        lanInterface("wlan0", "192.168.1.20", 24, LanLinkKind.WIFI),
        lanInterface("eth0", "192.168.2.20", 24, LanLinkKind.ETHERNET),
      )
    }

    val hosts = plugin.lanHostEnumerator().own

    assertEquals("192.168.2.1", hosts.first())
    assertEquals("192.168.1.254", hosts.last())
  }

  @Test
  fun targetKeyNormalisesHost() {
    assertEquals("u64:80", plugin.targetKey(target("U64", 80)))
  }

  @Test
  fun resolveHostAddressResolvesLoopback() {
    assertEquals("127.0.0.1", plugin.resolveHostAddress("127.0.0.1"))
  }

  @Test
  fun resolveHostAddressFallsBackToHostOnFailure() {
    val unresolvable = "nonexistent.invalid.host.example"
    assertEquals(unresolvable, plugin.resolveHostAddress(unresolvable))
  }

  // ---- discover (end-to-end via PluginCall) --------------------------------

  @Test
  fun discoverResolvesPayloadForKnownHosts() {
    val call = mock(PluginCall::class.java)
    val knownHosts = JSArray().apply { put("127.0.0.1") }
    `when`(call.getArray("knownHosts")).thenReturn(knownHosts)
    `when`(call.getBoolean("includeLanScan")).thenReturn(false)
    `when`(call.getInt("timeoutMs")).thenReturn(1_000)
    `when`(call.getInt("connectTimeoutMs")).thenReturn(200)
    `when`(call.getInt("maxConcurrency")).thenReturn(4)

    val latch = CountDownLatch(1)
    var payload: JSObject? = null
    doAnswer { invocation ->
      payload = invocation.getArgument(0) as JSObject
      latch.countDown()
      null
    }.`when`(call).resolve(any())

    plugin.discover(call)

    assertTrue(latch.await(5, TimeUnit.SECONDS))
    assertNotNull(payload)
    assertEquals(1, payload!!.getInt("scannedHosts"))
    assertEquals(0, payload!!.getJSONArray("candidates").length())
    assertTrue(payload!!.has("elapsedMs"))
  }

  @Test
  fun discoverUsesDefaultsWhenParamsOmitted() {
    val call = mock(PluginCall::class.java)
    `when`(call.getArray("knownHosts")).thenReturn(null)
    `when`(call.getBoolean("includeLanScan")).thenReturn(false)
    `when`(call.getInt("timeoutMs")).thenReturn(null)
    `when`(call.getInt("connectTimeoutMs")).thenReturn(null)
    `when`(call.getInt("maxConcurrency")).thenReturn(null)

    val latch = CountDownLatch(1)
    var payload: JSObject? = null
    doAnswer { invocation ->
      payload = invocation.getArgument(0) as JSObject
      latch.countDown()
      null
    }.`when`(call).resolve(any())

    plugin.discover(call)

    assertTrue(latch.await(5, TimeUnit.SECONDS))
    assertEquals(0, payload!!.getInt("scannedHosts"))
  }

  @Test
  fun `reports offline when every interface holds only loopback or link-local addresses`() {
    val interfaces = listOf(
      DeviceDiscoveryPlugin.NetworkInterfaceSnapshot(
        isUp = true,
        isLoopback = true,
        addresses = listOf(InetAddress.getByName("127.0.0.1")),
      ),
      DeviceDiscoveryPlugin.NetworkInterfaceSnapshot(
        isUp = true,
        isLoopback = false,
        addresses = listOf(InetAddress.getByName("fe80::744f:f0ff:fef4:ec7b")),
      ),
    )

    assertFalse(plugin.hasRoutableAddress(interfaces))
  }

  @Test
  fun `reports online when an interface holds a routable address`() {
    val interfaces = listOf(
      DeviceDiscoveryPlugin.NetworkInterfaceSnapshot(
        isUp = true,
        isLoopback = true,
        addresses = listOf(InetAddress.getByName("127.0.0.1")),
      ),
      DeviceDiscoveryPlugin.NetworkInterfaceSnapshot(
        isUp = true,
        isLoopback = false,
        addresses = listOf(InetAddress.getByName("192.168.0.208")),
      ),
    )

    assertTrue(plugin.hasRoutableAddress(interfaces))
  }

  @Test
  fun `reports offline when the only routable address sits on a downed interface`() {
    val interfaces = listOf(
      DeviceDiscoveryPlugin.NetworkInterfaceSnapshot(
        isUp = false,
        isLoopback = false,
        addresses = listOf(InetAddress.getByName("192.168.0.208")),
      ),
    )

    assertFalse(plugin.hasRoutableAddress(interfaces))
  }

  @Test
  fun `getNetworkStatus answers on the calling thread so a running LAN scan cannot delay it`() {
    val call = mock(PluginCall::class.java)
    var payload: JSObject? = null
    doAnswer { invocation ->
      payload = invocation.getArgument(0) as JSObject
      null
    }.`when`(call).resolve(any())

    plugin.getNetworkStatus(call)

    val resolved = payload
    assertNotNull(resolved)
    assertTrue(resolved!!.getBoolean("supported"))
    assertTrue(resolved.has("online"))
    assertTrue(resolved.has("transport"))
    assertTrue(resolved.has("wifiWithoutInternet"))
    assertTrue(resolved.has("wifiSettingsAllowed"))
  }

  private fun reportedWifiSettingsAllowed(): Boolean {
    val call = mock(PluginCall::class.java)
    var payload: JSObject? = null
    doAnswer { invocation ->
      payload = invocation.getArgument(0) as JSObject
      null
    }.`when`(call).resolve(any())
    plugin.getNetworkStatus(call)
    return payload!!.getBoolean("wifiSettingsAllowed")
  }

  private fun restrictWifiConfiguration(restricted: Boolean) {
    val users = ApplicationProvider.getApplicationContext<Context>().getSystemService(Context.USER_SERVICE) as android.os.UserManager
    org.robolectric.Shadows.shadowOf(users)
      .setUserRestriction(android.os.Process.myUserHandle(), android.os.UserManager.DISALLOW_CONFIG_WIFI, restricted)
  }

  @Test
  fun `a device policy that forbids changing Wi-Fi is reported as settings not allowed`() {
    restrictWifiConfiguration(true)

    assertFalse(reportedWifiSettingsAllowed())
  }

  @Test
  fun `a device without that restriction is reported as settings allowed`() {
    restrictWifiConfiguration(false)

    assertTrue(reportedWifiSettingsAllowed())
  }

  @Test
  fun `the Wi-Fi settings becoming restricted publishes network status although nothing else changed`() {
    var allowed = true
    val published = mutableListOf<Boolean>()
    plugin.onlineReader = { true }
    plugin.transportReader = { "wifi" }
    plugin.wifiWithoutInternetReader = { false }
    plugin.wifiSettingsAllowedReader = { allowed }
    plugin.networkStatusPublisher = { status -> published.add(status.wifiSettingsAllowed) }

    plugin.publishNetworkStatusIfChanged()
    allowed = false
    plugin.publishNetworkStatusIfChanged()
    plugin.publishNetworkStatusIfChanged()

    assertEquals(listOf(true, false), published)
  }

  @Test
  fun `the Wi-Fi losing or regaining its internet publishes network status although transport and online stay`() {
    var withoutInternet = false
    val published = mutableListOf<Boolean>()
    plugin.onlineReader = { true }
    plugin.transportReader = { "cellular" }
    plugin.wifiWithoutInternetReader = { withoutInternet }
    plugin.networkStatusPublisher = { status -> published.add(status.wifiWithoutInternet) }

    plugin.publishNetworkStatusIfChanged()
    withoutInternet = true
    plugin.publishNetworkStatusIfChanged()
    plugin.publishNetworkStatusIfChanged()
    withoutInternet = false
    plugin.publishNetworkStatusIfChanged()

    assertEquals(listOf(false, true, false), published)
  }

  // Connectivity callbacks arrive several per change; the WebView is told only when the answer changes,
  // so leaving and coming home each reach the app as one event.
  @Test
  fun `publishes network status changes and nothing in between`() {
    var online = true
    val published = mutableListOf<Boolean>()
    plugin.onlineReader = { online }
    plugin.transportReader = { "wifi" }
    plugin.wifiWithoutInternetReader = { false }
    plugin.networkStatusPublisher = { status -> published.add(status.online) }

    plugin.publishNetworkStatusIfChanged()
    plugin.publishNetworkStatusIfChanged()
    online = false
    plugin.publishNetworkStatusIfChanged()
    plugin.publishNetworkStatusIfChanged()
    online = true
    plugin.publishNetworkStatusIfChanged()

    assertEquals(listOf(true, false, true), published)
    assertEquals(true, plugin.lastPublishedOnline)
  }

  @Test
  fun `names the transport of the active network`() {
    fun flags(vpn: Boolean = false, wifi: Boolean = false, ethernet: Boolean = false, cellular: Boolean = false) =
      DeviceDiscoveryPlugin.NetworkTransportFlags(vpn = vpn, wifi = wifi, ethernet = ethernet, cellular = cellular)

    assertEquals("none", DeviceDiscoveryPlugin.networkTransportOf(null))
    assertEquals("wifi", DeviceDiscoveryPlugin.networkTransportOf(flags(wifi = true)))
    assertEquals("ethernet", DeviceDiscoveryPlugin.networkTransportOf(flags(ethernet = true)))
    assertEquals("cellular", DeviceDiscoveryPlugin.networkTransportOf(flags(cellular = true)))
    assertEquals("unknown", DeviceDiscoveryPlugin.networkTransportOf(flags()))
    assertEquals("vpn", DeviceDiscoveryPlugin.networkTransportOf(flags(vpn = true)))
  }

  @Test
  fun `names the network beneath a VPN so a switch under an always-on VPN is seen`() {
    fun flags(vpn: Boolean = false, wifi: Boolean = false, ethernet: Boolean = false, cellular: Boolean = false) =
      DeviceDiscoveryPlugin.NetworkTransportFlags(vpn = vpn, wifi = wifi, ethernet = ethernet, cellular = cellular)

    assertEquals("wifi", DeviceDiscoveryPlugin.networkTransportOf(flags(vpn = true, wifi = true)))
    assertEquals("cellular", DeviceDiscoveryPlugin.networkTransportOf(flags(vpn = true, cellular = true)))
    assertEquals("ethernet", DeviceDiscoveryPlugin.networkTransportOf(flags(vpn = true, ethernet = true)))
    assertEquals(
      "cellular",
      DeviceDiscoveryPlugin.networkTransportOf(flags(vpn = true), underlying = flags(cellular = true)),
    )
    assertEquals(
      "wifi",
      DeviceDiscoveryPlugin.networkTransportOf(flags(vpn = true), underlying = flags(wifi = true)),
    )
    assertEquals(
      "vpn",
      DeviceDiscoveryPlugin.networkTransportOf(flags(vpn = true), underlying = flags(vpn = true)),
    )
    assertEquals("vpn", DeviceDiscoveryPlugin.networkTransportOf(flags(vpn = true), underlying = null))
    assertEquals(
      "wifi",
      DeviceDiscoveryPlugin.networkTransportOf(flags(wifi = true), underlying = flags(cellular = true)),
    )
  }

  @Test
  fun `names no network beneath a VPN when the phone's validated networks differ in kind`() {
    fun flags(wifi: Boolean = false, ethernet: Boolean = false, cellular: Boolean = false) =
      DeviceDiscoveryPlugin.NetworkTransportFlags(vpn = false, wifi = wifi, ethernet = ethernet, cellular = cellular)

    assertEquals(
      flags(wifi = true),
      DeviceDiscoveryPlugin.soleTransportOf(listOf(flags(wifi = true), flags(wifi = true))),
    )
    assertEquals(flags(cellular = true), DeviceDiscoveryPlugin.soleTransportOf(listOf(flags(cellular = true))))
    assertNull(DeviceDiscoveryPlugin.soleTransportOf(listOf(flags(wifi = true), flags(cellular = true))))
    assertNull(DeviceDiscoveryPlugin.soleTransportOf(listOf(flags(ethernet = true), flags(wifi = true))))
    assertNull(DeviceDiscoveryPlugin.soleTransportOf(listOf(flags())))
    assertNull(DeviceDiscoveryPlugin.soleTransportOf(emptyList()))
  }

  @Test
  fun `a capability change of a network schedules one network status check after the settle time`() {
    var reads = 0
    plugin.onlineReader = { true }
    plugin.transportReader = {
      reads += 1
      if (reads == 1) "cellular" else "wifi"
    }
    plugin.publishNetworkStatusIfChanged()
    val published = mutableListOf<Pair<Boolean, String>>()
    plugin.networkStatusPublisher = { status -> published.add(status.online to status.transport) }
    val callback = plugin.networkChangeCallback()
    val looper = org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper())

    callback.onCapabilitiesChanged(mock(android.net.Network::class.java), mock(android.net.NetworkCapabilities::class.java))
    callback.onCapabilitiesChanged(mock(android.net.Network::class.java), mock(android.net.NetworkCapabilities::class.java))
    assertTrue(published.isEmpty())
    looper.idleFor(DeviceDiscoveryPlugin.NETWORK_STATUS_SETTLE_MS, TimeUnit.MILLISECONDS)

    assertEquals(listOf(true to "wifi"), published)
  }

  @Test
  fun `a transport change alone publishes network status`() {
    var transport = "wifi"
    val published = mutableListOf<Pair<Boolean, String>>()
    plugin.onlineReader = { true }
    plugin.transportReader = { transport }
    plugin.wifiWithoutInternetReader = { false }
    plugin.networkStatusPublisher = { status -> published.add(status.online to status.transport) }

    plugin.publishNetworkStatusIfChanged()
    plugin.publishNetworkStatusIfChanged()
    transport = "vpn"
    plugin.publishNetworkStatusIfChanged()
    plugin.publishNetworkStatusIfChanged()

    assertEquals(listOf(true to "wifi", true to "vpn"), published)
    assertEquals("vpn", plugin.lastPublishedTransport)
  }

  @Test
  fun `openWifiSettings starts the Wi-Fi settings screen in a new task and resolves`() {
    val call = mock(PluginCall::class.java)

    plugin.openWifiSettings(call)

    val started = org.robolectric.Shadows.shadowOf(ApplicationProvider.getApplicationContext<Context>() as android.app.Application).nextStartedActivity
    assertNotNull(started)
    assertEquals(android.provider.Settings.ACTION_WIFI_SETTINGS, started.action)
    assertTrue(started.flags and android.content.Intent.FLAG_ACTIVITY_NEW_TASK != 0)
    verify(call).resolve()
  }

  @Test
  fun `openWifiSettings rejects with context when the settings screen cannot start`() {
    val failing =
      object : android.content.ContextWrapper(ApplicationProvider.getApplicationContext()) {
        override fun startActivity(intent: android.content.Intent) {
          throw android.content.ActivityNotFoundException("no settings")
        }
      }
    setPluginBridge(plugin, failing)
    val call = mock(PluginCall::class.java)

    plugin.openWifiSettings(call)

    verify(call).reject(
      org.mockito.Mockito.eq("Failed to open the Wi-Fi settings screen: no settings"),
      any(Exception::class.java),
    )
  }
}
