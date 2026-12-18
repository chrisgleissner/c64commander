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
import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URL
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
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

@CapacitorPlugin(name = "NetworkRouting")
class NetworkRoutingPlugin : Plugin() {
  private val logTag = "NetworkRoutingPlugin"
  private val mainHandler by lazy { Handler(Looper.getMainLooper()) }
  internal var requests: ExecutorService = Executors.newFixedThreadPool(INTERNET_REQUEST_THREADS)
  private var manager: ConnectivityManager? = null
  private var binder: LocalNetworkBinder<Network>? = null
  private val c64Request = AtomicInteger()
  private var callbacks: List<ConnectivityManager.NetworkCallback> = emptyList()
  private val reconcile = Runnable { binder?.reconcile() }

  override fun load() {
    super.load()
    val connectivity = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    manager = connectivity
    binder =
      LocalNetworkBinder(
        system = AndroidNetworkSystem(connectivity),
        announceBound = { bound -> notifyListeners(ROUTING_EVENT, JSObject().put("bound", bound)) },
        onBindingChanged = { NetworkBindingEvents.fire() },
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
    requests.shutdown()
    super.handleOnDestroy()
  }

  @PluginMethod
  fun setC64Wanted(call: PluginCall) {
    val request = c64Request.incrementAndGet()
    val host = call.getString("host")?.trim().orEmpty()
    val wanted = (call.getBoolean("wanted") ?: false) && host.isNotEmpty()
    requests.execute {
      val address = if (wanted) C64Addresses.resolve(host, localLookups(), ::warnAbout) else null
      mainHandler.post {
        if (c64Request.get() == request) binder?.setC64Address(address)
        call.resolve()
      }
    }
  }

  private fun warnAbout(message: String, error: Throwable?) =
    AppLogger.warn(context, logTag, message, "NetworkRoutingPlugin", error)

  private fun localLookups(): List<(String) -> List<InetAddress>> {
    val connectivity = manager ?: return emptyList()
    return LocalNetworks.candidates(LocalNetworks.readAll(connectivity)).map { facts ->
      { name: String -> facts.network.getAllByName(name).toList() }
    }
  }

  @PluginMethod
  fun getRouting(call: PluginCall) {
    mainHandler.post { call.resolve(JSObject().put("bound", binder?.announced == true)) }
  }

  @PluginMethod
  fun internetRequest(call: PluginCall) {
    val url = call.getString("url")
    if (url.isNullOrBlank()) {
      call.reject("An internet request needs a url")
      return
    }
    requests.execute {
      try {
        call.resolve(InternetRequests.execute(manager, call, URL(url)))
      } catch (error: Exception) {
        AppLogger.warn(context, logTag, "Internet request to $url failed", "NetworkRoutingPlugin", error)
        call.reject("Internet request failed: ${error.message}", error)
      }
    }
  }

  companion object {
    const val ROUTING_EVENT = "routingChange"
    private const val INTERNET_REQUEST_THREADS = 4
  }
}

internal object InternetRequests {
  fun execute(manager: ConnectivityManager?, call: PluginCall, url: URL): JSObject {
    val connection = InternetConnections.open(manager, url)
    try {
      connection.requestMethod = call.getString("method") ?: "GET"
      connection.connectTimeout = call.getInt("connectTimeoutMs") ?: DEFAULT_TIMEOUT_MS
      connection.readTimeout = call.getInt("readTimeoutMs") ?: DEFAULT_TIMEOUT_MS
      call.getObject("headers")?.let { headers ->
        headers.keys().forEach { name -> connection.setRequestProperty(name, headers.getString(name)) }
      }
      val status = connection.responseCode
      val body = readAll(if (status >= HttpURLConnection.HTTP_BAD_REQUEST) connection.errorStream else connection.inputStream)
      val data =
        if (call.getString("responseType") == "arraybuffer") Base64.encodeToString(body, Base64.NO_WRAP)
        else String(body, Charsets.UTF_8)
      val headers = JSObject()
      connection.headerFields.forEach { (name, values) -> if (name != null) headers.put(name, values.joinToString(", ")) }
      return JSObject().put("status", status).put("headers", headers).put("data", data)
    } finally {
      connection.disconnect()
    }
  }

  private fun readAll(stream: InputStream?): ByteArray {
    if (stream == null) return ByteArray(0)
    stream.use { input ->
      val output = ByteArrayOutputStream()
      input.copyTo(output)
      return output.toByteArray()
    }
  }

  private const val DEFAULT_TIMEOUT_MS = 30_000
}
