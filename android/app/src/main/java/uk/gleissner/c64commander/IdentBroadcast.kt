/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.net.Network
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONException
import org.json.JSONObject

/**
 * A network the phone is on, with the address a directed broadcast to all its hosts goes to. [network] is the Android
 * network that carries it; Android routes a socket by that, not by its source address.
 */
internal data class IdentNetwork(
  val name: String,
  val address: Inet4Address,
  val prefixLength: Int,
  val network: Network? = null,
) {
  private val mask: Long
    get() = if (prefixLength == 0) 0L else (0xFFFFFFFFL shl (32 - prefixLength)) and 0xFFFFFFFFL

  val broadcast: Inet4Address
    get() {
      val value = LanScanPlan.ipv4ToLong(address) or (mask.inv() and 0xFFFFFFFFL)
      return InetAddress.getByAddress(ByteArray(4) { index -> (value shr (24 - 8 * index)).toByte() }) as Inet4Address
    }

  fun contains(other: Inet4Address): Boolean =
    (LanScanPlan.ipv4ToLong(other) and mask) == (LanScanPlan.ipv4ToLong(address) and mask)
}

internal class IdentDatagram(val from: InetAddress, val payload: ByteArray, val truncated: Boolean)

/** One UDP socket bound to a network, so the broadcast leaves through that network and no other. */
internal interface IdentSocket : java.io.Closeable {
  fun send(payload: ByteArray, to: Inet4Address, port: Int)

  /** Waits up to [timeoutMs] for one datagram; null when none came. */
  fun receive(timeoutMs: Int): IdentDatagram?
}

internal class UdpIdentSocket(network: IdentNetwork, newSocket: () -> DatagramSocket = { DatagramSocket(null) }) :
  IdentSocket {
  private val socket = newSocket()

  init {
    try {
      network.network?.bindSocket(socket)
      socket.broadcast = true
      socket.bind(InetSocketAddress(network.address, 0))
    } catch (error: Exception) {
      socket.close()
      throw java.io.IOException("Could not bind the ident socket to ${network.name}", error)
    }
  }

  private val buffer = ByteArray(RECEIVE_BUFFER_BYTES)

  override fun send(payload: ByteArray, to: Inet4Address, port: Int) {
    socket.send(DatagramPacket(payload, payload.size, to, port))
  }

  override fun receive(timeoutMs: Int): IdentDatagram? {
    socket.soTimeout = timeoutMs.coerceAtLeast(1)
    val packet = DatagramPacket(buffer, buffer.size)
    return try {
      socket.receive(packet)
      IdentDatagram(packet.address, packet.data.copyOf(packet.length), truncated = packet.length >= buffer.size)
    } catch (timeout: SocketTimeoutException) {
      null
    }
  }

  override fun close() = socket.close()

  companion object {
    const val RECEIVE_BUFFER_BYTES = 1024
  }
}

/**
 * A device that answered an ident broadcast. Only a hint: the address still has to answer `GET /v1/info`, over the
 * [network] the answer came from.
 */
internal data class IdentHint(val address: String, val hostname: String?, val product: String?, val network: Network?)

/**
 * Asks the Ultimates of a network to announce themselves with one UDP broadcast to port 64, which the firmware
 * answers when its ident service is on. It sends no packet to any single address, so a network is asked once and
 * not swept. The answer carries the request's token, which ties it to this search.
 */
internal class IdentBroadcast(
  private val networks: () -> List<IdentNetwork>,
  private val openSocket: (IdentNetwork) -> IdentSocket = { UdpIdentSocket(it) },
  private val newToken: () -> String = { randomToken() },
  private val warn: (String, Throwable?) -> Unit,
) {
  /**
   * Broadcasts up to [PACKETS] times over [windowMs] on every network and calls [onHint] for each valid answer,
   * once per address. Returns when the window ends or [isCancelled] turns true.
   */
  fun find(windowMs: Int, isCancelled: () -> Boolean, onHint: (IdentHint) -> Unit) {
    val token = newToken()
    ignoredAnswers.set(0)
    cancelledByCaller.set(false)
    val threads =
      networks().map { network ->
        Thread({ askNetworkGuarded(network, token, windowMs, isCancelled, onHint) }, "device-discovery-ident").apply {
          isDaemon = true
          start()
        }
      }
    threads.forEach { it.join(windowMs.toLong() + JOIN_GRACE_MS) }
    val ignored = ignoredAnswers.get()
    if (ignored > 1) warn("Ignored $ignored ident answers that were not JSON", null)
  }

  /** Closes every socket now, so a worker waiting for an answer ends at once instead of at the end of its window. */
  fun cancel() {
    cancelledByCaller.set(true)
    openSockets.forEach { socket ->
      try {
        socket.close()
      } catch (error: Exception) {
        warn("Closing an ident socket failed", error)
      }
    }
  }

  private val ignoredAnswers = AtomicInteger()
  private val cancelledByCaller = AtomicBoolean(false)
  private val openSockets = ConcurrentHashMap.newKeySet<IdentSocket>()

  /** The first answer that is not JSON is logged with its cause; the rest are counted and summed up at the end. */
  private fun logIgnoredAnswer(from: Inet4Address, error: JSONException) {
    if (ignoredAnswers.getAndIncrement() == 0) {
      warn("Ignored an ident answer from ${from.hostAddress} that is not JSON", error)
    }
  }

  /**
   * An exception that leaves a thread's body reaches Android's uncaught-exception handler and ends the app, so
   * nothing a network does, such as a receive that fails when Wi-Fi drops, may leave this one.
   */
  private fun askNetworkGuarded(
    network: IdentNetwork,
    token: String,
    windowMs: Int,
    isCancelled: () -> Boolean,
    onHint: (IdentHint) -> Unit,
  ) {
    try {
      askNetwork(network, token, windowMs, isCancelled, onHint)
    } catch (error: Exception) {
      if (isCancelled() || cancelledByCaller.get()) return
      warn("The ident search on ${network.name} failed; the network is skipped", error)
    }
  }

  private fun askNetwork(
    network: IdentNetwork,
    token: String,
    windowMs: Int,
    isCancelled: () -> Boolean,
    onHint: (IdentHint) -> Unit,
  ) {
    val socket =
      try {
        openSocket(network)
      } catch (error: Exception) {
        warn("Could not open an ident socket on ${network.name}; the network is skipped", error)
        return
      }
    openSockets.add(socket)
    try {
      socket.use { talk(network, token, windowMs, isCancelled, onHint, it) }
    } finally {
      openSockets.remove(socket)
    }
  }

  private fun talk(
    network: IdentNetwork,
    token: String,
    windowMs: Int,
    isCancelled: () -> Boolean,
    onHint: (IdentHint) -> Unit,
    socket: IdentSocket,
  ) {
    val request = "json$token".toByteArray(StandardCharsets.US_ASCII)
    val seen = ConcurrentHashMap.newKeySet<String>()
    val startedAt = System.nanoTime()
    val interval = windowMs / PACKETS
    var sent = 0
    while (!isCancelled() && !cancelledByCaller.get()) {
      val elapsedMs = ((System.nanoTime() - startedAt) / NANOS_PER_MS).toInt()
      if (elapsedMs >= windowMs) break
      if (sent < PACKETS && elapsedMs >= sent * interval) {
        try {
          socket.send(request, network.broadcast, IDENT_PORT)
        } catch (error: Exception) {
          warn("The ident broadcast failed on ${network.name}; the network is skipped", error)
          return
        }
        sent += 1
      }
      val nextSendAt = if (sent < PACKETS) sent * interval else windowMs
      val waitMs = minOf(nextSendAt, windowMs) - elapsedMs
      val datagram = socket.receive(waitMs.coerceIn(1, RECEIVE_SLICE_MS))
      if (datagram != null && seen.size < MAX_ANSWERS) {
        answerToHint(network, token, datagram)?.takeIf { seen.add(it.address) }?.let(onHint)
      }
    }
  }

  /** Null for every answer that is not a well-formed answer to this request from a host of this network, naming its product as the firmware does. */
  internal fun answerToHint(network: IdentNetwork, token: String, datagram: IdentDatagram): IdentHint? {
    val from = datagram.from as? Inet4Address ?: return null
    if (datagram.truncated || !from.isSiteLocalAddress || !network.contains(from) || from == network.address) return null
    val json =
      try {
        JSONObject(String(datagram.payload, StandardCharsets.UTF_8))
      } catch (error: JSONException) {
        logIgnoredAnswer(from, error)
        return null
      }
    if (json.optString("your_string") != token) return null
    return IdentHint(
      address = from.hostAddress ?: return null,
      hostname = json.optString("hostname").trim().ifEmpty { null },
      product = (json.opt("product") as? String)?.trim()?.ifEmpty { null } ?: return null,
      network = network.network,
    )
  }

  companion object {
    const val IDENT_PORT = 64
    const val PACKETS = 3
    const val IDENT_WINDOW_MS = 1_500
    const val MAX_ANSWERS = 32
    private const val RECEIVE_SLICE_MS = 100
    private const val JOIN_GRACE_MS = 500L
    private const val NANOS_PER_MS = 1_000_000L
    const val TOKEN_BYTES = 16

    fun randomToken(): String {
      val bytes = ByteArray(TOKEN_BYTES)
      SecureRandom().nextBytes(bytes)
      return bytes.joinToString("") { "%02x".format(it) }
    }
  }
}
