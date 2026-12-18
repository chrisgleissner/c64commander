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
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.net.Inet4Address
import java.net.URL
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadFactory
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
  internal var requests: ExecutorService = Executors.newFixedThreadPool(INTERNET_REQUEST_THREADS)
  private var manager: ConnectivityManager? = null
  private var binder: LocalNetworkBinder<Network>? = null
  internal var resolver: ExecutorService = Executors.newSingleThreadExecutor(daemonThreads("NetworkRoutingResolver"))
  internal var lookups: ExecutorService = Executors.newFixedThreadPool(LOOKUP_THREADS, daemonThreads("NetworkRoutingLookup"))
  internal var lookupTimeoutMs = LOOKUP_TIMEOUT_MS
  internal val deadlines = Executors.newSingleThreadScheduledExecutor(daemonThreads("NetworkRoutingDeadline"))
  internal var tracker = InternetRequestTracker(deadlines)
  private val anonymousRequests = AtomicInteger()
  private var callbacks: List<ConnectivityManager.NetworkCallback> = emptyList()
  private val reconcile = Runnable { binder?.reconcile() }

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
      )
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

      override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) = scheduleReconcile()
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

  override fun handleOnDestroy() {
    callbacks.forEach { callback ->
      try {
        manager?.unregisterNetworkCallback(callback)
      } catch (error: Exception) {
        AppLogger.warn(context, logTag, "Failed to unregister a network callback", "NetworkRoutingPlugin", error)
      }
    }
    callbacks = emptyList()
    mainHandler.removeCallbacks(reconcile)
    binder?.release()
    C64Target.address = null
    tracker.cancelAll()
    requests.shutdown()
    resolver.shutdown()
    lookups.shutdown()
    deadlines.shutdown()
    super.handleOnDestroy()
  }

  @PluginMethod
  fun setC64Wanted(call: PluginCall) {
    val host = call.getString("host")?.trim().orEmpty()
    val wanted = (call.getBoolean("wanted") ?: false) && host.isNotEmpty()
    mainHandler.post {
      binder?.setC64Host(if (wanted) host else null)
      call.resolve()
    }
  }

  private fun scheduleOnMainThread(delayMs: Long, task: () -> Unit): () -> Unit {
    val runnable = Runnable { task() }
    mainHandler.postDelayed(runnable, delayMs)
    return { mainHandler.removeCallbacks(runnable) }
  }

  private fun resolveOnLocalNetworks(host: String, networks: List<Network>, deliver: (C64Addresses.Resolution) -> Unit) {
    val perNetwork = networks.map { network -> { name: String -> network.getAllByName(name).toList() } }
    try {
      resolver.execute {
        val resolution = C64Addresses.resolve(host, perNetwork, lookups, lookupTimeoutMs)
        mainHandler.post { deliver(resolution) }
      }
    } catch (error: RejectedExecutionException) {
      AppLogger.warn(context, logTag, "Could not start looking up $host", "NetworkRoutingPlugin", error)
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
    tracker.queued(id)
    try {
      requests.execute { runInternetRequest(call, url, id) }
    } catch (error: RejectedExecutionException) {
      tracker.finished(id, null)
      call.reject("Internet request failed: the app is shutting down", error)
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
          beforeSend = { tracker.beforeSend(id) },
        ),
      )
    } catch (error: RequestCancelledException) {
      AppLogger.info(context, logTag, "Internet request to $url was cancelled", "NetworkRoutingPlugin")
      call.reject("Internet request failed: ${error.message}", error)
    } catch (error: Exception) {
      AppLogger.warn(context, logTag, "Internet request to $url failed", "NetworkRoutingPlugin", error)
      call.reject("Internet request failed: ${error.message}", error)
    } finally {
      tracker.finished(id, started)
    }
  }

  /** Ends a request that JavaScript no longer waits for, so that it does not hold a pool thread. */
  @PluginMethod
  fun cancelInternetRequest(call: PluginCall) {
    call.getString("requestId")?.let(tracker::cancel)
    call.resolve()
  }

  companion object {
    private const val INTERNET_REQUEST_THREADS = 4
    private const val LOOKUP_THREADS = 2
    private const val LOOKUP_TIMEOUT_MS = 3_000L

    private fun daemonThreads(name: String) = ThreadFactory { task -> Thread(task, name).apply { isDaemon = true } }
  }
}
