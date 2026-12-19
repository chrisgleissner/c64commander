/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The ident broadcast of one search and the `GET /v1/info` confirmation of each address that answered it. It owns
 * the connections of those confirmations, so the ordinary probes ending cannot close one that is still being read,
 * and [end] closes every one of them whatever way the search ends.
 */
internal class IdentSearch(
  private val ident: IdentBroadcast,
  private val windowMs: Int,
  private val ports: List<Int>,
  private val scan: ScanHandle?,
  /** The address is asked again on this port only when no probe of this search has answered or will ask it. */
  private val isCovered: (address: String, port: Int) -> Boolean,
  private val confirm: (DeviceDiscoveryPlugin.DiscoveryTarget, ScanHandle) -> DeviceDiscoveryPlugin.ProbeResult,
  private val report: (DiscoveryCandidate) -> Unit,
  private val warn: (String, Throwable?) -> Unit,
) {
  private val connections = ScanHandle()
  private val confirmations = java.util.Collections.synchronizedList(mutableListOf<Future<*>>())
  private var ended = false
  private val answered = AtomicInteger()
  private val pool =
    Executors.newFixedThreadPool(MAX_CONFIRMATIONS) { runnable ->
      Thread(runnable, "device-discovery-hint").apply { isDaemon = true }
    }
  private val thread =
    Thread(
      {
        try {
          ident.find(windowMs, { connections.isCancelled }, ::confirmAnswer)
        } catch (error: Exception) {
          if (!connections.isCancelled) warn("The ident search failed", error)
        }
      },
      "device-discovery-ident-run",
    ).apply { isDaemon = true }

  val asked: Int
    get() = confirmations.size

  val finished: Int
    get() = answered.get()

  fun start() {
    scan?.whenCancelled { end() }
    thread.start()
  }

  /** Waits for the answers and their confirmations until [deadlineNanos]; an interrupt ends the search and is passed on. */
  fun await(deadlineNanos: Long) {
    fun remainingMs() = TimeUnit.NANOSECONDS.toMillis(deadlineNanos - System.nanoTime()).coerceAtLeast(1)
    thread.join(remainingMs())
    synchronized(confirmations) { confirmations.toList() }.forEach { confirmation ->
      if (connections.isCancelled) return
      try {
        confirmation.get(remainingMs(), TimeUnit.MILLISECONDS)
      } catch (interrupted: InterruptedException) {
        confirmation.cancel(true)
        throw interrupted
      } catch (error: Exception) {
        confirmation.cancel(true)
        if (!connections.isCancelled) warn("A probe of an ident answer did not finish", error)
      }
    }
  }

  /** Stops the broadcast, the confirmations and every connection they opened. Safe to call more than once. */
  fun end() {
    ident.cancel()
    synchronized(confirmations) {
      ended = true
      confirmations.forEach { it.cancel(true) }
    }
    pool.shutdownNow()
    connections.cancel()
  }

  private fun confirmAnswer(hint: IdentHint) {
    val open = ports.filter { port -> !isCovered(hint.address, port) }
    if (open.isEmpty()) return
    synchronized(confirmations) {
      if (ended) return
      confirmations.add(
        pool.submit {
          confirmFirstPort(hint, open)?.let(report)
          answered.incrementAndGet()
        },
      )
    }
  }

  private fun confirmFirstPort(hint: IdentHint, open: List<Int>): DiscoveryCandidate? {
    for (port in open) {
      val target = DeviceDiscoveryPlugin.DiscoveryTarget(host = hint.address, port = port, source = SOURCE, network = hint.network)
      confirm(target, connections).candidate?.let { return it }
      if (connections.isCancelled) return null
    }
    return null
  }

  internal companion object {
    const val SOURCE = "ident"
    const val MAX_CONFIRMATIONS = 4
  }
}
