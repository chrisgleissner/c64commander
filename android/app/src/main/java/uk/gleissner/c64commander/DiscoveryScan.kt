/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.util.Log
import java.net.HttpURLConnection
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * One scan the app can end from outside. Ending it closes every connection it has open, so a worker that waits
 * for a silent host is freed at once instead of at its own timeout, and wakes the loop that collects answers.
 */
internal class ScanHandle {
  private val cancelledFlag = AtomicBoolean(false)
  private val openConnections = ConcurrentHashMap.newKeySet<HttpURLConnection>()

  private val cancelActions = java.util.concurrent.CopyOnWriteArrayList<() -> Unit>()

  val isCancelled: Boolean
    get() = cancelledFlag.get()

  /** False when the scan is already over: the connection is closed and the caller must not use it. */
  fun track(connection: HttpURLConnection): Boolean {
    openConnections.add(connection)
    if (isCancelled) closeConnection(connection)
    return !isCancelled
  }

  fun untrack(connection: HttpURLConnection) {
    openConnections.remove(connection)
  }

  /** Runs [action] when the scan is cancelled, at once if it already was. */
  fun whenCancelled(action: () -> Unit) {
    cancelActions.add(action)
    if (isCancelled) action()
  }

  fun cancel() {
    if (!cancelledFlag.compareAndSet(false, true)) return
    closeOpen()
    cancelActions.forEach { it() }
  }

  /** Closes whatever is open now, as a run that ended does; the scan itself may go on with another run. */
  fun closeOpen() {
    openConnections.forEach { closeConnection(it) }
  }

  companion object {
    fun closeConnection(connection: HttpURLConnection) {
      try {
        connection.disconnect()
      } catch (error: Exception) {
        Log.d("DeviceDiscoveryScan", "Closing a discovery connection failed: ${error::class.java.simpleName}")
      }
    }
  }
}

/** Hands out every first attempt before any retry, each group in the order it was added. */
internal class ProbeScheduler {
  private val firstAttempts = ArrayDeque<DeviceDiscoveryPlugin.DiscoveryTarget>()
  private val retries = ArrayDeque<DeviceDiscoveryPlugin.DiscoveryTarget>()

  @Synchronized
  fun addFirstAttempt(target: DeviceDiscoveryPlugin.DiscoveryTarget) = firstAttempts.addLast(target)

  @Synchronized
  fun addRetry(target: DeviceDiscoveryPlugin.DiscoveryTarget) = retries.addLast(target)

  @Synchronized
  fun next(): ScheduledProbe? =
    firstAttempts.removeFirstOrNull()?.let { ScheduledProbe(it, attempt = 0) }
      ?: retries.removeFirstOrNull()?.let { ScheduledProbe(it, attempt = 1) }

  internal data class ScheduledProbe(val target: DeviceDiscoveryPlugin.DiscoveryTarget, val attempt: Int)
}

/** What a finished search reports about itself; the candidates are the answer, the counts are diagnostics. */
internal data class ProbeRun(
  val candidates: List<DiscoveryCandidate>,
  /** Targets whose first attempt finished before the search ended. */
  val completedTargets: Int,
  val plannedTargets: Int,
  val cancelled: Boolean,
  /** A sweep that ended before every address it planned had answered or timed out: "none found" is not its verdict. */
  val incomplete: Boolean = false,
)
