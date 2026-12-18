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
 * by default, which it does when that network has no internet. All calls come from the main thread, which owns
 * every field here. Each call reads a fresh snapshot and moves the binding to what that snapshot asks for.
 */
internal class LocalNetworkBinder<N>(
  private val system: NetworkSystem<N>,
  private val announceBound: (Boolean) -> Unit,
  private val onBindingChanged: () -> Unit,
  private val warn: (String, Throwable?) -> Unit,
) {
  private var c64: Inet4Address? = null
  private var failedFor: N? = null

  /** What the app was last told. It turns true before the system is bound and false after it is released. */
  var announced = false
    private set

  /** The address of the C64 the app is to reach, or null while none is wanted or its address is unknown. */
  fun setC64Address(address: Inet4Address?) {
    c64 = address
    reconcile()
  }

  /** Back in the foreground: a binding that is no longer right is repaired, and a refused bind is tried again. */
  fun onResume() {
    failedFor = null
    reconcile()
  }

  fun release() {
    c64 = null
    reconcile()
  }

  fun reconcile() {
    val snapshot =
      try {
        system.snapshot()
      } catch (error: Exception) {
        warn("Could not read the networks; the binding stays as it is", error)
        return
      }
    val desired = desiredBinding(c64, snapshot)
    if (desired == null) {
      if (snapshot.bound != null && !releaseBinding(snapshot.bound)) return
      failedFor = null
      if (announced) {
        announced = false
        announceBound(false)
      }
      return
    }
    if (failedFor == desired && snapshot.bound != desired) return
    if (!announced) {
      announced = true
      announceBound(true)
    }
    if (snapshot.bound != desired) bindTo(desired)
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
    announced = false
    announceBound(false)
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
    /** Bind only to the local network that holds the C64's address, and only while mobile data is the default. */
    fun <N> desiredBinding(c64: Inet4Address?, snapshot: NetworkSnapshot<N>): N? {
      if (c64 == null || !LocalNetworks.isMobile(snapshot.default)) return null
      return LocalNetworks.candidatesContaining(snapshot.all, c64).firstOrNull()?.network
    }
  }
}
