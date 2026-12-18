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
  fun aTextAnswerCarriesTheStatusTheHeadersAndTheBodyAsText() {
    val url = serve("200 OK", listOf("Content-Type: text/html", "X-Mirror: a", "X-Mirror: b"), "<html>é</html>".toByteArray())

    val answer = InternetRequests.execute(null, call(), url)

    assertEquals(200, answer.getInt("status"))
    assertEquals("<html>é</html>", answer.getString("data"))
    assertEquals("text/html", answer.getJSObject("headers")!!.getString("Content-Type"))
    assertEquals("a, b", answer.getJSObject("headers")!!.getString("X-Mirror"))
    assertEquals("GET /index HTTP/1.1", received.first())
  }

  @Test
  fun anArraybufferAnswerCarriesTheBodyAsBase64() {
    val bytes = byteArrayOf(0, 1, 2, -1, -2)
    val url = serve("200 OK", emptyList(), bytes)

    val answer = InternetRequests.execute(null, call(responseType = "arraybuffer"), url)

    assertEquals(Base64.encodeToString(bytes, Base64.NO_WRAP), answer.getString("data"))
  }

  @Test
  fun anErrorStatusIsAnAnswerWithTheBodyOfTheErrorStream() {
    val url = serve("404 Not Found", emptyList(), "no such page".toByteArray())

    val answer = InternetRequests.execute(null, call(), url)

    assertEquals(404, answer.getInt("status"))
    assertEquals("no such page", answer.getString("data"))
  }

  @Test
  fun theMethodAndTheHeadersOfTheCallAreSent() {
    val url = serve("200 OK", emptyList(), ByteArray(0))
    val headers = JSObject().put("Accept", "text/html").put("X-Test", "1")

    InternetRequests.execute(null, call(method = "HEAD", headers = headers), url)

    assertEquals("HEAD /index HTTP/1.1", received.first())
    assertTrue(received.any { it.equals("Accept: text/html", ignoreCase = true) })
    assertTrue(received.any { it.equals("X-Test: 1", ignoreCase = true) })
  }

  @Test
  fun theConnectionIsOpenedThroughTheDefaultNetworkWhileTheAppIsBoundAndTimeoutsComeFromTheCall() {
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
  fun theConnectionIsClosedWhenReadingTheAnswerFails() {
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
  fun aTimeoutAboveTheLimitOrBelowOneMillisecondIsBroughtIntoRange() {
    val (connection, url) = mockedConnection()

    InternetRequests.execute(managerOpening(connection, url), call(connectTimeoutMs = 3_600_000, readTimeoutMs = 0), url)

    verify(connection).connectTimeout = 60_000
    verify(connection).readTimeout = 1
  }

  @Test
  fun theConnectionIsHandedToTheCallerBeforeAnythingIsSent() {
    val (connection, url) = mockedConnection()
    val seen = mutableListOf<HttpURLConnection>()

    InternetRequests.execute(managerOpening(connection, url), call(), url, onOpened = { seen.add(it) })

    assertEquals(listOf(connection), seen)
  }

  @Test
  fun aRunningRequestIsDisconnectedWhenItIsCancelled() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("a")
    val deadline = tracker.started("a", connection)

    tracker.cancel("a")

    verify(connection).disconnect()
    tracker.finished("a", deadline)
    deadlines.shutdownNow()
  }

  /** Counts the connections that reach it and answers each with 200. */
  private class CountingServer {
    val server = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
    val connections = AtomicInteger()
    val url = URL("http://127.0.0.1:${server.localPort}/index")

    init {
      Thread {
          while (true) {
            val client = try { server.accept() } catch (_: java.io.IOException) { return@Thread }
            connections.incrementAndGet()
            client.use {
              it.getInputStream().bufferedReader().readLine()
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
  fun aRequestCancelledWhileItWaitedNeverReachesTheServer() {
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
  fun aRequestCancelledAfterItStartedButBeforeItSendsNeverReachesTheServer() {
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
        beforeSend = {
          tracker.cancel("a")
          tracker.beforeSend("a")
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
  fun aRequestThatWasNotCancelledIsAnsweredThroughTheTracker() {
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
        beforeSend = { tracker.beforeSend("a") },
      )
    tracker.finished("a", started)
    deadlines.shutdownNow()

    assertEquals(200, answer.getInt("status"))
    assertEquals(1, server.connections.get())
  }

  @Test
  fun everyRunningRequestIsDisconnectedAndEveryQueuedOneIsStoppedWhenAllAreCancelled() {
    val (connection, _) = mockedConnection()
    val (other, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("running")
    tracker.started("running", connection)
    tracker.queued("waiting")

    tracker.cancelAll()

    verify(connection).disconnect()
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
  fun aRequestThatWasRunningWhenAllWereCancelledDoesNotSendAfterwards() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("running")
    tracker.started("running", connection)

    tracker.cancelAll()

    try {
      tracker.beforeSend("running")
      throw AssertionError("a request cancelled while running must not send")
    } catch (expected: RequestCancelledException) {
      deadlines.shutdownNow()
    }
  }

  @Test
  fun aCancelledIdThatNeverStartedIsForgottenWhenItsRequestEnds() {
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
    tracker.beforeSend("a")

    deadlines.shutdownNow()
  }

  @Test
  fun aFinishedRequestDoesNotRemoveTheTrackingOfAnotherRequestWithTheSameId() {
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

    verify(second).disconnect()
    deadlines.shutdownNow()
  }

  @Test
  fun aCancelForARequestThatIsOverOrUnknownIsForgotten() {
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
  fun aRequestThatRunsPastItsDeadlineIsDisconnected() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines, deadlineMs = 50)

    tracker.started("a", connection)

    verify(connection, timeout(2000)).disconnect()
    deadlines.shutdownNow()
  }

  @Test
  fun aRequestThatEndsInTimeIsNotDisconnectedByItsDeadline() {
    val (connection, _) = mockedConnection()
    val deadlines = Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines, deadlineMs = 100)

    tracker.finished("a", tracker.started("a", connection))
    deadlines.shutdown()
    deadlines.awaitTermination(2, TimeUnit.SECONDS)

    verify(connection, never()).disconnect()
  }
}
