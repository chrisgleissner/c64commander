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

/** What a C64 on one network said when asked who it is: [answered] is whether anything answered, [id] its unique id. */
internal data class C64Identity(val answered: Boolean, val id: String?) {
  companion object {
    val NOT_ANSWERING = C64Identity(false, null)
  }
}

/**
 * Binds the app's traffic to the local network that contains the C64's address while Android uses mobile data
 * by default or has no default. All calls come from the main thread. A host name is looked up on the local
 * networks through [resolve]. An answer is kept for [ANSWER_TTL_MS] and while some local network contains it. A
 * failed lookup or a refused bind is repeated through [schedule] after 5 s, 15 s and then every 60 s; a changed
 * host, set of networks or target and a resume start afresh. [dispose] ends all of it for good.
 *
 * When several local networks contain the C64's address, the app does not guess. If the saved identity is known,
 * a network where [identify] finds that C64 is bound, else the first network whose C64 hides its id (a password
 * protected C64 answers 401 without it). If it is not known, a network is bound when every C64 that answers has
 * the same id or all of them hide it, which is one machine reached over several networks. A network where a
 * different C64 answers is never bound. Otherwise nothing is bound and the check is repeated on the retry
 * schedule, so that no command reaches the wrong machine.
 */
internal class LocalNetworkBinder<N>(
  private val system: NetworkSystem<N>,
  private val onBindingChanged: () -> Unit,
  private val onTargetChanged: (Inet4Address?) -> Unit,
  private val resolve: (host: String, networks: List<N>, deliver: (C64Addresses.Resolution) -> Unit) -> Unit,
  private val schedule: (delayMs: Long, task: () -> Unit) -> () -> Unit,
  private val warn: (String, Throwable?) -> Unit,
  private val identify: (network: N, address: Inet4Address, httpPort: Int, deliver: (C64Identity) -> Unit) -> Unit =
    { _, _, _, deliver -> deliver(C64Identity.NOT_ANSWERING) },
) {
  private var host: String? = null
  private var disposed = false
  private var paused = false
  private var c64HttpPort = C64Identities.DEFAULT_HTTP_PORT
  private var cached: Pair<Set<N>, Inet4Address>? = null
  private var cacheDue = false
  private var answerMayBeStale = false
  private var cancelExpiry: (() -> Unit)? = null
  private var resolvingOn: Set<N>? = null
  private var request = 0
  private val lookupRetry = Retry()
  private var failedOn: Set<N>? = null
  private var warnedFor: String? = null
  private val loggedProblems = mutableSetOf<String>()
  private var target: Inet4Address? = null
  private val bindRetry = Retry()
  private val releaseRetry = Retry()
  private var bindFailedFor: N? = null
  private var answeredOn: N? = null
  private var expectedIdentity: String? = null
  private var verification: Verification<N>? = null

  /** The identities that the networks holding [address] gave; [chosen] is set once all have answered. */
  private class Verification<N>(val address: Inet4Address, val holders: List<N>, val expected: String?) {
    val answers = mutableMapOf<N, C64Identity>()
    var finished = false
    var starting = true
    var chosen: N? = null
  }

  /** Called when a started lookup has ended, with or without an address. */
  var onLookupEnded: (() -> Unit)? = null

  enum class LookupState { PENDING, FOUND, FAILED, NOT_NEEDED }

  /** What the lookup of the current host has come to: still running, an address, no address, or none was needed. */
  fun lookupState(): LookupState =
    when {
      disposed || host == null -> LookupState.NOT_NEEDED
      verification?.finished == false -> LookupState.PENDING
      verification?.finished == true && verification?.chosen == null -> LookupState.FAILED
      bindFailedFor != null -> LookupState.FAILED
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
      cancel = null
      if (paused) return
      val delay = RETRY_DELAYS_MS[minOf(failures, RETRY_DELAYS_MS.size - 1)]
      failures++
      cancel = schedule(delay) {
        cancel = null
        task()
      }
    }

    fun stop() {
      cancel?.invoke()
      cancel = null
    }

    fun forget() {
      stop()
      failures = 0
    }
  }

  /** The host or dotted address of the C64 the app is to reach, or null while none is wanted. */
  fun setC64Host(value: String?, identity: String? = null, httpPort: Int = C64Identities.DEFAULT_HTTP_PORT) {
    val next = value?.trim()?.takeIf { it.isNotEmpty() }
    if (identity != expectedIdentity || httpPort != c64HttpPort) {
      expectedIdentity = identity
      c64HttpPort = httpPort
      verification = null
    }
    if (next != host) {
      host = next
      forgetAnswer()
      verification = null
      resolvingOn = null
      forgetLookupFailure()
      forgetBindFailure()
      warnedFor = null
      loggedProblems.clear()
    }
    reconcile()
  }

  /** Back in the foreground: a binding that is no longer right is repaired, and a failure is tried again. */
  fun onResume() {
    paused = false
    if (cached != null && failedOn != null) cacheDue = true
    forgetBindFailure()
    forgetLookupFailure()
    verification = null
    reconcile()
  }

  /** In the background no retry runs; the failures stay remembered, and a resume starts over. */
  fun onPause() {
    paused = true
    lookupRetry.stop()
    bindRetry.stop()
  }

  /** The link properties of [network] changed, which can change its DNS or its addresses: a running lookup on it is
   * replaced and a kept answer from it is asked again. */
  fun onLinkPropertiesChanged(network: N) {
    val lookingUp = resolvingOn?.contains(network) == true
    if (!lookingUp && (network != answeredOn || cached == null)) return
    if (lookingUp) {
      request++
      resolvingOn = null
      failedOn = null
    }
    answerMayBeStale = true
    cacheDue = true
    reconcile()
  }

  fun release() = setC64Host(null)

  /** Releases the binding and ignores every later call and answer, for the end of the plugin's life. */
  fun dispose() {
    release()
    disposed = true
    releaseRetry.forget()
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
    val desired = chooseNetwork(address, snapshot)
    if (desired == null) {
      forgetBindFailure()
      val bound = snapshot.bound
      if (bound == null) releaseRetry.forget() else if (!releaseBinding(bound)) releaseRetry.later { reconcile() }
      return
    }
    releaseRetry.forget()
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
      if (knownOn == networks && lies(address, snapshot, answeredOn)) {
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

  private fun lies(address: Inet4Address, snapshot: NetworkSnapshot<N>, on: N? = null) =
    LocalNetworks.candidatesContaining(snapshot.all, address).any { on == null || it.network == on }

  private fun onResolved(token: Int, name: String, networks: Set<N>, resolution: C64Addresses.Resolution) {
    if (token != request || name != host) return
    resolvingOn = null
    cacheDue = false
    val answer = resolution.address
    @Suppress("UNCHECKED_CAST")
    val outside = answer != null && readSnapshot()?.let { !lies(answer, it, resolution.answeredOn as? N) } == true
    val usable =
      if (outside) C64Addresses.Resolution(null, resolution.problems + C64Addresses.Problem("all", "answered ${answer?.hostAddress}, which no local network contains"))
      else resolution
    logProblems(name, usable)
    val address = usable.address
    if (address != null) {
      forgetLookupFailure()
      @Suppress("UNCHECKED_CAST")
      answeredOn = usable.answeredOn as? N
      keepAnswer(networks, address)
      reconcile()
      onLookupEnded?.invoke()
      return
    }
    if (outside || answerMayBeStale) forgetAnswer()
    failedOn = networks
    lookupRetry.later {
      failedOn = null
      if (cached != null) cacheDue = true
      reconcile()
    }
    reconcile()
    onLookupEnded?.invoke()
  }

  private fun keepAnswer(networks: Set<N>, address: Inet4Address) {
    cached = networks to address
    answerMayBeStale = false
    cancelExpiry?.invoke()
    cancelExpiry =
      schedule(ANSWER_TTL_MS) {
        cancelExpiry = null
        cacheDue = true
        if (!paused) reconcile()
      }
  }

  private fun forgetAnswer() {
    cached = null
    answeredOn = null
    cacheDue = false
    answerMayBeStale = false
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

  /**
   * One summary line per host, and each distinct problem once with its stack trace, so that a retry every minute
   * does not fill the log and a different failure of a later lookup is still reported. A clean answer starts over.
   */
  private fun logProblems(name: String, resolution: C64Addresses.Resolution) {
    if (resolution.address != null && resolution.problems.isEmpty()) {
      warnedFor = null
      loggedProblems.clear()
      return
    }
    if (warnedFor != name) {
      warnedFor = name
      val outcome = if (resolution.address == null) "found no usable IPv4 address" else "found an address, with problems"
      warn("Looking up $name on the local networks $outcome${if (resolution.problems.isEmpty()) "; no network knows the name" else ""}", null)
    }
    resolution.problems.forEach { problem ->
      val key = "${problem.network}|${problem.error?.javaClass?.name}|${problem.message}"
      if (loggedProblems.add(key)) warn("Looking up $name on network ${problem.network}: ${problem.message}", problem.error)
    }
  }

  /** The network to bind to, or null for none: the one that holds the address, decided by identity if several do. */
  private fun chooseNetwork(address: Inet4Address?, snapshot: NetworkSnapshot<N>): N? {
    if (address == null || !LocalNetworks.needsLocalBinding(snapshot.default)) return null
    val holders = LocalNetworks.candidatesContaining(snapshot.all, address).map { it.network }
    if (holders.size < 2) {
      verification = null
      return holders.firstOrNull()
    }
    val current = verification?.takeIf { it.address == address && it.holders == holders && it.expected == expectedIdentity }
    val checked = current ?: startVerification(address, holders)
    return if (checked.finished) checked.chosen else snapshot.bound?.takeIf { it in holders }
  }

  private fun startVerification(address: Inet4Address, holders: List<N>): Verification<N> {
    val started = Verification(address, holders, expectedIdentity)
    verification = started
    holders.forEach { holder ->
      identify(holder, address, c64HttpPort) { identity -> onIdentified(started, holder, identity) }
    }
    started.starting = false
    return started
  }

  private fun onIdentified(started: Verification<N>, holder: N, identity: C64Identity) {
    if (verification !== started || started.finished) return
    started.answers[holder] = identity
    if (started.answers.size < started.holders.size) return
    started.finished = true
    started.chosen = decide(started)
    if (started.chosen == null) {
      lookupRetry.later {
        verification = null
        reconcile()
      }
    }
    if (started.starting) return
    reconcile()
    onLookupEnded?.invoke()
  }

  private fun decide(started: Verification<N>): N? {
    val answering = started.answers.filterValues { it.answered }
    val expected = started.expected
    val chosen =
      when {
        expected != null ->
          (answering.filterValues { it.id == expected }.keys + answering.filterValues { it.id == null }.keys).firstOrNull()
        answering.values.map { it.id }.toSet().size == 1 -> answering.keys.first()
        else -> null
      }
    val describe = "${started.address.hostAddress} lies on ${started.holders.size} local networks"
    if (chosen == null) {
      val known = if (expected == null) "no saved identity" else "the saved C64 does not answer on any of them"
      warn("$describe and ${answering.size} of them answer ($known), so the app binds to none and asks again", null)
    } else {
      warn("$describe; the app binds to $chosen, where ${if (expected == null) "a C64 answers" else "the saved C64 answers"}", null)
    }
    return chosen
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
  }
}
