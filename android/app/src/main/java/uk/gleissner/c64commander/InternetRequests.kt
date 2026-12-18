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
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * Knows which internet requests are waiting, running or cancelled, and ends a request that outlives its deadline.
 * A request that JavaScript no longer waits for must not hold a pool thread until the server answers.
 */
internal class InternetRequestTracker(
  private val deadlines: ScheduledExecutorService,
  private val deadlineMs: Long = InternetRequests.MAX_REQUEST_MS,
) {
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
    if (connection != null) connection.disconnect() else if (id in queued) cancelled.add(id)
  }

  /** The request has a connection: it is ended at once when it was cancelled, and otherwise at its deadline. */
  @Synchronized
  fun started(id: String?, connection: HttpURLConnection): ScheduledFuture<*> {
    if (id != null) {
      queued.remove(id)
      running[id] = connection
      if (cancelled.remove(id)) connection.disconnect()
    }
    return deadlines.schedule({ connection.disconnect() }, deadlineMs, TimeUnit.MILLISECONDS)
  }

  @Synchronized
  fun finished(id: String?, deadline: ScheduledFuture<*>?) {
    deadline?.cancel(false)
    if (id == null) return
    queued.remove(id)
    cancelled.remove(id)
    running.remove(id)
  }
}

internal object InternetRequests {
  /** [onOpened] sees the connection before anything is sent, so that it can be ended from another thread. */
  fun execute(manager: ConnectivityManager?, call: PluginCall, url: URL, onOpened: (HttpURLConnection) -> Unit = {}): JSObject {
    val connection = InternetConnections.open(manager, url)
    try {
      onOpened(connection)
      connection.requestMethod = call.getString("method") ?: "GET"
      connection.connectTimeout = cappedTimeout(call.getInt("connectTimeoutMs"))
      connection.readTimeout = cappedTimeout(call.getInt("readTimeoutMs"))
      call.getObject("headers")?.let { headers ->
        headers.keys().forEach { name -> connection.setRequestProperty(name, headers.getString(name)) }
      }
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
