/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.net.ConnectivityManager
import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** The request was cancelled by its caller or by the end of the plugin, before the server answered. */
internal class RequestCancelledException(id: String?) : IOException("Internet request ${id ?: ""} was cancelled")

/** The request outlived its deadline, which starts when the call is accepted and so includes the wait in the queue. */
internal class RequestTimedOutException(id: String?) : IOException("Internet request ${id ?: ""} timed out")

/** What happened to a request that [InternetRequestTracker.cancel] was asked about. */
internal enum class CancelResult { UNKNOWN, WAITING, RUNNING }

/**
 * Knows which internet requests are waiting, running, cancelled or expired. A request that JavaScript no longer
 * waits for must not hold a pool thread until the server answers. The deadline starts in [queued], and a
 * request that is cancelled or expired stops at its next check, or at once when it is running: connections are
 * disconnected after the state is updated and outside the lock, so that a slow disconnect holds up nobody.
 */
internal class InternetRequestTracker(
  private val deadlines: ScheduledExecutorService,
  private val deadlineMs: Long = InternetRequests.MAX_REQUEST_MS,
) {
  /** The connection of a request that [started] accepted. */
  class Started(val connection: HttpURLConnection)

  private enum class Stop { CANCELLED, EXPIRED }

  private val queued = mutableSetOf<String>()
  private val stopped = mutableMapOf<String, Stop>()
  private val running = mutableMapOf<String, HttpURLConnection>()
  private val deadlineOf = mutableMapOf<String, ScheduledFuture<*>>()

  /** Accepts a request and starts its deadline; throws [RejectedExecutionException] when the scheduler is down. */
  fun queued(id: String?) {
    if (id == null) return
    val deadline = deadlines.schedule({ expire(id) }, deadlineMs, TimeUnit.MILLISECONDS)
    synchronized(this) {
      queued.add(id)
      deadlineOf.put(id, deadline)?.cancel(false)
    }
  }

  private fun expire(id: String) = stop(id, Stop.EXPIRED)

  fun cancel(id: String): CancelResult {
    val waiting = synchronized(this) { id in queued }
    val connection = stop(id, Stop.CANCELLED)
    return if (connection != null) CancelResult.RUNNING else if (waiting) CancelResult.WAITING else CancelResult.UNKNOWN
  }

  private fun stop(id: String, reason: Stop): HttpURLConnection? {
    val connection =
      synchronized(this) {
        if (id !in queued && id !in running) return null
        stopped.putIfAbsent(id, reason)
        running[id]
      }
    connection?.disconnect()
    return connection
  }

  /** Ends every request: running ones are disconnected, waiting ones stop when they start. */
  fun cancelAll() {
    val connections =
      synchronized(this) {
        (queued + running.keys).forEach { stopped.putIfAbsent(it, Stop.CANCELLED) }
        running.values.toList()
      }
    connections.forEach { it.disconnect() }
  }

  /** Throws when the request was stopped while it waited or on an earlier redirect; otherwise it runs. */
  fun started(id: String?, connection: HttpURLConnection): Started {
    if (id != null) {
      synchronized(this) {
        throwIfStopped(id)
        queued.remove(id)
        running[id] = connection
      }
    }
    return Started(connection)
  }

  /** Throws when the request was stopped after it started and before it sent anything. */
  fun beforeSend(id: String?) {
    if (id != null) synchronized(this) { throwIfStopped(id) }
  }

  private fun throwIfStopped(id: String) {
    when (stopped[id]) {
      Stop.CANCELLED -> throw RequestCancelledException(id)
      Stop.EXPIRED -> throw RequestTimedOutException(id)
      null -> Unit
    }
  }

  /** The failure to report for [error]: a request that was stopped failed because it was stopped, not because its socket closed. */
  @Synchronized
  fun explain(id: String?, error: Exception): Exception =
    when (if (id == null) null else stopped[id]) {
      Stop.CANCELLED -> RequestCancelledException(id).also { it.initCause(error) }
      Stop.EXPIRED -> RequestTimedOutException(id).also { it.initCause(error) }
      null -> error
    }

  /** Forgets the request. Another request that reuses the id and has its own connection is left alone. */
  @Synchronized
  fun finished(id: String?, started: Started?) {
    if (id == null) return
    if (started != null && running[id] !== started.connection) return
    deadlineOf.remove(id)?.cancel(false)
    queued.remove(id)
    running.remove(id)
    stopped.remove(id)
  }
}

internal object InternetRequests {
  private val REDIRECTS = setOf(301, 302, 303, 307, 308)

  /**
   * [onOpened] sees every connection before it is used, and [beforeSend] runs once the connection is made and
   * before anything is sent, so that a cancellation that arrives at any point either stops the request there or
   * finds a connection that can be disconnected. Redirects are followed here, up to [MAX_REDIRECTS]: the headers
   * of the call go only to the origin that was asked, and a redirect to another scheme than http or https, or from
   * https to http, is refused. A body longer than [MAX_RESPONSE_BYTES] fails the request.
   */
  fun execute(
    manager: ConnectivityManager?,
    call: PluginCall,
    url: URL,
    onOpened: (HttpURLConnection) -> Unit = {},
    beforeSend: () -> Unit = {},
  ): JSObject {
    var current = url
    var method = call.getString("method") ?: "GET"
    repeat(MAX_REDIRECTS + 1) {
      val connection = InternetConnections.open(manager, current)
      try {
        onOpened(connection)
        connection.instanceFollowRedirects = false
        connection.requestMethod = method
        connection.connectTimeout = cappedTimeout(call.getInt("connectTimeoutMs"))
        connection.readTimeout = cappedTimeout(call.getInt("readTimeoutMs"))
        if (sameOrigin(url, current)) {
          call.getObject("headers")?.let { headers ->
            headers.keys().forEach { name -> connection.setRequestProperty(name, headers.getString(name)) }
          }
        }
        connection.connect()
        beforeSend()
        val status = connection.responseCode
        if (status in REDIRECTS) {
          current = redirectTarget(current, connection.getHeaderField("Location"))
          if (status == HttpURLConnection.HTTP_SEE_OTHER && method != "HEAD") method = "GET"
          return@repeat
        }
        return answer(call, connection, status)
      } finally {
        connection.disconnect()
      }
    }
    throw IOException("Too many redirects from ${LogRedaction.url(url.toString())}")
  }

  private fun answer(call: PluginCall, connection: HttpURLConnection, status: Int): JSObject {
    val failed = status >= HttpURLConnection.HTTP_BAD_REQUEST
    val limit = if (failed) MAX_ERROR_BYTES else MAX_RESPONSE_BYTES
    val declared = connection.contentLengthLong
    if (!failed && declared > limit) throw ResponseTooLargeException(declared, limit)
    val body = readLimited(if (failed) connection.errorStream else connection.inputStream, limit, truncate = failed)
    val data =
      if (call.getString("responseType") == "arraybuffer") Base64.encodeToString(body, Base64.NO_WRAP)
      else String(body, Charsets.UTF_8)
    val headers = JSObject()
    connection.headerFields.forEach { (name, values) -> if (name != null) headers.put(name, values.joinToString(", ")) }
    return JSObject().put("status", status).put("headers", headers).put("data", data)
  }

  internal fun redirectTarget(from: URL, location: String?): URL {
    if (location.isNullOrBlank()) throw IOException("A redirect from ${LogRedaction.url(from.toString())} has no Location")
    val next = URL(from, location)
    if (next.protocol != "http" && next.protocol != "https") {
      throw IOException("Refused a redirect to ${next.protocol}")
    }
    if (from.protocol == "https" && next.protocol == "http") throw IOException("Refused a redirect from https to http")
    return next
  }

  private fun sameOrigin(a: URL, b: URL) =
    a.protocol == b.protocol && a.host.equals(b.host, ignoreCase = true) && portOf(a) == portOf(b)

  private fun portOf(url: URL) = if (url.port >= 0) url.port else url.defaultPort

  private fun cappedTimeout(requested: Int?) = (requested ?: DEFAULT_TIMEOUT_MS).coerceIn(1, MAX_TIMEOUT_MS)

  /** Reads at most [limit] bytes; one more byte fails the request unless [truncate] keeps what was read. */
  private fun readLimited(stream: InputStream?, limit: Int, truncate: Boolean): ByteArray {
    if (stream == null) return ByteArray(0)
    stream.use { input ->
      val output = ByteArrayOutputStream()
      val buffer = ByteArray(BUFFER_BYTES)
      while (true) {
        val read = input.read(buffer)
        if (read < 0) break
        if (output.size() + read > limit) {
          if (truncate) {
            output.write(buffer, 0, limit - output.size())
            break
          }
          throw ResponseTooLargeException(null, limit)
        }
        output.write(buffer, 0, read)
      }
      return output.toByteArray()
    }
  }

  private const val DEFAULT_TIMEOUT_MS = 30_000
  private const val MAX_TIMEOUT_MS = 60_000
  private const val BUFFER_BYTES = 16 * 1024

  /** The longest an internet request may take altogether, from the moment it is accepted. */
  const val MAX_REQUEST_MS = 600_000L

  const val MAX_REDIRECTS = 5

  /** The largest success body, as text or base64, that crosses the bridge: the STIL file is 3.7 MB. */
  const val MAX_RESPONSE_BYTES = 8 * 1024 * 1024

  /** An error page is read for its text only. */
  const val MAX_ERROR_BYTES = 64 * 1024
}

internal class ResponseTooLargeException(declared: Long?, limit: Int) :
  IOException("The response is larger than the limit of $limit bytes" + (declared?.let { " (declared $it)" } ?: ""))
