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
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** The request was cancelled before it had sent anything. */
internal class RequestCancelledException(id: String?) : IOException("Internet request ${id ?: ""} was cancelled")

/**
 * Knows which internet requests are waiting, running or cancelled, and ends a request that outlives its deadline.
 * A request that JavaScript no longer waits for must not hold a pool thread until the server answers.
 * Disconnecting a connection that has not connected yet does nothing, so a cancelled request is stopped by
 * [started] and [beforeSend] throwing, and a running one by disconnecting.
 */
internal class InternetRequestTracker(
  private val deadlines: ScheduledExecutorService,
  private val deadlineMs: Long = InternetRequests.MAX_REQUEST_MS,
) {
  /** The connection and the deadline of a request that [started] accepted. */
  class Started(val connection: HttpURLConnection, val deadline: ScheduledFuture<*>)

  private val queued = mutableSetOf<String>()
  private val cancelled = mutableSetOf<String>()
  private val running = mutableMapOf<String, HttpURLConnection>()

  @Synchronized
  fun queued(id: String?) {
    if (id != null) queued.add(id)
  }

  @Synchronized
  fun cancel(id: String) {
    val connection = running[id]
    if (connection != null) {
      cancelled.add(id)
      connection.disconnect()
    } else if (id in queued) {
      cancelled.add(id)
    }
  }

  /** Ends every request: running ones are disconnected, queued ones are stopped when they start. */
  @Synchronized
  fun cancelAll() {
    cancelled.addAll(queued)
    cancelled.addAll(running.keys)
    running.values.forEach { it.disconnect() }
  }

  /** Throws when the request was cancelled while it waited; otherwise the request runs and is ended at its deadline. */
  @Synchronized
  fun started(id: String?, connection: HttpURLConnection): Started {
    if (id != null) {
      if (id in cancelled) throw RequestCancelledException(id)
      queued.remove(id)
      running[id] = connection
    }
    return Started(connection, deadlines.schedule({ connection.disconnect() }, deadlineMs, TimeUnit.MILLISECONDS))
  }

  /** Throws when the request was cancelled after it started and before it sent anything. */
  @Synchronized
  fun beforeSend(id: String?) {
    if (id != null && id in cancelled) throw RequestCancelledException(id)
  }

  /** Forgets the request. Another request that reuses the id and has its own connection is left alone. */
  @Synchronized
  fun finished(id: String?, started: Started?) {
    started?.deadline?.cancel(false)
    if (id == null) return
    if (started == null) {
      queued.remove(id)
      cancelled.remove(id)
    } else if (running[id] === started.connection) {
      running.remove(id)
      cancelled.remove(id)
    }
  }
}

internal object InternetRequests {
  /** [onOpened] sees the connection and [beforeSend] runs once the request is set up, so that both can stop it. */
  fun execute(
    manager: ConnectivityManager?,
    call: PluginCall,
    url: URL,
    onOpened: (HttpURLConnection) -> Unit = {},
    beforeSend: () -> Unit = {},
  ): JSObject {
    val connection = InternetConnections.open(manager, url)
    try {
      onOpened(connection)
      connection.requestMethod = call.getString("method") ?: "GET"
      connection.connectTimeout = cappedTimeout(call.getInt("connectTimeoutMs"))
      connection.readTimeout = cappedTimeout(call.getInt("readTimeoutMs"))
      call.getObject("headers")?.let { headers ->
        headers.keys().forEach { name -> connection.setRequestProperty(name, headers.getString(name)) }
      }
      beforeSend()
      val status = connection.responseCode
      val body = readAll(if (status >= HttpURLConnection.HTTP_BAD_REQUEST) connection.errorStream else connection.inputStream)
      val data =
        if (call.getString("responseType") == "arraybuffer") Base64.encodeToString(body, Base64.NO_WRAP)
        else String(body, Charsets.UTF_8)
      val headers = JSObject()
      connection.headerFields.forEach { (name, values) -> if (name != null) headers.put(name, values.joinToString(", ")) }
      return JSObject().put("status", status).put("headers", headers).put("data", data)
    } finally {
      connection.disconnect()
    }
  }

  private fun cappedTimeout(requested: Int?) = (requested ?: DEFAULT_TIMEOUT_MS).coerceIn(1, MAX_TIMEOUT_MS)

  private fun readAll(stream: InputStream?): ByteArray {
    if (stream == null) return ByteArray(0)
    stream.use { input ->
      val output = ByteArrayOutputStream()
      input.copyTo(output)
      return output.toByteArray()
    }
  }

  private const val DEFAULT_TIMEOUT_MS = 30_000
  private const val MAX_TIMEOUT_MS = 60_000

  /** The longest an internet request may take altogether, whatever its timeouts say. */
  const val MAX_REQUEST_MS = 600_000L
}
