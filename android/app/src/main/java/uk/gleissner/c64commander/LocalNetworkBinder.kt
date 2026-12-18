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
 * by default or has no default. All calls come from the main thread. A host name is looked up on the local
 * networks through [resolve]. An answer is kept for [ANSWER_TTL_MS] and while some local network contains it. A
 * failed lookup or a refused bind is repeated through [schedule] after 5 s, 15 s and then every 60 s; a changed
 * host, set of networks or target and a resume start afresh. [dispose] ends all of it for good.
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
  private var disposed = false
  private var cached: Pair<Set<N>, Inet4Address>? = null
  private var cacheDue = false
  private var cancelExpiry: (() -> Unit)? = null
  private var resolvingOn: Set<N>? = null
  private var request = 0
  private val lookupRetry = Retry()
  private var failedOn: Set<N>? = null
  private var warnedFor: String? = null
  private var warnedAmbiguity: Pair<Inet4Address, Set<N>>? = null
  private var target: Inet4Address? = null
  private val bindRetry = Retry()
  private var bindFailedFor: N? = null

  /** Called when a started lookup has ended, with or without an address. */
  var onLookupEnded: (() -> Unit)? = null

  enum class LookupState { PENDING, FOUND, FAILED, NOT_NEEDED }

  /** What the lookup of the current host has come to: still running, an address, no address, or none was needed. */
  fun lookupState(): LookupState =
    when {
      disposed || host == null -> LookupState.NOT_NEEDED
      target != null -> LookupState.FOUND
      resolvingOn != null -> LookupState.PENDING
      failedOn != null -> LookupState.FAILED
      else -> LookupState.NOT_NEEDED
    }

  /** One timer that repeats a failed step after a growing delay; at most one is pending. */
  private inner class Retry {
    private var cancel: (() -> Unit)? = null
    private var failures = 0

    fun later(task: () -> Unit) {
      cancel?.invoke()
      val delay = RETRY_DELAYS_MS[minOf(failures, RETRY_DELAYS_MS.size - 1)]
      failures++
      cancel = schedule(delay) {
        cancel = null
        task()
      }
    }

    fun forget() {
      cancel?.invoke()
      cancel = null
      failures = 0
    }
  }

  /** The host or dotted address of the C64 the app is to reach, or null while none is wanted. */
  fun setC64Host(value: String?) {
    if (disposed) return
    val next = value?.trim()?.takeIf { it.isNotEmpty() }
    if (next != host) {
      host = next
      forgetAnswer()
      resolvingOn = null
      forgetLookupFailure()
      forgetBindFailure()
      warnedFor = null
    }
    reconcile()
  }

  /** Back in the foreground: a binding that is no longer right is repaired, and a failure is tried again. */
  fun onResume() {
    if (disposed) return
    forgetBindFailure()
    forgetLookupFailure()
    reconcile()
  }

  fun release() = setC64Host(null)

  /** Releases the binding and ignores every later call and answer, for the end of the plugin's life. */
  fun dispose() {
    release()
    disposed = true
    cancelExpiry?.invoke()
    cancelExpiry = null
    lookupRetry.forget()
    bindRetry.forget()
  }

  fun reconcile() {
    if (disposed) return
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
      forgetBindFailure()
      if (snapshot.bound != null) releaseBinding(snapshot.bound)
      return
    }
    if (bindFailedFor != null && bindFailedFor != desired) forgetBindFailure()
    warnWhenAmbiguous(address, snapshot)
    if (snapshot.bound == desired) {
      forgetBindFailure()
      return
    }
    if (bindFailedFor == desired) return
    bindTo(desired)
  }

  private fun addressOf(snapshot: NetworkSnapshot<N>): Inet4Address? {
    val name = host ?: return null
    C64Addresses.literal(name)?.let { return it }
    val networks = LocalNetworks.candidates(snapshot.all).map { it.network }.toSet()
    if (failedOn != null && failedOn != networks) forgetLookupFailure()
    cached?.let { (knownOn, address) ->
      if (knownOn == networks && lies(address, snapshot)) {
        if (cacheDue && resolvingOn == null) startLookup(name, networks)
        return address
      }
      forgetAnswer()
    }
    if (networks.isEmpty() || resolvingOn == networks || failedOn == networks || !LocalNetworks.needsLocalBinding(snapshot.default)) return null
    startLookup(name, networks)
    return null
  }

  private fun startLookup(name: String, networks: Set<N>) {
    resolvingOn = networks
    val token = ++request
    resolve(name, networks.toList()) { resolution -> onResolved(token, name, networks, resolution) }
  }

  private fun lies(address: Inet4Address, snapshot: NetworkSnapshot<N>) =
    LocalNetworks.candidatesContaining(snapshot.all, address).isNotEmpty()

  private fun onResolved(token: Int, name: String, networks: Set<N>, resolution: C64Addresses.Resolution) {
    if (disposed || token != request || name != host) return
    resolvingOn = null
    cacheDue = false
    val answer = resolution.address
    val outside = answer != null && readSnapshot()?.let { !lies(answer, it) } == true
    val usable =
      if (outside) C64Addresses.Resolution(null, resolution.problems + C64Addresses.Problem("all", "answered ${answer?.hostAddress}, which no local network contains"))
      else resolution
    logProblems(name, usable)
    val address = usable.address
    if (address != null) {
      forgetLookupFailure()
      keepAnswer(networks, address)
      reconcile()
      onLookupEnded?.invoke()
      return
    }
    forgetAnswer()
    failedOn = networks
    lookupRetry.later {
      failedOn = null
      reconcile()
    }
    reconcile()
    onLookupEnded?.invoke()
  }

  private fun keepAnswer(networks: Set<N>, address: Inet4Address) {
    cached = networks to address
    cancelExpiry?.invoke()
    cancelExpiry =
      schedule(ANSWER_TTL_MS) {
        cancelExpiry = null
        cacheDue = true
        reconcile()
      }
  }

  private fun forgetAnswer() {
    cached = null
    cacheDue = false
    cancelExpiry?.invoke()
    cancelExpiry = null
  }

  private fun forgetLookupFailure() {
    lookupRetry.forget()
    failedOn = null
  }

  private fun forgetBindFailure() {
    bindRetry.forget()
    bindFailedFor = null
  }

  private fun readSnapshot(): NetworkSnapshot<N>? =
    try {
      system.snapshot()
    } catch (error: Exception) {
      warn("Could not read the networks", error)
      null
    }

  private fun logProblems(name: String, resolution: C64Addresses.Resolution) {
    if (warnedFor == name || (resolution.address != null && resolution.problems.isEmpty())) return
    warnedFor = name
    val outcome = if (resolution.address == null) "found no usable IPv4 address" else "found an address, with problems"
    warn("Looking up $name on the local networks $outcome${if (resolution.problems.isEmpty()) "; no network knows the name" else ""}", null)
    resolution.problems.forEach { problem ->
      warn("Looking up $name on network ${problem.network}: ${problem.message}", problem.error)
    }
  }

  private fun warnWhenAmbiguous(address: Inet4Address?, snapshot: NetworkSnapshot<N>) {
    if (address == null) return
    val holders = LocalNetworks.candidatesContaining(snapshot.all, address)
    if (holders.size < 2) {
      warnedAmbiguity = null
      return
    }
    val key = address to holders.map { it.network }.toSet()
    if (warnedAmbiguity == key) return
    warnedAmbiguity = key
    warn(
      "${holders.size} local networks contain ${address.hostAddress}; the app binds to the first, " +
        "${holders.first().network}, which cannot be told apart from the others by address",
      null,
    )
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
      forgetBindFailure()
      onBindingChanged()
      return
    }
    bindFailedFor = network
    warn("Android refused to bind the app to the local network; it is tried again", null)
    readSnapshot()?.bound?.takeIf { it != network }?.let { releaseBinding(it) }
    bindRetry.later {
      bindFailedFor = null
      reconcile()
    }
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
    const val ANSWER_TTL_MS = 300_000L

    /** Bind only to the local network that holds the C64's address, and only while mobile data is the default. */
    fun <N> desiredBinding(c64: Inet4Address?, snapshot: NetworkSnapshot<N>): N? {
      if (c64 == null || !LocalNetworks.needsLocalBinding(snapshot.default)) return null
      return LocalNetworks.candidatesContaining(snapshot.all, c64).firstOrNull()?.network
    }
  }
}
