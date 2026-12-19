/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.net.ConnectivityManager
import android.net.Network
import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.Mockito.mock
import org.mockito.Mockito.never
import org.mockito.Mockito.timeout
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class InternetRequestsTest {
  private val servers = mutableListOf<ServerSocket>()
  private val received = mutableListOf<String>()

  @After
  fun tearDown() {
    servers.forEach { it.close() }
  }

  /** Answers one request on the loopback interface and records the request head. */
  private fun serve(status: String, headers: List<String>, body: ByteArray): URL {
    val server = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
    servers.add(server)
    Thread {
        server.accept().use { client ->
          val reader = client.getInputStream().bufferedReader()
          generateSequence { reader.readLine() }.takeWhile { it.isNotEmpty() }.forEach { received.add(it) }
          val head =
            (listOf("HTTP/1.1 $status") + headers + listOf("Content-Length: ${body.size}", "Connection: close", "", ""))
              .joinToString("\r\n")
          client.getOutputStream().apply {
            write(head.toByteArray())
            write(body)
            flush()
          }
        }
      }
      .apply { isDaemon = true }
      .start()
    return URL("http://127.0.0.1:${server.localPort}/index")
  }

  private fun call(
    method: String? = null,
    responseType: String? = null,
    headers: JSObject? = null,
    connectTimeoutMs: Int? = null,
    readTimeoutMs: Int? = null,
  ): PluginCall {
    val call = mock(PluginCall::class.java)
    `when`(call.getString("method")).thenReturn(method)
    `when`(call.getString("responseType")).thenReturn(responseType)
    `when`(call.getObject("headers")).thenReturn(headers)
    `when`(call.getInt("connectTimeoutMs")).thenReturn(connectTimeoutMs)
    `when`(call.getInt("readTimeoutMs")).thenReturn(readTimeoutMs)
    return call
  }

  @Test
  fun `a text answer carries the status, the headers and the body as text`() {
    val url = serve("200 OK", listOf("Content-Type: text/html", "X-Mirror: a", "X-Mirror: b"), "<html>é</html>".toByteArray())

    val answer = InternetRequests.execute(null, call(), url)

    assertEquals(200, answer.getInt("status"))
    assertEquals("<html>é</html>", answer.getString("data"))
    assertEquals("text/html", answer.getJSObject("headers")!!.getString("Content-Type"))
    assertEquals("a, b", answer.getJSObject("headers")!!.getString("X-Mirror"))
    assertEquals("GET /index HTTP/1.1", received.first())
  }

  @Test
  fun `an arraybuffer answer carries the body as Base64`() {
    val bytes = byteArrayOf(0, 1, 2, -1, -2)
    val url = serve("200 OK", emptyList(), bytes)

    val answer = InternetRequests.execute(null, call(responseType = "arraybuffer"), url)

    assertEquals(Base64.encodeToString(bytes, Base64.NO_WRAP), answer.getString("data"))
  }

  @Test
  fun `an error status is an answer with the body of the error stream`() {
    val url = serve("404 Not Found", emptyList(), "no such page".toByteArray())

    val answer = InternetRequests.execute(null, call(), url)

    assertEquals(404, answer.getInt("status"))
    assertEquals("no such page", answer.getString("data"))
  }

  @Test
  fun `the method and the headers of the call are sent`() {
    val url = serve("200 OK", emptyList(), ByteArray(0))
    val headers = JSObject().put("Accept", "text/html").put("X-Test", "1")

    InternetRequests.execute(null, call(method = "HEAD", headers = headers), url)

    assertEquals("HEAD /index HTTP/1.1", received.first())
    assertTrue(received.any { it.equals("Accept: text/html", ignoreCase = true) })
    assertTrue(received.any { it.equals("X-Test: 1", ignoreCase = true) })
  }

  @Test
  fun `the connection opens through the default network while bound and takes its timeouts from the call`() {
    val connection = mock(HttpURLConnection::class.java)
    `when`(connection.responseCode).thenReturn(204)
    `when`(connection.inputStream).thenReturn(ByteArray(0).inputStream())
    `when`(connection.headerFields).thenReturn(mapOf(null to listOf("HTTP/1.1 204"), "Server" to listOf("x")))
    val url = URL("http://hvsc.example.invalid/a")
    val bound = mock(Network::class.java)
    val default = mock(Network::class.java)
    val manager = mock(ConnectivityManager::class.java)
    `when`(manager.boundNetworkForProcess).thenReturn(bound)
    `when`(manager.activeNetwork).thenReturn(default)
    `when`(default.openConnection(url)).thenReturn(connection)

    val answer = InternetRequests.execute(manager, call(connectTimeoutMs = 1500, readTimeoutMs = 2500), url)

    verify(connection).connectTimeout = 1500
    verify(connection).readTimeout = 2500
    verify(connection).disconnect()
    assertEquals(204, answer.getInt("status"))
    assertEquals("x", answer.getJSObject("headers")!!.getString("Server"))
    assertEquals(null, answer.getJSObject("headers")!!.opt("null"))
  }

  @Test
  fun `the connection is closed when reading the answer fails`() {
    val connection = mock(HttpURLConnection::class.java)
    `when`(connection.responseCode).thenThrow(java.net.SocketTimeoutException("read timed out"))
    val default = mock(Network::class.java)
    val manager = mock(ConnectivityManager::class.java)
    `when`(manager.boundNetworkForProcess).thenReturn(mock(Network::class.java))
    `when`(manager.activeNetwork).thenReturn(default)
    val url = URL("http://hvsc.example.invalid/a")
    `when`(default.openConnection(url)).thenReturn(connection)

    try {
      InternetRequests.execute(manager, call(), url)
    } catch (expected: java.net.SocketTimeoutException) {
      verify(connection).disconnect()
      return
    }
    throw AssertionError("the timeout must reach the caller")
  }

  private fun mockedConnection(): Pair<HttpURLConnection, URL> {
    val connection = mock(HttpURLConnection::class.java)
    `when`(connection.responseCode).thenReturn(204)
    `when`(connection.inputStream).thenReturn(ByteArray(0).inputStream())
    val url = URL("http://hvsc.example.invalid/a")
    return connection to url
  }

  private fun managerOpening(connection: HttpURLConnection, url: URL): ConnectivityManager {
    val default = mock(Network::class.java)
    val manager = mock(ConnectivityManager::class.java)
    `when`(manager.boundNetworkForProcess).thenReturn(mock(Network::class.java))
    `when`(manager.activeNetwork).thenReturn(default)
    `when`(default.openConnection(url)).thenReturn(connection)
    return manager
  }

  @Test
  fun `a timeout above the limit or below one millisecond is brought into range`() {
    val (connection, url) = mockedConnection()

    InternetRequests.execute(managerOpening(connection, url), call(connectTimeoutMs = 3_600_000, readTimeoutMs = 0), url)

    verify(connection).connectTimeout = 60_000
    verify(connection).readTimeout = 1
  }

  @Test
  fun `the connection is handed to the caller before anything is sent`() {
    val (connection, url) = mockedConnection()
    val seen = mutableListOf<HttpURLConnection>()

    InternetRequests.execute(managerOpening(connection, url), call(), url, onOpened = { seen.add(it) })

    assertEquals(listOf(connection), seen)
  }

  @Test
  fun `a running request is disconnected when it is canceled`() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("a")
    val deadline = tracker.started("a", connection)

    tracker.cancel("a")

    verify(connection, timeout(2000)).disconnect()
    tracker.finished("a", deadline)
    deadlines.shutdownNow()
  }

  /** Counts the requests that reach it and answers each with 200. */
  private class CountingServer {
    val server = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
    val connections = AtomicInteger()
    val url = URL("http://127.0.0.1:${server.localPort}/index")

    init {
      Thread {
          while (true) {
            val client = try { server.accept() } catch (_: java.io.IOException) { return@Thread }
            client.use {
              val requestLine = try { it.getInputStream().bufferedReader().readLine() } catch (_: java.io.IOException) { null }
              if (requestLine == null) return@use
              connections.incrementAndGet()
              it.getOutputStream().apply {
                write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".toByteArray())
                flush()
              }
            }
          }
        }
        .apply { isDaemon = true }
        .start()
    }
  }

  @Test
  fun `a request canceled while it waited never reaches the server`() {
    val server = CountingServer().also { servers.add(it.server) }
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("a")
    tracker.cancel("a")

    try {
      InternetRequests.execute(null, call(), server.url, onOpened = { tracker.started("a", it) })
      throw AssertionError("a cancelled request must not be answered")
    } catch (expected: RequestCancelledException) {
      assertEquals(0, server.connections.get())
    } finally {
      deadlines.shutdownNow()
    }
  }

  @Test
  fun `a request canceled after it started but before it sends never reaches the server`() {
    val server = CountingServer().also { servers.add(it.server) }
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("a")

    try {
      InternetRequests.execute(
        null,
        call(),
        server.url,
        onOpened = { tracker.started("a", it) },
        checkNotStopped = {
          tracker.cancel("a")
          tracker.checkNotStopped("a")
        },
      )
      throw AssertionError("a cancelled request must not be answered")
    } catch (expected: RequestCancelledException) {
      assertEquals(0, server.connections.get())
    } finally {
      deadlines.shutdownNow()
    }
  }

  @Test
  fun `a request that was not canceled is answered through the tracker`() {
    val server = CountingServer().also { servers.add(it.server) }
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("a")
    var started: InternetRequestTracker.Started? = null

    val answer =
      InternetRequests.execute(
        null,
        call(),
        server.url,
        onOpened = { started = tracker.started("a", it) },
        checkNotStopped = { tracker.checkNotStopped("a") },
      )
    tracker.finished("a", started)
    deadlines.shutdownNow()

    assertEquals(200, answer.getInt("status"))
    assertEquals(1, server.connections.get())
  }

  @Test
  fun `every running request is disconnected and every queued one is stopped when all are canceled`() {
    val (connection, _) = mockedConnection()
    val (other, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("running")
    tracker.started("running", connection)
    tracker.queued("waiting")

    tracker.cancelAll()

    verify(connection, timeout(2000)).disconnect()
    try {
      tracker.started("waiting", other)
      throw AssertionError("a queued request must be stopped")
    } catch (expected: RequestCancelledException) {
      verify(other, never()).disconnect()
    } finally {
      deadlines.shutdownNow()
    }
  }

  @Test
  fun `a request that was running when all were canceled does not send afterwards`() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("running")
    tracker.started("running", connection)

    tracker.cancelAll()

    try {
      tracker.checkNotStopped("running")
      throw AssertionError("a request cancelled while running must not send")
    } catch (expected: RequestCancelledException) {
      deadlines.shutdownNow()
    }
  }

  @Test
  fun `a canceled ID that never started is forgotten when its request ends`() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("a")
    tracker.cancel("a")
    try {
      tracker.started("a", connection)
    } catch (expected: RequestCancelledException) {
      tracker.finished("a", null)
    }

    tracker.queued("a")
    tracker.started("a", connection)
    tracker.checkNotStopped("a")

    deadlines.shutdownNow()
  }

  @Test
  fun `a finished request does not remove the tracking of another request with the same ID`() {
    val (first, _) = mockedConnection()
    val (second, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("a")
    val old = tracker.started("a", first)
    tracker.queued("a")
    tracker.started("a", second)

    tracker.finished("a", old)
    tracker.cancel("a")

    verify(second, timeout(2000)).disconnect()
    deadlines.shutdownNow()
  }

  @Test
  fun `a cancel for a request that is over or unknown is forgotten`() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("a")
    tracker.finished("a", null)

    tracker.cancel("a")
    tracker.cancel("never-seen")
    tracker.queued("a")
    tracker.started("a", connection)

    verify(connection, never()).disconnect()
    deadlines.shutdownNow()
  }

  @Test
  fun `a request that runs past its deadline is disconnected`() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines, deadlineMs = 50)

    tracker.queued("a")
    tracker.started("a", connection)

    verify(connection, timeout(2000)).disconnect()
    deadlines.shutdownNow()
  }

  @Test
  fun `a request that ends in time is not disconnected by its deadline`() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines, deadlineMs = 100)

    tracker.queued("a")
    tracker.finished("a", tracker.started("a", connection))
    deadlines.shutdown()
    deadlines.awaitTermination(2, TimeUnit.SECONDS)

    verify(connection, never()).disconnect()
  }

  /** Answers every request with what [respond] builds from the request head, and keeps the heads. */
  private inner class RawServer(private val respond: (List<String>) -> ByteArray) {
    val server = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1")).also { servers.add(it) }
    val heads = java.util.concurrent.CopyOnWriteArrayList<List<String>>()
    val url = URL("http://127.0.0.1:${server.localPort}/start")

    init {
      Thread {
          while (true) {
            val client = try { server.accept() } catch (_: java.io.IOException) { return@Thread }
            client.use {
              val reader = it.getInputStream().bufferedReader()
              val head = generateSequence { reader.readLine() }.takeWhile { line -> line.isNotEmpty() }.toList()
              if (head.isEmpty()) return@use
              heads.add(head)
              try {
                it.getOutputStream().apply {
                  write(respond(head))
                  flush()
                }
              } catch (_: java.io.IOException) {}
            }
          }
        }
        .apply { isDaemon = true }
        .start()
    }
  }

  private fun redirect(status: Int, to: String) =
    "HTTP/1.1 $status Moved\r\nLocation: $to\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray()

  private fun ok(body: String = "ok") =
    "HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray()

  private fun headerNames(head: List<String>) = head.drop(1).map { it.substringBefore(":").lowercase() }

  private fun headersJson(vararg pairs: Pair<String, String>) = JSObject().also { o -> pairs.forEach { o.put(it.first, it.second) } }

  @Test
  fun `the headers of the call are not sent to another origin that a redirect leads to`() {
    val target = RawServer { ok() }
    val origin = RawServer { redirect(302, "http://127.0.0.1:${target.server.localPort}/elsewhere") }

    InternetRequests.execute(null, call(headers = headersJson("X-Mock-Token" to "secret", "X-Other" to "value")), origin.url)

    assertTrue(headerNames(origin.heads.single()).containsAll(listOf("x-mock-token", "x-other")))
    assertEquals(false, headerNames(target.heads.single()).contains("x-mock-token"))
    assertEquals(false, headerNames(target.heads.single()).contains("x-other"))
  }

  @Test
  fun `the target of a redirect is not looked up on the local networks when mobile data does not know it`() {
    val origin = RawServer { redirect(302, "http://nas.fritz.box/x") }
    val mobile = mock(android.net.Network::class.java)
    val manager = mock(ConnectivityManager::class.java)
    `when`(manager.activeNetwork).thenReturn(mobile)
    val connection = mock(HttpURLConnection::class.java)
    `when`(connection.responseCode).thenReturn(200)
    `when`(connection.inputStream).thenReturn(java.io.ByteArrayInputStream(ByteArray(0)))
    `when`(mobile.openConnection(org.mockito.ArgumentMatchers.any(URL::class.java))).thenReturn(connection)

    InternetRequests.execute(manager, call(), origin.url)

    verify(mobile, never()).getAllByName(org.mockito.ArgumentMatchers.anyString())
    verify(mobile).openConnection(org.mockito.ArgumentMatchers.argThat { it.toString() == "http://nas.fritz.box/x" })
  }

  @Test
  fun `the headers of the call are kept on a redirect within the same origin`() {
    lateinit var origin: RawServer
    origin = RawServer { head ->
      if (head.first().contains("/start")) redirect(301, "/next") else ok()
    }

    InternetRequests.execute(null, call(headers = headersJson("X-Mock-Token" to "secret")), origin.url)

    assertEquals(2, origin.heads.size)
    assertTrue(headerNames(origin.heads[1]).contains("x-mock-token"))
  }

  @Test
  fun `a see-other redirect of a POST turns the next request into a GET`() {
    lateinit var origin: RawServer
    origin = RawServer { head -> if (head.first().contains("/start")) redirect(303, "/next") else ok() }

    InternetRequests.execute(null, call(method = "POST"), origin.url)

    assertTrue(origin.heads[0].first().startsWith("POST /start"))
    assertTrue(origin.heads[1].first().startsWith("GET /next"))
  }

  @Test
  fun `a see-other redirect of a HEAD request stays a HEAD request`() {
    lateinit var origin: RawServer
    origin = RawServer { head -> if (head.first().contains("/start")) redirect(303, "/next") else ok() }

    InternetRequests.execute(null, call(method = "HEAD"), origin.url)

    assertTrue(origin.heads[1].first().startsWith("HEAD /next"))
  }

  @Test
  fun `more than five redirects fail the request without a loop`() {
    lateinit var origin: RawServer
    origin = RawServer { redirect(302, "/again") }

    try {
      InternetRequests.execute(null, call(), origin.url)
      throw AssertionError("a redirect loop must fail")
    } catch (expected: java.io.IOException) {
      assertTrue(expected.message!!.startsWith("Too many redirects"))
      assertEquals(InternetRequests.MAX_REDIRECTS + 1, origin.heads.size)
    }
  }

  @Test
  fun `a redirect to another scheme is refused`() {
    val ftp = RawServer { redirect(302, "ftp://127.0.0.1/file") }
    try {
      InternetRequests.execute(null, call(), ftp.url)
      throw AssertionError("a redirect to ftp must be refused")
    } catch (expected: java.io.IOException) {
      assertEquals("Refused a redirect to ftp", expected.message)
    }
  }

  @Test
  fun `a redirect without a location fails`() {
    val origin = RawServer { "HTTP/1.1 302 Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray() }

    try {
      InternetRequests.execute(null, call(), origin.url)
      throw AssertionError("a redirect without a location must fail")
    } catch (expected: java.io.IOException) {
      assertTrue(expected.message!!.contains("has no Location"))
      assertEquals(false, expected.message!!.contains("/start"))
    }
  }

  @Test
  fun `every hop of a redirect is handed to the caller so that a cancel reaches the current connection`() {
    val target = RawServer { ok() }
    val origin = RawServer { redirect(302, "http://127.0.0.1:${target.server.localPort}/x") }
    val seen = mutableListOf<HttpURLConnection>()

    InternetRequests.execute(null, call(), origin.url, onOpened = { seen.add(it) })

    assertEquals(2, seen.size)
  }

  @Test
  fun `a redirect from a public server to the local network is refused`() {
    listOf("http://192.168.1.5/x", "http://c64u/x", "http://[fd00::1]/x", "http://localhost/x", "http://nas.local/x").forEach { target ->
      try {
        InternetRequests.redirectTarget(URL("http://hvsc.example/a"), target)
        throw AssertionError("a redirect to $target must be refused")
      } catch (expected: java.io.IOException) {
        assertEquals("Refused a redirect from http://hvsc.example/... to an address on the local network", expected.message)
      }
    }
  }

  @Test
  fun `a redirect from the local network to anywhere and from a public server to a public one is followed`() {
    assertEquals("http://192.168.1.6/x", InternetRequests.redirectTarget(URL("http://192.168.1.5/a"), "http://192.168.1.6/x").toString())
    assertEquals("http://hvsc.example/x", InternetRequests.redirectTarget(URL("http://192.168.1.5/a"), "http://hvsc.example/x").toString())
    assertEquals("http://mirror.example/x", InternetRequests.redirectTarget(URL("http://hvsc.example/a"), "http://mirror.example/x").toString())
  }

  @Test
  fun `a body beyond the limit fails the request while it is read`() {
    val big = ByteArray(InternetRequests.MAX_RESPONSE_BYTES + 1) { 'a'.code.toByte() }
    val origin = RawServer { "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".toByteArray() + big }

    try {
      InternetRequests.execute(null, call(), origin.url)
      throw AssertionError("an oversized body must fail")
    } catch (expected: ResponseTooLargeException) {
      assertEquals("The response is larger than the limit of 8.0 MiB", expected.message)
    }
  }

  @Test
  fun `a declared length beyond the limit fails before any body is read`() {
    val origin =
      RawServer {
        "HTTP/1.1 200 OK\r\nContent-Length: ${InternetRequests.MAX_RESPONSE_BYTES + 1}\r\nConnection: close\r\n\r\n".toByteArray()
      }

    try {
      InternetRequests.execute(null, call(), origin.url)
      throw AssertionError("a declared oversized body must fail")
    } catch (expected: ResponseTooLargeException) {
      assertEquals("The response is larger than the limit of 8.0 MiB (declared 8.0 MiB)", expected.message)
    }
  }

  @Test
  fun `a head answer that declares an archive length beyond the limit is answered with its headers`() {
    val archiveBytes = 81L * 1024 * 1024
    val origin = RawServer { "HTTP/1.1 200 OK\r\nContent-Length: $archiveBytes\r\nConnection: close\r\n\r\n".toByteArray() }

    val answer = InternetRequests.execute(null, call(method = "HEAD"), origin.url)

    assertEquals(200, answer.getInt("status"))
    assertEquals("", answer.getString("data"))
    assertEquals(archiveBytes.toString(), answer.getJSONObject("headers").getString("Content-Length"))
  }

  @Test
  fun `a head answer after a redirect declares its length without the limit applying`() {
    val archiveBytes = 81L * 1024 * 1024
    val origin =
      RawServer { head ->
        if (head.first().contains("/start")) redirect(302, "/archive")
        else "HTTP/1.1 200 OK\r\nContent-Length: $archiveBytes\r\nConnection: close\r\n\r\n".toByteArray()
      }

    val answer = InternetRequests.execute(null, call(method = "HEAD"), origin.url)

    assertEquals(archiveBytes.toString(), answer.getJSONObject("headers").getString("Content-Length"))
  }

  @Test
  fun `a body exactly at the limit is answered`() {
    val body = "a".repeat(InternetRequests.MAX_RESPONSE_BYTES)
    val origin = RawServer { ok(body) }

    val answer = InternetRequests.execute(null, call(), origin.url)

    assertEquals(InternetRequests.MAX_RESPONSE_BYTES, answer.getString("data")!!.length)
  }

  @Test
  fun `an error page is kept only up to its own small limit`() {
    val page = "e".repeat(InternetRequests.MAX_ERROR_BYTES * 4)
    val origin = RawServer { "HTTP/1.1 500 Oops\r\nContent-Length: ${page.length}\r\nConnection: close\r\n\r\n$page".toByteArray() }

    val answer = InternetRequests.execute(null, call(), origin.url)

    assertEquals(500, answer.getInt("status"))
    assertEquals(InternetRequests.MAX_ERROR_BYTES, answer.getString("data")!!.length)
  }

  @Test
  fun `the cancellation is checked before the connection is made after it and before the answer is returned`() {
    val (connection, url) = mockedConnection()
    val seen = mutableListOf<String>()

    InternetRequests.execute(
      managerOpening(connection, url),
      call(),
      url,
      checkNotStopped = {
        val connected = try { verify(connection).connect(); true } catch (_: AssertionError) { false }
        val answered = try { verify(connection).responseCode; true } catch (_: AssertionError) { false }
        seen.add(if (answered) "answered" else if (connected) "connected" else "not connected")
      },
    )

    assertEquals(listOf("not connected", "connected", "answered"), seen)
  }

  @Test
  fun `a cancel that arrives before the connection is made stops the request without connecting`() {
    val (connection, url) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("a")

    try {
      InternetRequests.execute(
        managerOpening(connection, url),
        call(),
        url,
        onOpened = {
          tracker.started("a", it)
          tracker.cancel("a")
        },
        checkNotStopped = { tracker.checkNotStopped("a") },
      )
      throw AssertionError("a cancelled request must not connect")
    } catch (expected: RequestCancelledException) {
      verify(connection, never()).connect()
    } finally {
      deadlines.shutdownNow()
    }
  }

  @Test
  fun `a cancel that arrives while the body is read is reported as canceled and not as an answer`() {
    val (connection, url) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("a")
    val checks = java.util.concurrent.atomic.AtomicInteger()

    try {
      InternetRequests.execute(
        managerOpening(connection, url),
        call(),
        url,
        onOpened = { tracker.started("a", it) },
        checkNotStopped = {
          if (checks.incrementAndGet() == 3) tracker.cancel("a")
          tracker.checkNotStopped("a")
        },
      )
      throw AssertionError("a request cancelled before it answered must not answer")
    } catch (expected: RequestCancelledException) {
      assertEquals(3, checks.get())
    } finally {
      deadlines.shutdownNow()
    }
  }

  @Test
  fun `a cancel after the connection is made disconnects it and ends the request at the next check`() {
    val (connection, url) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("a")
    val order = org.mockito.Mockito.inOrder(connection)
    val checks = java.util.concurrent.atomic.AtomicInteger()

    try {
      InternetRequests.execute(
        managerOpening(connection, url),
        call(),
        url,
        onOpened = { tracker.started("a", it) },
        checkNotStopped = {
          tracker.checkNotStopped("a")
          if (checks.incrementAndGet() == 2) tracker.cancel("a")
        },
      )
      throw AssertionError("a request cancelled after it connected must end")
    } catch (expected: RequestCancelledException) {
      order.verify(connection).connect()
      order.verify(connection, timeout(2000).atLeastOnce()).disconnect()
    } finally {
      deadlines.shutdownNow()
    }
  }

  @Test
  fun `a cancel does not wait for a disconnect that is slow`() {
    val (slow, _) = mockedConnection()
    val (other, _) = mockedConnection()
    val inDisconnect = java.util.concurrent.CountDownLatch(1)
    val release = java.util.concurrent.CountDownLatch(1)
    org.mockito.Mockito.doAnswer {
        inDisconnect.countDown()
        release.await(5, TimeUnit.SECONDS)
        null
      }
      .`when`(slow)
      .disconnect()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("slow")
    tracker.started("slow", slow)
    val canceller = Thread { tracker.cancel("slow") }.apply { isDaemon = true }
    canceller.start()
    assertTrue(inDisconnect.await(5, TimeUnit.SECONDS))

    val done = java.util.concurrent.CountDownLatch(1)
    Thread {
        tracker.queued("other")
        tracker.started("other", other)
        tracker.checkNotStopped("other")
        tracker.finished("other", null)
        done.countDown()
      }
      .apply { isDaemon = true }
      .start()

    assertTrue("other requests must not wait for a slow disconnect", done.await(2, TimeUnit.SECONDS))
    release.countDown()
    deadlines.shutdownNow()
  }

  @Test
  fun `cancelAll does not wait for a disconnect that is slow`() {
    val (slow, _) = mockedConnection()
    val inDisconnect = java.util.concurrent.CountDownLatch(1)
    val release = java.util.concurrent.CountDownLatch(1)
    org.mockito.Mockito.doAnswer {
        inDisconnect.countDown()
        release.await(5, TimeUnit.SECONDS)
        null
      }
      .`when`(slow)
      .disconnect()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("slow")
    tracker.started("slow", slow)
    Thread { tracker.cancelAll() }.apply { isDaemon = true }.start()
    assertTrue(inDisconnect.await(5, TimeUnit.SECONDS))

    val done = java.util.concurrent.CountDownLatch(1)
    Thread {
        tracker.queued("late")
        done.countDown()
      }
      .apply { isDaemon = true }
      .start()

    assertTrue(done.await(2, TimeUnit.SECONDS))
    release.countDown()
    deadlines.shutdownNow()
  }

  @Test
  fun `the deadline starts when the request is accepted so a waiting request expires before it starts`() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines, deadlineMs = 50)
    tracker.queued("a")
    Thread.sleep(300)

    try {
      tracker.started("a", connection)
      throw AssertionError("an expired request must not start")
    } catch (expected: RequestTimedOutException) {
      verify(connection, never()).connect()
    } finally {
      deadlines.shutdownNow()
    }
  }

  @Test
  fun `a request that expired while running stops at its next check`() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines, deadlineMs = 50)
    tracker.queued("a")
    tracker.started("a", connection)

    verify(connection, timeout(2000)).disconnect()
    try {
      tracker.checkNotStopped("a")
      throw AssertionError("an expired request must not send")
    } catch (expected: RequestTimedOutException) {
      deadlines.shutdownNow()
    }
  }

  @Test
  fun `canceling a waiting request is reported so that its queue entry can be removed`() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("waiting")
    tracker.queued("running")
    tracker.started("running", connection)

    assertEquals(CancelResult.WAITING, tracker.cancel("waiting"))
    assertEquals(CancelResult.RUNNING, tracker.cancel("running"))
    assertEquals(CancelResult.UNKNOWN, tracker.cancel("never-seen"))
    deadlines.shutdownNow()
  }

  @Test
  fun `a request that was stopped fails because it was stopped and not because its socket closed`() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    val socketClosed = java.net.SocketException("Socket closed")
    tracker.queued("cancelled")
    tracker.started("cancelled", connection)
    tracker.cancel("cancelled")
    tracker.queued("untouched")

    assertTrue(tracker.explain("cancelled", socketClosed) is RequestCancelledException)
    assertEquals(socketClosed, tracker.explain("cancelled", socketClosed).cause)
    assertEquals(socketClosed, tracker.explain("untouched", socketClosed))
    assertEquals(socketClosed, tracker.explain(null, socketClosed))
    deadlines.shutdownNow()
  }

  @Test
  fun `a redirect from HTTPS to HTTP is refused and one within HTTPS is followed`() {
    try {
      InternetRequests.redirectTarget(URL("https://hvsc.example/a"), "http://hvsc.example/b")
      throw AssertionError("a downgrade must be refused")
    } catch (expected: java.io.IOException) {
      assertEquals("Refused a redirect from https to http", expected.message)
    }

    assertEquals(URL("https://other.example/b"), InternetRequests.redirectTarget(URL("https://hvsc.example/a"), "https://other.example/b"))
    assertEquals(URL("https://hvsc.example/c/d"), InternetRequests.redirectTarget(URL("https://hvsc.example/c/a"), "d"))
  }

  @Test
  fun `a request that expires while waiting is reported to its owner but a running one is not`() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val expired = java.util.concurrent.CopyOnWriteArrayList<String>()
    val tracker = InternetRequestTracker(deadlines, deadlineMs = 50, onExpiredWhileWaiting = { expired.add(it) })
    tracker.queued("waiting")
    tracker.queued("running")
    tracker.started("running", connection)

    verify(connection, timeout(2000)).disconnect()
    Thread.sleep(200)

    assertEquals(listOf("waiting"), expired.toList())
    deadlines.shutdownNow()
  }

  @Test
  fun `a slow disconnect of one expired request does not delay the deadline of another`() {
    val (slow, _) = mockedConnection()
    val (other, _) = mockedConnection()
    val inDisconnect = java.util.concurrent.CountDownLatch(1)
    val release = java.util.concurrent.CountDownLatch(1)
    org.mockito.Mockito.doAnswer {
        inDisconnect.countDown()
        release.await(5, TimeUnit.SECONDS)
        null
      }
      .`when`(slow)
      .disconnect()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines, deadlineMs = 50)
    tracker.queued("slow")
    tracker.started("slow", slow)
    assertTrue(inDisconnect.await(5, TimeUnit.SECONDS))
    tracker.queued("other")
    tracker.started("other", other)

    verify(other, timeout(2000)).disconnect()
    release.countDown()
    deadlines.shutdownNow()
  }
}
