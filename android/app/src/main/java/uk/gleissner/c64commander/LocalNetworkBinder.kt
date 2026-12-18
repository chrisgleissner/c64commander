/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import java.net.Inet4Address

/** Everything the binder decides from, read in one go so that the order of callbacks cannot matter. */
internal data class NetworkSnapshot<N>(
  val default: NetworkFacts<N>?,
  val all: List<NetworkFacts<N>>,
  val bound: N?,
)

internal interface NetworkSystem<N> {
  fun snapshot(): NetworkSnapshot<N>

  /** Binds the app's own traffic to [network], or releases the binding for null; false when the system refused. */
  fun bind(network: N?): Boolean
}

/**
 * Binds the app's traffic to the local network that contains the C64's address while Android uses mobile data
 * by default. All calls come from the main thread. A host name is looked up on the local networks through
 * [resolve]. A failed lookup is not repeated by network callbacks; [schedule] repeats it after 5 s, 15 s and then
 * every 60 s, until the host or the set of networks changes or the app resumes, which start afresh.
 */
internal class LocalNetworkBinder<N>(
  private val system: NetworkSystem<N>,
  private val onBindingChanged: () -> Unit,
  private val onTargetChanged: (Inet4Address?) -> Unit,
  private val resolve: (host: String, networks: List<N>, deliver: (C64Addresses.Resolution) -> Unit) -> Unit,
  private val schedule: (delayMs: Long, task: () -> Unit) -> () -> Unit,
  private val warn: (String, Throwable?) -> Unit,
) {
  private var host: String? = null
  private var cached: Pair<Set<N>, Inet4Address>? = null
  private var resolvingOn: Set<N>? = null
  private var failedOn: Set<N>? = null
  private var failures = 0
  private var cancelRetry: (() -> Unit)? = null
  private var request = 0
  private var warnedFor: String? = null
  private var target: Inet4Address? = null
  private var failedFor: N? = null

  /** The host or dotted address of the C64 the app is to reach, or null while none is wanted. */
  fun setC64Host(value: String?) {
    val next = value?.trim()?.takeIf { it.isNotEmpty() }
    if (next != host) {
      host = next
      cached = null
      resolvingOn = null
      forgetFailure()
      warnedFor = null
    }
    reconcile()
  }

  /** Back in the foreground: a binding that is no longer right is repaired, and a refused bind is tried again. */
  fun onResume() {
    failedFor = null
    forgetFailure()
    reconcile()
  }

  fun release() = setC64Host(null)

  fun reconcile() {
    val snapshot =
      try {
        system.snapshot()
      } catch (error: Exception) {
        warn("Could not read the networks; the binding stays as it is", error)
        return
      }
    val address = addressOf(snapshot)
    if (address != target) {
      target = address
      onTargetChanged(address)
    }
    val desired = desiredBinding(address, snapshot)
    if (desired == null) {
      if (snapshot.bound != null && !releaseBinding(snapshot.bound)) return
      failedFor = null
      return
    }
    if (failedFor == desired && snapshot.bound != desired) return
    if (snapshot.bound != desired) bindTo(desired)
  }

  private fun addressOf(snapshot: NetworkSnapshot<N>): Inet4Address? {
    val name = host ?: return null
    C64Addresses.literal(name)?.let { return it }
    val networks = LocalNetworks.candidates(snapshot.all).map { it.network }.toSet()
    if (failedOn != null && failedOn != networks) forgetFailure()
    cached?.let { (knownOn, address) ->
      if (knownOn == networks) return address
      cached = null
    }
    if (networks.isEmpty() || resolvingOn == networks || failedOn == networks || !LocalNetworks.isMobile(snapshot.default)) return null
    resolvingOn = networks
    val token = ++request
    resolve(name, networks.toList()) { resolution -> onResolved(token, name, networks, resolution) }
    return null
  }

  private fun onResolved(token: Int, name: String, networks: Set<N>, resolution: C64Addresses.Resolution) {
    if (token != request || name != host) return
    resolvingOn = null
    val address = resolution.address
    if (address != null) {
      forgetFailure()
      cached = networks to address
      reconcile()
      return
    }
    failedOn = networks
    retryLater()
    if (warnedFor == name) return
    warnedFor = name
    warn("Found no IPv4 address for $name on a local network; the app does not bind to one for this C64: " +
      resolution.problems.joinToString("; ").ifEmpty { "no network knows the name" }, null)
  }

  private fun forgetFailure() {
    cancelRetry?.invoke()
    cancelRetry = null
    failedOn = null
    failures = 0
  }

  private fun retryLater() {
    cancelRetry?.invoke()
    val delay = RETRY_DELAYS_MS[minOf(failures, RETRY_DELAYS_MS.size - 1)]
    failures++
    cancelRetry =
      schedule(delay) {
        cancelRetry = null
        failedOn = null
        reconcile()
      }
  }

  private fun bindTo(network: N) {
    val bound =
      try {
        system.bind(network)
      } catch (error: Exception) {
        warn("Binding the app to the local network failed", error)
        false
      }
    if (bound) {
      failedFor = null
      onBindingChanged()
      return
    }
    failedFor = network
    warn("Android refused to bind the app to the local network; traffic stays on the default network", null)
  }

  private fun releaseBinding(bound: N): Boolean {
    val released =
      try {
        system.bind(null)
      } catch (error: Exception) {
        warn("Releasing the binding to $bound failed", error)
        false
      }
    if (released) onBindingChanged() else warn("Could not release the binding to $bound; the app keeps using it", null)
    return released
  }

  companion object {
    private val RETRY_DELAYS_MS = longArrayOf(5_000, 15_000, 60_000)

    /** Bind only to the local network that holds the C64's address, and only while mobile data is the default. */
    fun <N> desiredBinding(c64: Inet4Address?, snapshot: NetworkSnapshot<N>): N? {
      if (c64 == null || !LocalNetworks.isMobile(snapshot.default)) return null
      return LocalNetworks.candidatesContaining(snapshot.all, c64).firstOrNull()?.network
    }
  }
}
