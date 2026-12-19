/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Handler
import android.os.Looper
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.IOException
import java.net.Inet4Address
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/** Tells the status reader that the binding changed, since a binding change raises no network callback. */
internal object NetworkBindingEvents {
  private val listeners = CopyOnWriteArraySet<() -> Unit>()

  fun subscribe(listener: () -> Unit) {
    listeners.add(listener)
  }

  fun unsubscribe(listener: () -> Unit) {
    listeners.remove(listener)
  }

  fun fire() = listeners.forEach { it() }
}

internal class AndroidNetworkSystem(private val manager: ConnectivityManager) : NetworkSystem<Network> {
  override fun snapshot() =
    NetworkSnapshot(
      default = LocalNetworks.readDefault(manager),
      all = LocalNetworks.readAll(manager),
      bound = manager.boundNetworkForProcess,
    )

  override fun bind(network: Network?) = manager.bindProcessToNetwork(network)
}

/** The address of the C64 that the binder works with, so that the network status can name that C64's network. */
internal object C64Target {
  @Volatile var address: Inet4Address? = null
}

@CapacitorPlugin(name = "NetworkRouting")
class NetworkRoutingPlugin : Plugin() {
  private val logTag = "NetworkRoutingPlugin"
  private val mainHandler by lazy { Handler(Looper.getMainLooper()) }
  internal var requests: ExecutorService =
    ThreadPoolExecutor(
      INTERNET_REQUEST_THREADS,
      INTERNET_REQUEST_THREADS,
      0L,
      TimeUnit.MILLISECONDS,
      LinkedBlockingQueue(INTERNET_REQUEST_QUEUE),
      daemonThreads("NetworkRoutingRequest"),
    )
  private class Waiting(val task: Runnable, val call: PluginCall)

  private val waitingRequests = ConcurrentHashMap<String, Waiting>()
  private val lookupsInFlight = ConcurrentHashMap.newKeySet<Network>()
  private var manager: ConnectivityManager? = null
  private var binder: LocalNetworkBinder<Network>? = null
  /** One lookup at a time and one more behind it: a lookup that a newer one replaced is dropped, not run. */
  internal var resolver: ExecutorService =
    ThreadPoolExecutor(
      1,
      1,
      0L,
      TimeUnit.MILLISECONDS,
      LinkedBlockingQueue(1),
      daemonThreads("NetworkRoutingResolver"),
      ThreadPoolExecutor.DiscardOldestPolicy(),
    )
  internal var cancellableDns = CancellableDns.supported
  internal var lookups: ExecutorService =
    ThreadPoolExecutor(
      LOOKUP_THREADS,
      LOOKUP_THREADS,
      0L,
      TimeUnit.MILLISECONDS,
      LinkedBlockingQueue(LOOKUP_QUEUE),
      daemonThreads("NetworkRoutingLookup"),
    )
  /** The identity checks of two networks run beside each other and never take a thread of the name lookups. */
  internal var identities: ExecutorService =
    ThreadPoolExecutor(
      IDENTITY_THREADS,
      IDENTITY_THREADS,
      0L,
      TimeUnit.MILLISECONDS,
      LinkedBlockingQueue(IDENTITY_QUEUE),
      daemonThreads("NetworkRoutingIdentity"),
    )
  internal var lookupTimeoutMs = LOOKUP_TIMEOUT_MS
  internal val deadlines = Executors.newSingleThreadScheduledExecutor(daemonThreads("NetworkRoutingDeadline"))
  internal var tracker = InternetRequestTracker(deadlines, onExpiredWhileWaiting = ::expireWaiting)
  private val anonymousRequests = AtomicInteger()
  private var callbacks: List<ConnectivityManager.NetworkCallback> = emptyList()
  private val reconcile = Runnable { binder?.reconcile() }
  @Volatile private var destroyed = false
  private val settling = mutableListOf<Pair<PluginCall, Runnable>>()

  override fun load() {
    super.load()
    val connectivity = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    manager = connectivity
    binder =
      LocalNetworkBinder(
        system = AndroidNetworkSystem(connectivity),
        onBindingChanged = { NetworkBindingEvents.fire() },
        onTargetChanged = { address ->
          C64Target.address = address
          NetworkBindingEvents.fire()
        },
        resolve = ::resolveOnLocalNetworks,
        schedule = ::scheduleOnMainThread,
        warn = { message, error -> AppLogger.warn(context, logTag, message, "NetworkRoutingPlugin", error) },
        identify = ::identifyOnNetwork,
      )
    binder?.onLookupEnded = ::answerSettledCalls
    registerCallbacks(connectivity)
  }

  private fun scheduleReconcile() {
    mainHandler.removeCallbacks(reconcile)
    mainHandler.post(reconcile)
  }

  private fun newCallback() =
    object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) = scheduleReconcile()

      override fun onLost(network: Network) = scheduleReconcile()

      override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = scheduleReconcile()

      override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
        mainHandler.post { binder?.onLinkPropertiesChanged(network) }
        scheduleReconcile()
      }
    }

  // The default-network callback is there because a change of default raises no callback of its own on the
  // networks involved when only Android's choice between them changes.
  private fun registerCallbacks(connectivity: ConnectivityManager) {
    val all = newCallback()
    val default = newCallback()
    try {
      connectivity.registerNetworkCallback(NetworkRequest.Builder().build(), all)
      callbacks = listOf(all)
      connectivity.registerDefaultNetworkCallback(default)
      callbacks = listOf(all, default)
    } catch (error: Exception) {
      AppLogger.warn(
        context,
        logTag,
        "Failed to register for network changes; the app binds to the local network only when it resumes",
        "NetworkRoutingPlugin",
        error,
      )
    }
  }

  override fun handleOnResume() {
    super.handleOnResume()
    mainHandler.post { binder?.onResume() }
  }

  override fun handleOnPause() {
    super.handleOnPause()
    mainHandler.post { binder?.onPause() }
  }

  override fun handleOnDestroy() {
    callbacks.forEach { callback ->
      try {
        manager?.unregisterNetworkCallback(callback)
      } catch (error: Exception) {
        AppLogger.warn(context, logTag, "Failed to unregister a network callback", "NetworkRoutingPlugin", error)
      }
    }
    callbacks = emptyList()
    destroyed = true
    answerSettlingCalls()
    binder?.dispose()
    binder = null
    C64Target.address = null
    tracker.cancelAll()
    requests.shutdown()
    resolver.shutdown()
    lookups.shutdown()
    identities.shutdown()
    deadlines.shutdown()
    super.handleOnDestroy()
  }

  /**
   * `settleWithinMs` makes the call wait until the lookup of the host has ended, so that a probe that follows
   * goes over the network that resolved the name. The answer says what the lookup came to, and a call that
   * still waits when the time is up is answered as pending.
   */
  @PluginMethod
  fun setC64Wanted(call: PluginCall) {
    val host = call.getString("host")?.trim().orEmpty()
    val wanted = (call.getBoolean("wanted") ?: false) && host.isNotEmpty()
    val settleWithinMs = (call.getInt("settleWithinMs") ?: 0).coerceIn(0, MAX_SETTLE_MS)
    val identity = call.getString("identity")?.trim()?.takeIf { it.isNotEmpty() }
    val httpPort = call.getInt("httpPort")?.takeIf { it in 1..65_535 } ?: C64Identities.DEFAULT_HTTP_PORT
    mainHandler.post {
      answerSettlingCalls()
      binder?.setC64Host(if (wanted) host else null, identity, httpPort)
      if (settleWithinMs > 0 && wanted) settleOrWait(call, settleWithinMs) else call.resolve()
    }
  }

  private fun settleOrWait(call: PluginCall, settleWithinMs: Int) {
    var state = binder?.lookupState() ?: LocalNetworkBinder.LookupState.NOT_NEEDED
    if (state == LocalNetworkBinder.LookupState.FAILED) {
      binder?.onResume()
      state = binder?.lookupState() ?: state
    }
    if (state != LocalNetworkBinder.LookupState.PENDING) {
      call.resolve(settledAnswer())
      return
    }
    val timeout = Runnable { answerSettlingCalls() }
    settling.add(call to timeout)
    mainHandler.postDelayed(timeout, settleWithinMs.toLong())
  }

  private fun answerSettledCalls() {
    if (binder?.lookupState() != LocalNetworkBinder.LookupState.PENDING) answerSettlingCalls()
  }

  private fun answerSettlingCalls() {
    val answered = settling.toList()
    settling.clear()
    answered.forEach { (call, timeout) ->
      mainHandler.removeCallbacks(timeout)
      call.resolve(settledAnswer())
    }
  }

  private fun settledAnswer(): JSObject {
    val state = binder?.lookupState() ?: LocalNetworkBinder.LookupState.NOT_NEEDED
    return JSObject().put("state", state.name.lowercase().replace('_', '-')).put("address", C64Target.address?.hostAddress)
  }

  private fun scheduleOnMainThread(delayMs: Long, task: () -> Unit): () -> Unit {
    val runnable = Runnable { task() }
    mainHandler.postDelayed(runnable, delayMs)
    return { mainHandler.removeCallbacks(runnable) }
  }

  /** Asks every local network for [host]; [deliver] runs on the main thread exactly once, also when nothing could start. */
  private fun resolveOnLocalNetworks(host: String, networks: List<Network>, deliver: (C64Addresses.Resolution) -> Unit) {
    val delivered = AtomicBoolean(false)
    val deliverOnce = { resolution: C64Addresses.Resolution ->
      if (delivered.compareAndSet(false, true)) mainHandler.post { deliver(resolution) }
    }
    val perNetwork = networks.map(::lookupOn)
    try {
      resolver.execute {
        try {
          deliverOnce(C64Addresses.resolve(host, perNetwork, lookups, lookupTimeoutMs))
        } catch (error: Exception) {
          AppLogger.warn(context, logTag, "Looking up the C64 failed", "NetworkRoutingPlugin", LogRedaction.error(error))
          deliverOnce(C64Addresses.Resolution(null, listOf(C64Addresses.Problem("all", "the lookup failed: $error", error))))
        }
      }
    } catch (error: RejectedExecutionException) {
      deliverOnce(C64Addresses.Resolution(null, listOf(C64Addresses.Problem("all", "the lookup could not start", error))))
    }
  }

  /**
   * One network's DNS. From API 29 the query is cancelled when the lookup is abandoned. Before that, `getAllByName`
   * cannot be cancelled, so an earlier call that still waits on the same network is not joined by another, and a
   * queue that is full rejects the lookup.
   */
  private fun lookupOn(network: Network): C64Addresses.NetworkLookup {
    val subnets = manager?.let { LocalNetworks.read(it, network) }?.subnets.orEmpty()
    return C64Addresses.NetworkLookup(
      label = network.toString(),
      accepts = { address -> subnets.any { it.contains(address) } },
      network = network,
    ) { name ->
      if (cancellableDns) {
        CancellableDns.lookup(network, name)
      } else {
        if (!lookupsInFlight.add(network)) throw IOException("an earlier lookup on this network has not finished")
        try {
          network.getAllByName(name).toList()
        } finally {
          lookupsInFlight.remove(network)
        }
      }
    }
  }

  /** Asks the C64 at [address] on [network] for `/v1/info`; [deliver] runs on the main thread exactly once. */
  private fun identifyOnNetwork(network: Network, address: Inet4Address, httpPort: Int, deliver: (C64Identity) -> Unit) {
    val delivered = AtomicBoolean(false)
    val deliverOnce = { identity: C64Identity ->
      if (delivered.compareAndSet(false, true)) mainHandler.post { deliver(identity) }
    }
    try {
      identities.execute {
        deliverOnce(
          try {
            C64Identities.read(network, address, httpPort)
          } catch (error: Exception) {
            AppLogger.warn(context, logTag, "Asking ${address.hostAddress} on $network who it is failed", "NetworkRoutingPlugin", error)
            C64Identity.NOT_ANSWERING
          },
        )
      }
    } catch (error: RejectedExecutionException) {
      AppLogger.warn(context, logTag, "Asking ${address.hostAddress} on $network who it is could not start", "NetworkRoutingPlugin", error)
      deliverOnce(C64Identity.NOT_ANSWERING)
    }
  }

  @PluginMethod
  fun internetRequest(call: PluginCall) {
    val url = call.getString("url")
    if (url.isNullOrBlank()) {
      call.reject("An internet request needs a url")
      return
    }
    val id = call.getString("requestId") ?: "native-${anonymousRequests.incrementAndGet()}"
    val task = Runnable {
      waitingRequests.remove(id)
      runInternetRequest(call, url, id)
    }
    try {
      tracker.queued(id)
      waitingRequests[id] = Waiting(task, call)
      requests.execute(task)
    } catch (error: RejectedExecutionException) {
      waitingRequests.remove(id)
      tracker.finished(id, null)
      val reason = if (destroyed) "the app is shutting down" else "too many internet requests are waiting"
      call.reject("Internet request failed: $reason", error)
    }
  }

  private fun runInternetRequest(call: PluginCall, url: String, id: String?) {
    var started: InternetRequestTracker.Started? = null
    try {
      call.resolve(
        InternetRequests.execute(
          manager,
          call,
          URL(url),
          onOpened = { started = tracker.started(id, it) },
          checkNotStopped = { tracker.checkNotStopped(id) },
        ),
      )
    } catch (error: RequestCancelledException) {
      AppLogger.info(context, logTag, "Internet request to ${LogRedaction.url(url)} was cancelled", "NetworkRoutingPlugin")
      call.reject("Internet request failed: ${error.message}", error)
    } catch (failure: Exception) {
      val explained = tracker.explain(id, failure)
      val redacted = LogRedaction.error(explained)
      AppLogger.warn(context, logTag, "Internet request to ${LogRedaction.url(url)} failed", "NetworkRoutingPlugin", redacted)
      call.reject("Internet request failed: ${LogRedaction.text(explained.message)}", redacted)
    } finally {
      tracker.finished(id, started)
    }
  }

  /** Ends a request that JavaScript no longer waits for, so that it does not hold a pool thread or a queue place. */
  @PluginMethod
  fun cancelInternetRequest(call: PluginCall) {
    val id = call.getString("requestId")
    if (id != null && tracker.cancel(id) == CancelResult.WAITING) removeWaiting(id)
    call.resolve()
  }

  internal fun expireWaiting(id: String) = removeWaiting(id, RequestTimedOutException(id))

  private fun removeWaiting(id: String, reason: IOException = RequestCancelledException(id)) {
    val waiting = waitingRequests[id] ?: return
    if ((requests as? ThreadPoolExecutor)?.remove(waiting.task) != true) return
    waitingRequests.remove(id)
    tracker.finished(id, null)
    waiting.call.reject("Internet request failed: ${reason.message}")
  }

  companion object {
    private const val INTERNET_REQUEST_THREADS = 4
    private const val INTERNET_REQUEST_QUEUE = 64
    private const val LOOKUP_THREADS = 2
    private const val LOOKUP_QUEUE = 4
    private const val IDENTITY_THREADS = 2
    private const val IDENTITY_QUEUE = 4
    private const val LOOKUP_TIMEOUT_MS = 3_000L
    private const val MAX_SETTLE_MS = 10_000

    private fun daemonThreads(name: String) = ThreadFactory { task -> Thread(task, name).apply { isDaemon = true } }
  }
}
