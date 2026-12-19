/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.net.Network
import java.io.IOException
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.URL
import org.json.JSONException
import org.json.JSONObject

/** Asks a C64 who it is, over one chosen network, so that two C64s at the same address on two networks can be told apart. */
internal object C64Identities {
  const val DEFAULT_HTTP_PORT = 80
  private const val CONNECT_TIMEOUT_MS = 1_000
  private const val READ_TIMEOUT_MS = 500
  const val DEADLINE_MS = 3_000L
  private const val MAX_BYTES = 16 * 1024

  /**
   * Any HTTP answer means a machine answered; its unique id is in the body of a successful `/v1/info`. The whole
   * exchange ends after [DEADLINE_MS] plus at most one read timeout, however slowly the body arrives.
   */
  fun read(network: Network, address: Inet4Address, httpPort: Int = DEFAULT_HTTP_PORT, deadlineMs: Long = DEADLINE_MS): C64Identity {
    val deadline = System.nanoTime() + deadlineMs * 1_000_000
    val connection = network.openConnection(URL("http://${address.hostAddress}${if (httpPort == DEFAULT_HTTP_PORT) "" else ":$httpPort"}/v1/info")) as HttpURLConnection
    try {
      connection.connectTimeout = CONNECT_TIMEOUT_MS
      connection.readTimeout = READ_TIMEOUT_MS
      connection.instanceFollowRedirects = false
      val status = connection.responseCode
      if (status != HttpURLConnection.HTTP_OK) return C64Identity(true, null)
      val body =
        connection.inputStream.use { stream ->
          val buffer = ByteArray(MAX_BYTES)
          var length = 0
          while (length < MAX_BYTES) {
            if (System.nanoTime() > deadline) throw IOException("The answer of ${address.hostAddress} to /v1/info took longer than $deadlineMs ms")
            val read = stream.read(buffer, length, MAX_BYTES - length)
            if (read < 0) break
            length += read
          }
          String(buffer, 0, length, Charsets.UTF_8)
        }
      return C64Identity(true, uniqueIdOf(body, address))
    } finally {
      connection.disconnect()
    }
  }

  private fun uniqueIdOf(body: String, address: Inet4Address): String? =
    try {
      JSONObject(body).optString("unique_id").trim().takeIf { it.isNotEmpty() }
    } catch (error: JSONException) {
      throw IOException("The answer of ${address.hostAddress} to /v1/info is not JSON", error)
    }
}
