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
import com.getcapacitor.Plugin
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.Collections
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import android.net.Network
import org.mockito.ArgumentMatchers.any
import org.mockito.Mockito.doThrow
import org.mockito.Mockito.mock
import org.mockito.Mockito.verify
import org.mockito.Mockito.never
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class DeviceDiscoveryIdentTest {
  private lateinit var plugin: DeviceDiscoveryPlugin
  private val warnings = Collections.synchronizedList(mutableListOf<String>())

  private fun ip(text: String) = InetAddress.getByName(text) as Inet4Address

  private val wifi = IdentNetwork("wlan0", ip("192.168.1.20"), 24)
  private val token = "0123456789abcdef0123456789abcdef"

  @Before
  fun setUp() {
    plugin = offlineDiscoveryPlugin()
  }

  /** Records every packet sent and plays back scripted answers, so no packet leaves the machine. */
  private class FakeSocket(private val answers: List<IdentDatagram>, private val failSend: Boolean = false) : IdentSocket {
    val sent = Collections.synchronizedList(mutableListOf<Triple<String, String, Int>>())
    @Volatile var closed = false
    private var next = 0

    override fun send(payload: ByteArray, to: Inet4Address, port: Int) {
      if (failSend) throw java.io.IOException("Network is unreachable")
      sent.add(Triple(String(payload, StandardCharsets.US_ASCII), to.hostAddress!!, port))
    }

    @Synchronized
    override fun receive(timeoutMs: Int): IdentDatagram? {
      if (sent.isNotEmpty() && next < answers.size) return answers[next++]
      Thread.sleep(minOf(timeoutMs, 20).toLong())
      return null
    }

    override fun close() {
      closed = true
    }
  }

  private fun answer(from: String, body: String, truncated: Boolean = false) =
    IdentDatagram(ip(from), body.toByteArray(StandardCharsets.UTF_8), truncated)

  private fun json(token: String, product: String = "C64 Ultimate", hostname: String = "c64u") =
    """{"product":"$product","firmware_version":"1.1.0","hostname":"$hostname","your_string":"$token"}"""

  private fun ident(socket: FakeSocket, networks: List<IdentNetwork> = listOf(wifi)) =
    IdentBroadcast(
      networks = { networks },
      openSocket = { socket },
      newToken = { token },
      warn = { message, _ -> warnings.add(message) },
    )

  private fun hintsFrom(socket: FakeSocket, windowMs: Int = 300, networks: List<IdentNetwork> = listOf(wifi)): List<IdentHint> {
    val hints = Collections.synchronizedList(mutableListOf<IdentHint>())
    ident(socket, networks).find(windowMs, { false }) { hints.add(it) }
    return hints.toList()
  }

  @Test
  fun `the request is JSON plus the token, sent three times to the network's broadcast address on port 64`() {
    val socket = FakeSocket(emptyList())

    hintsFrom(socket, windowMs = 300)

    assertEquals(3, socket.sent.size)
    socket.sent.forEach { (payload, to, port) ->
      assertEquals("json$token", payload)
      assertEquals("192.168.1.255", to)
      assertEquals(64, port)
    }
    assertTrue("the request fits the 32 characters the firmware reads after json", token.length <= 32)
    assertTrue(socket.closed)
  }

  @Test
  fun `the broadcast address follows the prefix of the network`() {
    assertEquals("10.0.7.255", IdentNetwork("eth0", ip("10.0.5.9"), 22).broadcast.hostAddress)
    assertEquals("172.16.255.255", IdentNetwork("eth0", ip("172.16.40.7"), 16).broadcast.hostAddress)
    assertEquals("192.168.1.127", IdentNetwork("wlan0", ip("192.168.1.20"), 25).broadcast.hostAddress)
  }

  @Test
  fun `an answer with the token from a host of the network becomes a hint`() {
    val hints = hintsFrom(FakeSocket(listOf(answer("192.168.1.77", json(token)))))

    assertEquals(listOf(IdentHint("192.168.1.77", "c64u", "C64 Ultimate", null)), hints)
  }

  @Test
  fun `an answer with another token is ignored`() {
    assertEquals(emptyList<IdentHint>(), hintsFrom(FakeSocket(listOf(answer("192.168.1.77", json("someone-elses-token"))))))
  }

  @Test
  fun `an answer from an address outside the prefix of the network is ignored`() {
    assertEquals(emptyList<IdentHint>(), hintsFrom(FakeSocket(listOf(answer("192.168.2.77", json(token))))))
  }

  @Test
  fun `an answer from a public address is ignored even when the network claims to contain it`() {
    val strange = IdentNetwork("wlan0", ip("192.168.1.20"), 0)

    assertEquals(emptyList<IdentHint>(), hintsFrom(FakeSocket(listOf(answer("203.0.113.9", json(token)))), networks = listOf(strange)))
  }

  @Test
  fun `an answer that is not JSON is ignored and logged`() {
    assertEquals(emptyList<IdentHint>(), hintsFrom(FakeSocket(listOf(answer("192.168.1.77", "not json at all")))))
    assertTrue(warnings.any { it.contains("192.168.1.77") })
  }

  @Test
  fun `an answer that filled the receive buffer is ignored`() {
    assertEquals(emptyList<IdentHint>(), hintsFrom(FakeSocket(listOf(answer("192.168.1.77", json(token), truncated = true)))))
  }

  @Test
  fun `a host that answers several times is one hint`() {
    val same = answer("192.168.1.77", json(token))

    assertEquals(1, hintsFrom(FakeSocket(listOf(same, same, same))).size)
  }

  @Test
  fun `no more than the limit of answers is accepted`() {
    val answers = (1..60).map { answer("192.168.1.${it + 100}", json(token)) }

    val hints = hintsFrom(FakeSocket(answers), windowMs = 600)

    assertEquals(IdentBroadcast.MAX_ANSWERS, hints.size)
  }

  @Test
  fun `a network whose broadcast fails is logged and skipped while the others are asked`() {
    val failing = FakeSocket(emptyList(), failSend = true)
    val working = FakeSocket(listOf(answer("10.0.0.50", json(token))))
    val second = IdentNetwork("eth0", ip("10.0.0.9"), 24)
    val sockets = mapOf(wifi to failing, second to working)

    val hints = Collections.synchronizedList(mutableListOf<IdentHint>())
    IdentBroadcast(
      networks = { listOf(wifi, second) },
      openSocket = { sockets.getValue(it) },
      newToken = { token },
      warn = { message, _ -> warnings.add(message) },
    ).find(300, { false }) { hints.add(it) }

    assertEquals(listOf("10.0.0.50"), hints.map { it.address })
    assertTrue(warnings.any { it.contains("wlan0") })
    assertTrue(failing.closed)
  }

  @Test
  fun `a socket that cannot be opened skips the network and is logged`() {
    IdentBroadcast(
      networks = { listOf(wifi) },
      openSocket = { throw java.net.SocketException("Permission denied") },
      newToken = { token },
      warn = { message, _ -> warnings.add(message) },
    ).find(300, { false }) { }

    assertTrue(warnings.any { it.contains("wlan0") })
  }

  @Test
  fun `a canceled search stops sending and returns promptly`() {
    val socket = FakeSocket(emptyList())
    val startedAt = System.nanoTime()

    ident(socket).find(1_500, { true }) { }

    assertTrue(socket.sent.isEmpty())
    assertTrue("took ${(System.nanoTime() - startedAt) / 1_000_000} ms", (System.nanoTime() - startedAt) / 1_000_000 < 600)
  }

  @Test
  fun `the random token fits what the firmware reads and differs every time`() {
    val tokens = (1..20).map { IdentBroadcast.randomToken() }.toSet()

    assertEquals(20, tokens.size)
    assertTrue(tokens.all { it.length in 1..32 && it.all { c -> c in '0'..'9' || c in 'a'..'f' } })
  }

  // ---- the search around it ------------------------------------------------

  private val infoAnswer = """{"product":"C64 Ultimate","hostname":"c64u","unique_id":"abc123"}"""

  private class AnsweringConnection(url: URL, private val body: String) : HttpURLConnection(url) {
    override fun connect() {}

    override fun disconnect() {}

    override fun usingProxy() = false

    override fun getResponseCode() = 200

    override fun getInputStream() = body.byteInputStream(StandardCharsets.UTF_8)
  }

  private fun searchWith(socket: FakeSocket, includeLanScan: Boolean, known: List<String> = emptyList()): Pair<ProbeRun, List<String>> {
    val requested = Collections.synchronizedList(mutableListOf<String>())
    plugin.httpConnectionFactory = { url ->
      requested.add("${url.host}:${url.port}")
      if (url.host == "192.168.1.77") AnsweringConnection(url, infoAnswer) else throw java.net.ConnectException("refused")
    }
    plugin.identNetworks = { listOf(wifi) }
    plugin.identSocketFactory = { socket }
    plugin.identToken = { token }
    val run = plugin.runDiscovery(known, includeLanScan, 3_000, 300, 8, null) { }
    return run to requested.toList()
  }

  @Test
  fun `a search without a sweep asks only the known hosts and the addresses that answered the broadcast`() {
    plugin.lanHostEnumerator = { throw AssertionError("an automatic search must not enumerate the address block") }
    val socket = FakeSocket(listOf(answer("192.168.1.77", json(token))))

    val (run, requested) = searchWith(socket, includeLanScan = false, known = listOf("c64u"))

    assertEquals(setOf("c64u:80", "192.168.1.77:80"), requested.toSet())
    assertEquals(listOf("192.168.1.77"), run.candidates.map { it.address })
    assertEquals(3, socket.sent.size)
  }

  @Test
  fun `a search without a sweep and without an answer sends no request to any other address`() {
    plugin.lanHostEnumerator = { throw AssertionError("an automatic search must not enumerate the address block") }

    val (run, requested) = searchWith(FakeSocket(emptyList()), includeLanScan = false)

    assertEquals(emptyList<String>(), requested)
    assertTrue(run.candidates.isEmpty())
  }

  @Test
  fun `an address that answered the broadcast but is no Ultimate is not a candidate`() {
    val socket = FakeSocket(listOf(answer("192.168.1.99", json(token))))

    val (run, requested) = searchWith(socket, includeLanScan = false)

    assertEquals(listOf("192.168.1.99:80"), requested)
    assertTrue(run.candidates.isEmpty())
  }

  @Test
  fun `a sweep asks its own block and does not probe an address that answered the broadcast twice`() {
    plugin.lanHostEnumerator = { listOf("192.168.1.76", "192.168.1.77", "192.168.1.78") }
    val socket = FakeSocket(listOf(answer("192.168.1.77", json(token))))

    val (run, requested) = searchWith(socket, includeLanScan = true)

    assertEquals(listOf("192.168.1.76:80", "192.168.1.77:80", "192.168.1.78:80"), requested.sorted())
    assertEquals(listOf("192.168.1.77"), run.candidates.map { it.address })
  }

  @Test
  fun `a broadcast is sent once per network whether or not the search sweeps`() {
    val second = IdentNetwork("eth0", ip("10.0.0.9"), 24)
    val sockets = mapOf(wifi to FakeSocket(emptyList()), second to FakeSocket(emptyList()))
    plugin.httpConnectionFactory = { throw java.net.ConnectException("refused") }
    plugin.identNetworks = { listOf(wifi, second) }
    plugin.identSocketFactory = { sockets.getValue(it) }
    plugin.identToken = { token }

    plugin.runDiscovery(emptyList(), false, 3_000, 300, 8, null) { }

    assertEquals(listOf("192.168.1.255", "10.0.0.255"), sockets.values.map { it.sent.first().second })
    assertFalse(sockets.values.any { socket -> socket.sent.any { it.third != 64 } })
    assertNull(sockets.values.firstOrNull { it.sent.size != 3 })
  }

  // ---- the socket and the network it belongs to ------------------------------

  private val loopback = ip("127.0.0.1")

  @Test
  fun `the socket is bound to the Android network it was opened for`() {
    val androidNetwork = mock(Network::class.java)

    UdpIdentSocket(IdentNetwork("wlan0", loopback, 8, androidNetwork)).close()

    verify(androidNetwork).bindSocket(any(java.net.DatagramSocket::class.java))
  }

  @Test
  fun `a network without an Android network is still opened by source address`() {
    UdpIdentSocket(IdentNetwork("wlan0", loopback, 8, null)).close()
  }

  @Test
  fun `a socket that cannot be bound to its network is not opened and the error names the network`() {
    val androidNetwork = mock(Network::class.java)
    doThrow(java.io.IOException("network gone")).`when`(androidNetwork).bindSocket(any(java.net.DatagramSocket::class.java))

    val allocated = java.util.concurrent.atomic.AtomicReference<java.net.DatagramSocket>()

    val failure =
      runCatching {
          UdpIdentSocket(IdentNetwork("wlan0", loopback, 8, androidNetwork)) {
            java.net.DatagramSocket(null).also { allocated.set(it) }
          }
        }
        .exceptionOrNull()

    assertTrue(failure is java.io.IOException)
    assertTrue(failure!!.message!!.contains("wlan0"))
    assertTrue("the socket allocated for the failed bind was closed", allocated.get().isClosed)
  }

  @Test
  fun `a socket whose bind fails with anything but an IO error is closed too`() {
    val androidNetwork = mock(Network::class.java)
    doThrow(SecurityException("not allowed")).`when`(androidNetwork).bindSocket(any(java.net.DatagramSocket::class.java))
    val allocated = java.util.concurrent.atomic.AtomicReference<java.net.DatagramSocket>()

    val failure =
      runCatching {
          UdpIdentSocket(IdentNetwork("wlan0", loopback, 8, androidNetwork)) {
            java.net.DatagramSocket(null).also { allocated.set(it) }
          }
        }
        .exceptionOrNull()

    assertTrue(failure is java.io.IOException)
    assertTrue("the socket allocated for the failed bind was closed", allocated.get().isClosed)
  }

  @Test
  fun `a network whose socket cannot be bound is skipped and logged while the others are asked`() {
    val androidNetwork = mock(Network::class.java)
    doThrow(java.io.IOException("network gone")).`when`(androidNetwork).bindSocket(any(java.net.DatagramSocket::class.java))
    val unbindable = IdentNetwork("rmnet0", loopback, 8, androidNetwork)
    val other = FakeSocket(emptyList())

    IdentBroadcast(
      networks = { listOf(unbindable, wifi) },
      openSocket = { if (it === unbindable) UdpIdentSocket(it) else other },
      newToken = { token },
      warn = { message, _ -> warnings.add(message) },
    ).find(300, { false }) { }

    assertTrue(warnings.any { it.contains("rmnet0") })
    assertEquals(3, other.sent.size)
  }

  @Test
  fun `many answers that are not JSON log the first one and the count at the end`() {
    val answers = (1..5).map { answer("192.168.1.${70 + it}", "not json $it") }

    hintsFrom(FakeSocket(answers))

    assertEquals(2, warnings.size)
    assertTrue(warnings[0].contains("192.168.1.71"))
    assertTrue(warnings[1].contains("5"))
  }

  // ---- a probe that finishes after the search has resolved ---------------------

  private class LateSocket(private val from: String, private val body: String, private val answerAfterMs: Long) : IdentSocket {
    private var firstSentAt = 0L
    private var delivered = false

    override fun send(payload: ByteArray, to: Inet4Address, port: Int) {
      if (firstSentAt == 0L) firstSentAt = System.nanoTime()
    }

    override fun receive(timeoutMs: Int): IdentDatagram? {
      Thread.sleep(minOf(timeoutMs, 20).toLong())
      val waitedMs = (System.nanoTime() - firstSentAt) / 1_000_000
      if (firstSentAt == 0L || delivered || waitedMs < answerAfterMs) return null
      delivered = true
      return IdentDatagram(InetAddress.getByName(from), body.toByteArray(StandardCharsets.UTF_8), false)
    }

    override fun close() {}
  }

  private class StubbornConnection(url: URL, private val holdMs: Long, private val body: String) : HttpURLConnection(url) {
    override fun connect() {}

    override fun disconnect() {}

    override fun usingProxy() = false

    override fun getResponseCode(): Int {
      val endsAt = System.nanoTime() + holdMs * 1_000_000
      while (System.nanoTime() < endsAt) {
        try {
          Thread.sleep(20)
        } catch (interrupted: InterruptedException) {
          // Like a socket read, this connection keeps going when interrupted.
        }
      }
      return 200
    }

    override fun getInputStream() = body.byteInputStream(StandardCharsets.UTF_8)
  }

  @Test
  fun `a probe of an answer that finishes after the deadline reports nothing and is not in the result`() {
    plugin.httpConnectionFactory = { url -> StubbornConnection(url, holdMs = 900, body = infoAnswer) }
    plugin.identNetworks = { listOf(wifi) }
    plugin.identSocketFactory = { LateSocket("192.168.1.77", json(token), answerAfterMs = 700) }
    plugin.identToken = { token }
    val reported = Collections.synchronizedList(mutableListOf<String>())

    val run = plugin.runDiscovery(emptyList(), false, 1_000, 3_000, 8, null) { reported.add(it.address) }
    Thread.sleep(1_500)

    assertTrue(run.candidates.isEmpty())
    assertEquals(emptyList<String>(), reported.toList())
  }

  // ---- a failure on one network must not leave its thread, and the others still answer ---------------------------

  private class FailingReceiveSocket : IdentSocket {
    @Volatile var closed = false

    override fun send(payload: ByteArray, to: Inet4Address, port: Int) {}

    override fun receive(timeoutMs: Int): IdentDatagram? = throw java.net.SocketException("Network is down")

    override fun close() {
      closed = true
    }
  }

  private fun withUncaughtExceptionsRecorded(block: () -> Unit): List<Throwable> {
    val uncaught = Collections.synchronizedList(mutableListOf<Throwable>())
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { _, error -> uncaught.add(error) }
    try {
      block()
      Thread.sleep(100)
    } finally {
      Thread.setDefaultUncaughtExceptionHandler(previous)
    }
    return uncaught.toList()
  }

  @Test
  fun `a receive that fails when the network drops is logged and never leaves its thread`() {
    val dropped = IdentNetwork("wlan0", ip("192.168.1.20"), 24)
    val working = IdentNetwork("eth0", ip("10.0.0.9"), 24)
    val failing = FailingReceiveSocket()
    val answering = FakeSocket(listOf(answer("10.0.0.77", json(token))))
    val hints = Collections.synchronizedList(mutableListOf<IdentHint>())

    val uncaught =
      withUncaughtExceptionsRecorded {
        IdentBroadcast(
            networks = { listOf(dropped, working) },
            openSocket = { if (it === dropped) failing else answering },
            newToken = { token },
            warn = { message, _ -> warnings.add(message) },
          )
          .find(300, { false }) { hints.add(it) }
      }

    assertEquals("an exception left an ident thread: $uncaught", emptyList<Throwable>(), uncaught)
    assertTrue(warnings.any { it.contains("wlan0") })
    assertTrue(failing.closed)
    assertEquals(listOf("10.0.0.77"), hints.map { it.address })
  }

  @Test
  fun `a hint handler that throws is logged and never leaves the ident thread`() {
    val socket = FakeSocket(listOf(answer("192.168.1.77", json(token))))

    val uncaught =
      withUncaughtExceptionsRecorded {
        ident(socket).find(300, { false }) { throw java.util.concurrent.RejectedExecutionException("pool is shut down") }
      }

    assertEquals("an exception left an ident thread: $uncaught", emptyList<Throwable>(), uncaught)
    assertTrue(warnings.any { it.contains("wlan0") })
    assertTrue(socket.closed)
  }

  // ---- junk must not displace a real answer ------------------------------------------------------------

  @Test
  fun `a flood of stale and duplicate datagrams does not hide the real answer that follows`() {
    val stale = (1..300).map { answer("192.168.1.${1 + it % 50}", json("00000000000000000000000000000000")) }
    val duplicates = (1..100).map { answer("192.168.1.9", json(token)) }
    val real = answer("192.168.1.77", json(token, hostname = "real-c64u"))

    val hints = hintsFrom(FakeSocket(stale + duplicates + real), windowMs = 1_500)

    assertTrue("the real answer was found among ${hints.map { it.address }}", hints.any { it.address == "192.168.1.77" })
  }

  // ---- ending a search closes its sockets at once -------------------------------------------------------

  private class BlockingSocket : IdentSocket {
    val waiting = java.util.concurrent.CountDownLatch(1)
    private val released = java.util.concurrent.CountDownLatch(1)
    @Volatile var closed = false

    override fun send(payload: ByteArray, to: Inet4Address, port: Int) {}

    override fun receive(timeoutMs: Int): IdentDatagram? {
      waiting.countDown()
      if (released.await(10, java.util.concurrent.TimeUnit.SECONDS)) throw java.net.SocketException("Socket closed")
      return null
    }

    override fun close() {
      closed = true
      released.countDown()
    }
  }

  @Test
  fun `canceling the broadcast closes the waiting socket and ends the search at once without a log line`() {
    val socket = BlockingSocket()
    val broadcast = IdentBroadcast({ listOf(wifi) }, { socket }, { token }, { message, _ -> warnings.add(message) })
    val ended = java.util.concurrent.CountDownLatch(1)
    Thread { broadcast.find(5_000, { false }) { }; ended.countDown() }.start()
    assertTrue(socket.waiting.await(2, java.util.concurrent.TimeUnit.SECONDS))

    broadcast.cancel()

    assertTrue("the search kept waiting for its window", ended.await(1, java.util.concurrent.TimeUnit.SECONDS))
    assertTrue(socket.closed)
    assertEquals("a socket closed on purpose is not a failure", emptyList<String>(), warnings.toList())
  }

  @Test
  fun `canceling the broadcast ends the loop of a socket that stays open and keeps polling`() {
    val socket = FakeSocket(emptyList())
    val broadcast = IdentBroadcast({ listOf(wifi) }, { socket }, { token }, { message, _ -> warnings.add(message) })
    val ended = java.util.concurrent.CountDownLatch(1)
    Thread { broadcast.find(5_000, { false }) { }; ended.countDown() }.start()
    while (socket.sent.isEmpty()) Thread.sleep(10)

    broadcast.cancel()

    assertTrue("the loop kept polling until its window ended", ended.await(1, java.util.concurrent.TimeUnit.SECONDS))
  }

  @Test
  fun `a hint carries the Android network its answer came from`() {
    val androidNetwork = mock(Network::class.java)
    val network = IdentNetwork("wlan0", ip("192.168.1.20"), 24, androidNetwork)

    val hints = hintsFrom(FakeSocket(listOf(answer("192.168.1.77", json(token)))), networks = listOf(network))

    assertEquals(androidNetwork, hints.single().network)
  }
}
