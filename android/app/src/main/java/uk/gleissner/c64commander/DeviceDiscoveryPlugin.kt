/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.Semaphore
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONObject

@CapacitorPlugin(name = "DeviceDiscovery")
class DeviceDiscoveryPlugin : Plugin() {
  private val executor = Executors.newSingleThreadExecutor()
  private val logTag = "DeviceDiscoveryPlugin"
  internal var httpConnectionFactory: (URL) -> HttpURLConnection = { url -> url.openConnection() as HttpURLConnection }
  internal var networkConnectionFactory: (Network, URL) -> HttpURLConnection = { network, url ->
    network.openConnection(url) as HttpURLConnection
  }

  // Test seam: the real enumeration walks the host's own interfaces, so a test cannot
  // otherwise assert the shape or the order of the LAN sweep.
  internal var lanHostEnumerator: () -> List<String> = { LanScanPlan.lanHosts(lanInterfaceReader()) }

  internal data class DiscoveryTarget(
    val host: String,
    val port: Int = DEFAULT_HTTP_PORT,
    val source: String,
    /** The network its address is asked through: the one an ident answer came from, or a local network beside mobile data. */
    val network: Network? = null,
    /** A name the app made up, not one a person saved or typed: it is asked only where it resolves inside a private network. */
    val privateOnly: Boolean = false,
  )

  internal data class ProbeResult(
    val candidate: DiscoveryCandidate?,
    // Only a timeout is worth a second attempt: a refused connection or an answer will not change.
    val timedOut: Boolean,
  )

  private data class ProbeOutcome(
    val target: DiscoveryTarget,
    val result: ProbeResult,
    val attempt: Int,
  )

  // Searches that can still be ended by `cancelDiscovery`: queued behind another search or running.
  private val scans = ConcurrentHashMap<String, ScanHandle>()

  @Volatile private var destroyed = false

  // One watchdog for every probe, so a host that answers slowly cannot keep a worker beyond its own budget.
  private val probeWatchdog: ScheduledExecutorService by lazy {
    Executors.newSingleThreadScheduledExecutor { runnable ->
      Thread(runnable, "device-discovery-watchdog").apply { isDaemon = true }
    }
  }

  @PluginMethod
  fun discover(call: PluginCall) {
    val requestedAt = System.nanoTime()
    val knownHosts = parseHostList(call, "knownHosts")
    val builtInHosts = parseHostList(call, "builtInHosts")
    val includeLanScan = call.getBoolean("includeLanScan") ?: false
    val timeoutMs = (call.getInt("timeoutMs") ?: 8_000).coerceIn(1_000, 30_000)
    // A single probe must never be allowed to outlive the whole scan budget, otherwise
    // one slow host can blow the entire deadline and starve every other candidate. Cap
    // the per-probe connect/read timeout to the overall deadline after both are read.
    val connectTimeoutMs = (call.getInt("connectTimeoutMs") ?: 650).coerceIn(200, 5_000).coerceAtMost(timeoutMs)
    val maxConcurrency = (call.getInt("maxConcurrency") ?: DEFAULT_MAX_CONCURRENCY).coerceIn(1, 64)
    val scanId = call.getString("scanId")?.takeIf { it.isNotBlank() }
    val handle = ScanHandle()
    val answer = SingleAnswer(call)
    val claimed = AtomicBoolean(false)
    if (destroyed) {
      answer.reject("Device discovery is shut down")
      return
    }
    scanId?.let { scans[it] = handle }

    // Whichever of the executor, a cancellation and the deadline comes first decides what the caller is told; a
    // search that waits in the queue is answered without ever running once it is cancelled or its time is up.
    fun answerWithoutRunning(payload: JSObject) {
      if (!claimed.compareAndSet(false, true)) return
      scanId?.let { scans.remove(it, handle) }
      answer.resolve(payload)
    }
    handle.whenCancelled { answerWithoutRunning(cancelledPayload(requestedAt)) }
    val expiry =
      try {
        probeWatchdog.schedule({ answerWithoutRunning(expiredPayload(requestedAt)) }, timeoutMs.toLong(), TimeUnit.MILLISECONDS)
      } catch (error: RejectedExecutionException) {
        scanId?.let { scans.remove(it, handle) }
        answer.reject("Device discovery is shut down", error)
        return
      }

    try {
      executor.execute {
        if (!claimed.compareAndSet(false, true)) return@execute
        expiry.cancel(false)
        try {
          val remainingMs = timeoutMs - TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - requestedAt)
          val run =
            runDiscovery(knownHosts, includeLanScan, remainingMs.toInt(), connectTimeoutMs, maxConcurrency, handle, builtInHosts) { found ->
              if (scanId != null) candidateEventPublisher(scanId, found)
            }
          val payload = JSObject()
          payload.put("candidates", candidatesToJson(run.candidates))
          payload.put("scannedHosts", run.completedTargets)
          payload.put("plannedHosts", run.plannedTargets)
          payload.put("cancelled", run.cancelled)
          payload.put("incomplete", run.incomplete)
          payload.put("elapsedMs", elapsedMillis(requestedAt))
          answer.resolve(payload)
        } catch (error: Exception) {
          if (handle.isCancelled) {
            AppLogger.warn(context, logTag, "A cancelled device discovery ended early", "DeviceDiscoveryPlugin", error)
            answer.resolve(cancelledPayload(requestedAt))
          } else {
            AppLogger.error(context, logTag, "Device discovery failed", "DeviceDiscoveryPlugin", error)
            answer.reject("Device discovery failed: ${error.message}", error)
          }
        } finally {
          scanId?.let { scans.remove(it, handle) }
        }
      }
    } catch (error: RejectedExecutionException) {
      expiry.cancel(false)
      scanId?.let { scans.remove(it, handle) }
      answer.reject("Device discovery is shut down", error)
    }
  }

  /** Answers a call once: a cancellation, the deadline and the search itself may each try to. */
  private class SingleAnswer(private val call: PluginCall) {
    private val answered = AtomicBoolean(false)

    fun resolve(payload: JSObject) {
      if (answered.compareAndSet(false, true)) call.resolve(payload)
    }

    fun reject(message: String, error: Exception? = null) {
      if (answered.compareAndSet(false, true)) call.reject(message, error)
    }
  }

  internal var identNetworks: () -> List<IdentNetwork> = { networkInventory().identNetworks(lanInterfaceReader()) }
  internal var identSocketFactory: (IdentNetwork) -> IdentSocket = { UdpIdentSocket(it) }
  internal var identToken: () -> String = { IdentBroadcast.randomToken() }

  /**
   * The search: the saved and default hostnames, one ident broadcast per network, and, only when [includeLanScan]
   * is set, every address of the phone's own network block. An address that answers the broadcast is confirmed with
   * the same `GET /v1/info` as any other, on port 80 and on the custom ports of saved C64s, through the network
   * that carried the answer.
   */
  internal fun runDiscovery(
    knownHosts: List<String>,
    includeLanScan: Boolean,
    timeoutMs: Int,
    connectTimeoutMs: Int,
    maxConcurrency: Int,
    scan: ScanHandle?,
    builtInHosts: List<String> = emptyList(),
    onCandidate: (DiscoveryCandidate) -> Unit,
  ): ProbeRun {
    val collector = CandidateCollector(onCandidate)
    val targets = throughLocalNetworks(buildTargets(knownHosts, includeLanScan, builtInHosts))
    val budgetMs = if (includeLanScan) maxOf(timeoutMs, sweepBudgetMs(targets.size, connectTimeoutMs)) else timeoutMs
    val sweptKeys = targets.filter { it.source == LAN_SCAN_SOURCE }.map { targetKey(it) }.toSet()
    val startedAt = System.nanoTime()
    val identSearch =
      IdentSearch(
        ident =
          IdentBroadcast(
            networks = identNetworks,
            openSocket = identSocketFactory,
            newToken = identToken,
            warn = { message, error -> AppLogger.warn(context, logTag, message, "DeviceDiscoveryPlugin", error) },
          ),
        windowMs = minOf(IdentBroadcast.IDENT_WINDOW_MS, budgetMs),
        ports = listOf(DEFAULT_HTTP_PORT) + savedCustomPorts(knownHosts),
        scan = scan,
        isCovered = { address, port -> "$address:$port" in sweptKeys || collector.hasAnsweredToAnOrdinaryProbe(address, port) },
        confirm = { target, owner -> guardedProbe(target, connectTimeoutMs, owner) },
        report = collector::add,
        warn = { message, error -> AppLogger.warn(context, logTag, message, "DeviceDiscoveryPlugin", error) },
      )
    identSearch.start()
    val run =
      try {
        runProbesInto(targets, budgetMs, connectTimeoutMs, maxConcurrency, scan, collector)
      } finally {
        try {
          identSearch.await(startedAt + TimeUnit.MILLISECONDS.toNanos(budgetMs.toLong()))
        } finally {
          collector.close()
          identSearch.end()
          scan?.closeOpen()
        }
      }
    val completed = run.completedTargets + identSearch.finished
    val planned = run.plannedTargets + identSearch.asked
    val cancelled = scan?.isCancelled == true
    return ProbeRun(collector.merged(), completed, planned, cancelled, incomplete = includeLanScan && !cancelled && completed < planned)
  }

  /** The ports of the saved C64s that are not the default, which an address that answers an ident request is also asked on. */
  internal fun savedCustomPorts(knownHosts: List<String>): List<Int> =
    knownHosts.map { splitHostAndPort(it).second }.filter { it != DEFAULT_HTTP_PORT }.distinct()

  // Ends a search the app no longer wants, queued or running, so the next one does not wait behind it.
  @PluginMethod
  fun cancelDiscovery(call: PluginCall) {
    val scanId = call.getString("scanId")?.takeIf { it.isNotBlank() }
    if (scanId == null) {
      call.reject("cancelDiscovery needs a scanId")
      return
    }
    scans[scanId]?.cancel()
    call.resolve()
  }

  private fun cancelledPayload(requestedAt: Long): JSObject = emptyPayload(requestedAt, cancelled = true, incomplete = false)

  private fun expiredPayload(requestedAt: Long): JSObject = emptyPayload(requestedAt, cancelled = false, incomplete = true)

  private fun emptyPayload(requestedAt: Long, cancelled: Boolean, incomplete: Boolean): JSObject {
    val payload = JSObject()
    payload.put("candidates", JSArray())
    payload.put("scannedHosts", 0)
    payload.put("plannedHosts", 0)
    payload.put("cancelled", cancelled)
    payload.put("incomplete", incomplete)
    payload.put("elapsedMs", elapsedMillis(requestedAt))
    return payload
  }

  // Each C64 is reported the moment it answers, so the app can show it while the search goes on. The final
  // result of `discover` is unchanged and remains the complete, merged answer.
  internal var candidateEventPublisher: (String, DiscoveryCandidate) -> Unit = { scanId, candidate ->
    notifyListeners(CANDIDATE_FOUND_EVENT, JSObject().put("scanId", scanId).put("candidate", candidateToJson(candidate)))
  }

  // Pushed rather than polled: without it, coming home waited for the next background probe,
  // which backs off to a minute, and leaving home left the app talking to a device it could
  // not reach. The status is re-read after a short settle, because Android reports a network
  // before its addresses are in place and reports several callbacks per change.
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  private val mainHandler by lazy { Handler(Looper.getMainLooper()) }
  private val networkStatusCheck = Runnable { publishNetworkStatusIfChanged() }
  internal var lastPublishedOnline: Boolean? = null
    private set
  internal var lastPublishedTransport: String? = null
    private set
  private var lastPublished: NetworkStatusSnapshot? = null
  internal var onlineReader: () -> Boolean = { hasRoutableNetworkInterface() }
  internal var transportReader: () -> String = { readNetworkTransport() }
  internal var wifiWithoutInternetReader: () -> Boolean = { networkStatusReader().wifiWithoutInternet() }
  internal var linkWithoutInternetReader: () -> String = { networkStatusReader().linkWithoutInternet() }
  internal var wifiSettingsAllowedReader: () -> Boolean = { networkStatusReader().wifiSettingsAllowed() }
  internal var networkStatusPublisher: (NetworkStatusSnapshot) -> Unit = { status ->
    notifyListeners(NETWORK_STATUS_EVENT, JSObject().put("supported", true).also { status.writeTo(it) })
  }

  private val bindingChanged: () -> Unit = { scheduleNetworkStatusCheck() }

  override fun load() {
    super.load()
    registerNetworkCallback()
    NetworkBindingEvents.subscribe(bindingChanged)
  }

  /** Ends every search, queued or running, and refuses new ones: nothing of this plugin may go on probing. */
  internal fun shutDown() {
    destroyed = true
    scans.values.forEach { it.cancel() }
    scans.clear()
    executor.shutdownNow()
    probeWatchdog.shutdownNow()
  }

  override fun handleOnDestroy() {
    NetworkBindingEvents.unsubscribe(bindingChanged)
    shutDown()
    networkCallback?.let { callback ->
      try {
        (context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager)
          ?.unregisterNetworkCallback(callback)
      } catch (error: Exception) {
        AppLogger.warn(context, logTag, "Failed to unregister network callback", "DeviceDiscoveryPlugin", error)
      }
    }
    networkCallback = null
    mainHandler.removeCallbacks(networkStatusCheck)
    super.handleOnDestroy()
  }

  private fun registerNetworkCallback() {
    val manager = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    val callback = networkChangeCallback()
    try {
      manager.registerNetworkCallback(NetworkRequest.Builder().build(), callback)
      networkCallback = callback
    } catch (error: Exception) {
      AppLogger.warn(
        context,
        logTag,
        "Failed to register for network changes; reconnection falls back to background probes",
        "DeviceDiscoveryPlugin",
        error,
      )
    }
  }

  internal fun networkChangeCallback(): ConnectivityManager.NetworkCallback =
    object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) = scheduleNetworkStatusCheck()

      override fun onLost(network: Network) = scheduleNetworkStatusCheck()

      override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) =
        scheduleNetworkStatusCheck()

      override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) =
        scheduleNetworkStatusCheck()
    }

  internal fun scheduleNetworkStatusCheck() {
    mainHandler.removeCallbacks(networkStatusCheck)
    mainHandler.postDelayed(networkStatusCheck, NETWORK_STATUS_SETTLE_MS)
  }

  internal fun publishNetworkStatusIfChanged() {
    val withoutInternet = wifiWithoutInternetReader()
    val status =
      NetworkStatusSnapshot(
        onlineReader(),
        transportReader(),
        withoutInternet,
        wifiSettingsAllowedReader(),
        if (withoutInternet) linkWithoutInternetReader() else "",
      )
    if (status == lastPublished) return
    lastPublished = status
    lastPublishedOnline = status.online
    lastPublishedTransport = status.transport
    networkStatusPublisher(status)
  }

  // Answered inline rather than on `executor`: that executor is serialised behind a
  // LAN scan that may run for seconds, and a connectivity answer that late is useless.
  @PluginMethod
  fun getNetworkStatus(call: PluginCall) {
    val payload = JSObject()
    payload.put("supported", true)
    NetworkStatusSnapshot(
        hasRoutableNetworkInterface(),
        readNetworkTransport(),
        networkStatusReader().wifiWithoutInternet(),
        wifiSettingsAllowedReader(),
        networkStatusReader().linkWithoutInternet(),
      )
      .writeTo(payload)
    call.resolve(payload)
  }

  @PluginMethod
  fun openWifiSettings(call: PluginCall) {
    try {
      val intent = Intent(Settings.ACTION_WIFI_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
      call.resolve()
    } catch (error: Exception) {
      AppLogger.warn(context, logTag, "Failed to open the Wi-Fi settings screen", "DeviceDiscoveryPlugin", error)
      call.reject("Failed to open the Wi-Fi settings screen: ${error.message}", error)
    }
  }

  // Reported as unknown on failure: the transport only words a hint, and a guess here would
  // name a network the phone may not be using.
  private fun readNetworkTransport(): String =
    try {
      val manager = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      val capabilities = manager?.let { LocalNetworks.networkTheAppUses(it) }?.let { manager.getNetworkCapabilities(it) }
      val flags = capabilities?.let(::transportFlagsOf)
      val underlying =
        if (manager != null && capabilities != null && flags != null && flags.vpn && !flags.hasPhysicalTransport()) {
          readUnderlyingTransportFlags(manager)
        } else {
          null
        }
      networkTransportOf(flags, underlying)
    } catch (error: Exception) {
      AppLogger.warn(
        context,
        logTag,
        "Failed to read the active network transport; reporting unknown",
        "DeviceDiscoveryPlugin",
        error,
      )
      TRANSPORT_UNKNOWN
    }

  internal data class NetworkTransportFlags(
    val vpn: Boolean,
    val wifi: Boolean,
    val ethernet: Boolean,
    val cellular: Boolean,
  ) {
    fun hasPhysicalTransport() = wifi || ethernet || cellular
  }

  // Android normally copies the transports of a VPN's underlying networks into its own capabilities, so this is
  // reached only for a VPN that reports none. The public API does not say which network such a VPN runs on, so
  // the answer is the transport of the phone's validated networks when they all share one, and unknown otherwise.
  @Suppress("DEPRECATION")
  private fun readUnderlyingTransportFlags(manager: ConnectivityManager): NetworkTransportFlags? =
    soleTransportOf(
      manager.allNetworks
        .mapNotNull { manager.getNetworkCapabilities(it) }
        .filter { !it.hasTransport(NetworkCapabilities.TRANSPORT_VPN) }
        .filter { it.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) }
        .filter { it.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) }
        .map(::transportFlagsOf),
    )

  internal data class NetworkInterfaceSnapshot(
    val isUp: Boolean,
    val isLoopback: Boolean,
    val addresses: List<InetAddress>,
  )

  // A link-local (fe80::) or loopback address cannot reach an Ultimate, so an
  // interface holding only those is not a network the app can discover on.
  internal fun hasRoutableAddress(interfaces: List<NetworkInterfaceSnapshot>): Boolean = routableAddressIn(interfaces)

  // Reported online on failure: a wrong "offline" would divert a user with real
  // hardware into the simulated device, which is worse than an unnecessary probe.
  private fun hasRoutableNetworkInterface(): Boolean =
    try {
      readsRoutableNetwork()
    } catch (error: Exception) {
      AppLogger.warn(
        context,
        logTag,
        "Failed to read network interfaces for connectivity status; reporting online",
        "DeviceDiscoveryPlugin",
        error,
      )
      true
    }

  internal fun parseHostList(call: PluginCall, name: String): List<String> {
    val array = call.getArray(name) ?: return emptyList()
    val hosts = mutableListOf<String>()
    for (index in 0 until array.length()) {
      try {
        val host = array.optString(index).trim()
        if (host.isNotBlank()) hosts.add(host)
      } catch (error: Exception) {
        AppLogger.warn(
          context,
          logTag,
          "Failed to parse known host at index $index",
          "DeviceDiscoveryPlugin",
          error,
        )
      }
    }
    return hosts
  }

  // A known host may carry the saved device's HTTP port as a "host:port" suffix, written
  // by buildDeviceHostWithHttpPort on the TypeScript side. Anything that is not an
  // unambiguous port suffix (an unbracketed IPv6 literal, an out-of-range or non-numeric
  // suffix) is kept verbatim as the host on the default port. See HARD27-020.
  internal fun splitHostAndPort(spec: String): Pair<String, Int> {
    val trimmed = spec.trim()
    if (trimmed.startsWith("[")) {
      val closingBracket = trimmed.indexOf(']')
      if (closingBracket <= 0) return trimmed to DEFAULT_HTTP_PORT
      val host = trimmed.substring(0, closingBracket + 1)
      val rest = trimmed.substring(closingBracket + 1)
      if (!rest.startsWith(":")) return host to DEFAULT_HTTP_PORT
      return host to (parsePort(rest.substring(1)) ?: DEFAULT_HTTP_PORT)
    }
    val separator = trimmed.lastIndexOf(':')
    // A second colon means an unbracketed IPv6 literal, which carries no port.
    if (separator <= 0 || trimmed.indexOf(':') != separator) return trimmed to DEFAULT_HTTP_PORT
    val port = parsePort(trimmed.substring(separator + 1)) ?: return trimmed to DEFAULT_HTTP_PORT
    return trimmed.substring(0, separator) to port
  }

  private fun parsePort(value: String): Int? = value.toIntOrNull()?.takeIf { it in 1..65535 }

  internal fun buildTargets(knownHosts: List<String>, includeLanScan: Boolean, builtInHosts: List<String> = emptyList()): List<DiscoveryTarget> {
    val targets = linkedMapOf<String, DiscoveryTarget>()
    val savedCustomPorts = linkedSetOf<Int>()
    knownHosts.forEach { spec ->
      val (host, port) = splitHostAndPort(spec)
      if (host.isBlank()) return@forEach
      if (port != DEFAULT_HTTP_PORT) savedCustomPorts.add(port)
      val target = DiscoveryTarget(host = host, port = port, source = "hostname")
      targets[targetKey(target)] = target
    }
    builtInHosts.map { DiscoveryTarget(host = it, source = "hostname", privateOnly = true) }.forEach { targets.putIfAbsent(targetKey(it), it) }
    if (includeLanScan) {
      // Port 80 covers every stock device and is submitted first: runProbes drains the
      // pool in submission order under one deadline, so widening the sweep to a saved
      // custom port must not push the default sweep past the budget.
      val lanHosts = lanHostEnumerator()
      lanHosts.forEach { host ->
        val target = DiscoveryTarget(host = host, source = LAN_SCAN_SOURCE)
        targets.putIfAbsent(targetKey(target), target)
      }
      savedCustomPorts.forEach { port ->
        lanHosts.forEach { host ->
          val target = DiscoveryTarget(host = host, port = port, source = LAN_SCAN_SOURCE)
          targets.putIfAbsent(targetKey(target), target)
        }
      }
    }
    return targets.values.toList()
  }

  internal var lanInterfaceReader: () -> List<LanInterface> = { networkInventory().lanInterfaces() }

  internal var localRoutes: () -> (Inet4Address) -> Network? = { networkInventory().localRoutes() }

  private fun throughLocalNetworks(targets: List<DiscoveryTarget>) = localRoutes().let { routeTo ->
    targets.map { if (isIpv4Literal(it.host)) it.copy(network = routeTo(InetAddress.getByName(it.host) as Inet4Address)) else it }
  }

  private fun networkStatusReader() =
    NetworkStatusReader(context) { message, error -> AppLogger.warn(context, logTag, message, "DeviceDiscoveryPlugin", error) }

  private fun networkInventory() =
    NetworkInventory(context) { message, error ->
      AppLogger.warn(context, logTag, message, "DeviceDiscoveryPlugin", error)
    }

  // The pool has to drain every target inside the deadline. A sweep widened by a saved
  // custom port (HARD27-020) is otherwise silently truncated: measured on a /24 with one
  // saved device on port 8080, the port-80 pass finished but the 8080 pass reached only
  // 172 of 254 addresses before the 10s budget ran out. Sizing the pool up puts no extra
  // load on any single host, since each address is probed the same number of times either
  // way; the requested concurrency stays the floor, so the common single-port scan is
  // unchanged.
  internal fun effectiveConcurrency(targetCount: Int, timeoutMs: Int, connectTimeoutMs: Int, requested: Int): Int {
    if (targetCount <= 0 || timeoutMs <= 0 || connectTimeoutMs <= 0) return requested
    val budgetMs = timeoutMs.toLong() * PROBE_BUDGET_PERCENT / 100
    if (budgetMs <= 0) return requested
    val work = targetCount.toLong() * connectTimeoutMs
    val required = (work + budgetMs - 1) / budgetMs
    val ceiling = MAX_PROBE_CONCURRENCY.coerceAtLeast(requested).toLong()
    return required.coerceIn(requested.toLong(), ceiling).toInt()
  }

  /**
   * Time for one pass over [targetCount] addresses at the widest concurrency, with the headroom the deadline keeps, so
   * the plan can finish whatever its size. Bounded by [MAX_SWEEP_MS]; a plan that still does not fit is reported as
   * incomplete.
   */
  internal fun sweepBudgetMs(targetCount: Int, connectTimeoutMs: Int): Int {
    val batches = (targetCount + MAX_PROBE_CONCURRENCY - 1) / MAX_PROBE_CONCURRENCY
    val neededMs = batches.toLong() * connectTimeoutMs * 100 / PROBE_BUDGET_PERCENT
    return neededMs.coerceAtMost(MAX_SWEEP_MS.toLong()).toInt()
  }

  internal fun runProbes(
    targets: List<DiscoveryTarget>,
    timeoutMs: Int,
    connectTimeoutMs: Int,
    maxConcurrency: Int,
    onCandidate: (DiscoveryCandidate) -> Unit = {},
  ): List<DiscoveryCandidate> = runProbesReport(targets, timeoutMs, connectTimeoutMs, maxConcurrency, null, onCandidate).candidates

  internal fun runProbesReport(
    targets: List<DiscoveryTarget>,
    timeoutMs: Int,
    connectTimeoutMs: Int,
    maxConcurrency: Int,
    scan: ScanHandle? = null,
    onCandidate: (DiscoveryCandidate) -> Unit = {},
  ): ProbeRun = runProbesInto(targets, timeoutMs, connectTimeoutMs, maxConcurrency, scan, CandidateCollector(onCandidate))

  /** The answers of every part of one search, merged into one device per machine and reported as they arrive. */
  internal inner class CandidateCollector(private val onCandidate: (DiscoveryCandidate) -> Unit) {
    private val byKey = linkedMapOf<String, MutableList<DiscoveryCandidate>>()
    private var closed = false

    /** After the search resolved, a probe that finishes late neither reports nor joins the result. */
    @Synchronized
    fun close() {
      closed = true
    }

    @Synchronized
    fun add(candidate: DiscoveryCandidate) {
      if (closed) return
      reportCandidate(candidate, onCandidate)
      byKey.getOrPut(candidateGroupKey(candidate)) { mutableListOf() }.add(candidate)
    }

    @Synchronized
    fun hasAnsweredToAnOrdinaryProbe(address: String, port: Int): Boolean =
      byKey.values.flatten().any { IdentSearch.SOURCE !in it.sources && it.httpPort == port && address in it.addresses }

    @Synchronized
    fun merged(): List<DiscoveryCandidate> = byKey.values.map { group -> mergeCandidateGroup(group) }
  }

  internal fun runProbesInto(
    targets: List<DiscoveryTarget>,
    timeoutMs: Int,
    connectTimeoutMs: Int,
    maxConcurrency: Int,
    scan: ScanHandle?,
    collector: CandidateCollector,
  ): ProbeRun {
    if (targets.isEmpty()) return ProbeRun(emptyList(), 0, 0, scan?.isCancelled == true)

    val workers = effectiveConcurrency(targets.size, timeoutMs, connectTimeoutMs, maxConcurrency)
    // Daemon workers: `HttpURLConnection.connect()` does not respond to the interrupt
    // that `shutdownNow()` sends, so a worker probing a dead host keeps running until its
    // own connect/read timeout elapses. Daemon threads can't keep the process alive or
    // accumulate as non-daemon stragglers across repeated scans (startup + rediscovery).
    val probePool =
      ThreadPoolExecutor(workers, workers, 0L, TimeUnit.MILLISECONDS, LinkedBlockingQueue<Runnable>()) { runnable ->
        Thread(runnable, "device-discovery-probe").apply { isDaemon = true }
      }
    val outcomes = LinkedBlockingQueue<ProbeOutcome>()
    val scheduler = ProbeScheduler()
    val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs.toLong())
    var pending = 0

    // One slot per scheduled probe: the worker that takes it asks the scheduler for the best probe at that moment.
    fun queueSlot() {
      probePool.execute {
        val next = scheduler.next() ?: return@execute
        if (scan?.isCancelled == true) {
          outcomes.add(ProbeOutcome(next.target, ProbeResult(candidate = null, timedOut = false), next.attempt))
          return@execute
        }
        val result =
          try {
            guardedProbe(next.target, connectTimeoutMs, scan)
          } catch (error: Exception) {
            AppLogger.warn(context, logTag, "Device discovery probe crashed for ${next.target.host}", "DeviceDiscoveryPlugin", error)
            ProbeResult(candidate = null, timedOut = false)
          }
        outcomes.add(ProbeOutcome(next.target, result, next.attempt))
      }
      pending += 1
    }

    scan?.whenCancelled { outcomes.add(cancelledOutcome) }
    targets.forEach { target ->
      scheduler.addFirstAttempt(target)
      queueSlot()
    }

    var retried = 0
    var completedTargets = 0

    try {
      while (pending > 0) {
        if (scan?.isCancelled == true) break
        val remainingNanos = deadline - System.nanoTime()
        val outcome = if (remainingNanos > 0L) outcomes.poll(remainingNanos, TimeUnit.NANOSECONDS) else null
        if (outcome == null || outcome === cancelledOutcome) break
        pending -= 1
        if (outcome.result.timedOut && outcome.attempt == 0 && outcome.target.source != LAN_SCAN_SOURCE) {
          scheduler.addRetry(outcome.target)
          queueSlot()
          retried += 1
        }
        if (outcome.attempt == 0) completedTargets += 1
        outcome.result.candidate?.let { collector.add(it) }
      }
    } catch (error: Exception) {
      AppLogger.warn(context, logTag, "Device discovery probe loop failed", "DeviceDiscoveryPlugin", error)
    } finally {
      probePool.shutdownNow()
      scan?.closeOpen()
    }
    Log.d(logTag, "Device discovery probed $completedTargets of ${targets.size} targets, retried $retried that timed out")

    return ProbeRun(collector.merged(), completedTargets, targets.size, scan?.isCancelled == true)
  }

  // A failure to report early must not cost the search its result.
  private fun reportCandidate(candidate: DiscoveryCandidate, onCandidate: (DiscoveryCandidate) -> Unit) {
    try {
      onCandidate(candidate)
    } catch (error: Exception) {
      AppLogger.warn(context, logTag, "Failed to report a device found by discovery", "DeviceDiscoveryPlugin", error)
    }
  }

  private val cancelledOutcome = ProbeOutcome(DiscoveryTarget(host = "", source = ""), ProbeResult(null, false), -1)

  // Waits for a free probe slot across all searches; a worker interrupted while it waits has nothing to report.
  internal fun guardedProbe(target: DiscoveryTarget, connectTimeoutMs: Int, scan: ScanHandle?): ProbeResult {
    try {
      probePermits.acquire()
    } catch (interrupted: InterruptedException) {
      Thread.currentThread().interrupt()
      return ProbeResult(candidate = null, timedOut = false)
    }
    try {
      if (scan?.isCancelled == true) return ProbeResult(candidate = null, timedOut = false)
      return probeOutcome(target, connectTimeoutMs, scan)
    } finally {
      probePermits.release()
    }
  }

  internal fun probeOutcome(target: DiscoveryTarget, connectTimeoutMs: Int, scan: ScanHandle? = null): ProbeResult {
    var timedOut = false
    val candidate = probeCandidate(target, connectTimeoutMs, scan) { timedOut = true }
    return ProbeResult(candidate, timedOut)
  }

  private fun probeCandidate(
    target: DiscoveryTarget,
    connectTimeoutMs: Int,
    scan: ScanHandle?,
    onTimeout: () -> Unit,
  ): DiscoveryCandidate? {
    // Kept outside the try so `finally` releases the connection when reading the body throws (HARD9-076).
    var openedConnection: HttpURLConnection? = null
    var watchdog: java.util.concurrent.ScheduledFuture<*>? = null
    var connected = false
    val hardDeadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(probeBudgetMs(connectTimeoutMs))
    return try {
      if (target.privateOnly && !resolvesInsideAPrivateNetwork(target.host)) return null
      val url = URL("http://${target.host}:${target.port}/v1/info")
      val connection = target.network?.let { networkConnectionFactory(it, url) } ?: httpConnectionFactory(url)
      openedConnection = connection
      if (scan != null && !scan.track(connection)) throw IOException("The search was ended")
      // A host that sends its answer a byte at a time stays inside every socket timeout; the watchdog ends it.
      watchdog =
        probeWatchdog.schedule({ ScanHandle.closeConnection(connection) }, probeBudgetMs(connectTimeoutMs), TimeUnit.MILLISECONDS)
      connection.connectTimeout = connectTimeoutMs
      connection.readTimeout = connectTimeoutMs
      connection.requestMethod = "GET"
      connection.instanceFollowRedirects = false
      connection.useCaches = false
      if (scan?.isCancelled == true) throw IOException("The search was ended")
      connection.connect()
      connected = true

      // Resolved only after the connect: a lookup before it cannot be interrupted and blocks a worker on a slow resolver.
      val resolvedAddress = resolveHostAddress(target.host)

      val responseCode = connection.responseCode
      // A password-protected Ultimate gates every /v1/* route behind the `X-Password` header and answers a
      // request without the right password with 403 and the body {"errors":["Forbidden."]}
      // (1541ultimate/software/api/routes.cc, since the password was added). It sends no 401. Any other
      // 401 or 403 is some other server, and the user would be asked for a password it does not want.
      if (responseCode == HttpURLConnection.HTTP_FORBIDDEN) {
        val errorBody = readErrorBody(connection)
        connection.disconnect()
        if (!looksLikeUltimateErrorBody(errorBody)) return null
        return passwordProtectedCandidate(resolvedAddress, target.host.takeUnless { isIpv4Literal(it) }, target.port, target.source)
      }
      if (responseCode !in 200..299) {
        connection.disconnect()
        return null
      }

      val payload =
        BufferedReader(InputStreamReader(connection.inputStream, StandardCharsets.UTF_8)).use { reader ->
          readBoundedText(reader, hardDeadline, scan)
        }
      connection.disconnect()

      val info = JSONObject(payload)
      val product = info.optString("product").takeIf { it.isNotBlank() }
      if (!isUltimateProduct(product)) return null

      candidateFromInfo(info, resolvedAddress, target.host.takeUnless { isIpv4Literal(it) }, target.port, target.source)
    } catch (error: Exception) {
      if (error is SocketTimeoutException && !connected) onTimeout()
      if (isExpectedProbeMiss(error)) {
        // A sweep asks hundreds of addresses that never answer; a stack trace for each would flood logcat.
        Log.d(
          logTag,
          "Device discovery probe miss for ${target.host}:${target.port}: ${error::class.java.simpleName}",
        )
      } else {
        // A host that answered with something unusable, such as malformed JSON, is worth a warning.
        Log.w(
          logTag,
          "Unexpected device discovery probe failure for ${target.host}:${target.port}",
          error,
        )
      }
      null
    } finally {
      watchdog?.cancel(false)
      openedConnection?.let { scan?.untrack(it) }
      openedConnection?.disconnect()
    }
  }

  /** The most time one probe may take in all, however slowly its host answers inside the socket timeouts. */
  internal fun probeBudgetMs(connectTimeoutMs: Int): Long = connectTimeoutMs.toLong() * PROBE_BUDGET_FACTOR

  /** Reads an answer of at most [MAX_RESPONSE_CHARS] characters before [hardDeadline]; anything else is no C64. */
  internal fun readBoundedText(reader: BufferedReader, hardDeadline: Long, scan: ScanHandle?): String {
    val builder = StringBuilder()
    val buffer = CharArray(1024)
    while (true) {
      if (scan?.isCancelled == true) throw IOException("The search was ended")
      if (System.nanoTime() > hardDeadline) throw SocketTimeoutException("The answer took longer than a probe may take")
      val read = reader.read(buffer)
      if (read < 0) break
      builder.append(buffer, 0, read)
      if (builder.length > MAX_RESPONSE_CHARS) throw IOException("The answer is longer than $MAX_RESPONSE_CHARS characters")
    }
    return builder.toString()
  }

  /**
   * Network-level failures (refused/timeout/DNS/reset) are the expected outcome of
   * probing the many LAN addresses that never host an Ultimate, so they are demoted to
   * debug. Anything else — most notably [org.json.JSONException] from a reachable host —
   * is unexpected and stays at warning level. [IOException] covers the socket and
   * connection failures thrown by [HttpURLConnection]; JSONException does not extend it,
   * so malformed payloads correctly fall through to the unexpected branch.
   */
  internal fun isExpectedProbeMiss(error: Throwable): Boolean = error is IOException

  internal fun readErrorBody(connection: HttpURLConnection): String =
    runCatching {
      val stream = connection.errorStream ?: return ""
      BufferedReader(InputStreamReader(stream, StandardCharsets.UTF_8)).use { reader ->
        // Auth errors are tiny JSON envelopes; cap the read so a misbehaving host cannot
        // stream an unbounded body into a discovery probe worker.
        val builder = StringBuilder()
        val buffer = CharArray(512)
        while (builder.length < 2048) {
          val read = reader.read(buffer)
          if (read < 0) break
          builder.append(buffer, 0, read)
        }
        builder.toString()
      }
    }.getOrElse { error ->
      // An unread body reads as "not an Ultimate", and the device is dropped from discovery.
      AppLogger.warn(context, logTag, "Could not read the error body of a discovery probe", "DeviceDiscoveryPlugin", error)
      ""
    }

  internal fun looksLikeUltimateErrorBody(body: String): Boolean {
    val trimmed = body.trim()
    if (trimmed.isEmpty()) return false
    val errors = runCatching { JSONObject(trimmed).optJSONArray("errors") }.getOrNull() ?: return false
    return (0 until errors.length()).any { errors.optString(it) == ULTIMATE_FORBIDDEN_MESSAGE }
  }

  internal var hostResolver: (String) -> InetAddress? = { host -> runCatching { InetAddress.getByName(host) }.getOrNull() }

  /** A name nobody typed is asked only when it points into a private or link-local network, never to a public host. */
  internal fun resolvesInsideAPrivateNetwork(host: String): Boolean {
    val address = hostResolver(host) ?: return false
    return address.isSiteLocalAddress || address.isLinkLocalAddress
  }

  internal fun resolveHostAddress(host: String): String =
    hostResolver(host)?.hostAddress?.takeIf { it.isNotBlank() } ?: host

  internal fun isUltimateProduct(product: String?): Boolean {
    val normalized = product?.trim()?.lowercase() ?: return false
    return normalized.contains("ultimate") || normalized == "c64u"
  }

  internal fun targetKey(target: DiscoveryTarget): String {
    return "${target.host.trim().lowercase()}:${target.port}"
  }

  internal fun isIpv4Literal(value: String): Boolean {
    return Regex("^\\d{1,3}(?:\\.\\d{1,3}){3}$").matches(value)
  }

  private fun elapsedMillis(startedAt: Long): Long {
    return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt)
  }

  internal companion object {
    internal const val DEFAULT_HTTP_PORT = 80
    internal const val MAX_PROBE_CONCURRENCY = 64

    // Probes in flight, over every search and every instance of the plugin: a search that ended leaves workers
    // behind until their socket gives up, and neither the next search nor a plugin created after a destroyed
    // activity may add a whole pool on top of them.
    internal val probePermits = Semaphore(MAX_PROBE_CONCURRENCY)
    // Leave headroom in the deadline for probes that are slower than the connect timeout
    // and for the completion loop itself.
    internal const val PROBE_BUDGET_PERCENT = 80
    internal const val PROBE_BUDGET_FACTOR = 2
    internal const val MAX_SWEEP_MS = 30_000
    internal const val MAX_RESPONSE_CHARS = 64 * 1024
    private const val ULTIMATE_FORBIDDEN_MESSAGE = "Forbidden."
    private const val LAN_SCAN_SOURCE = "lan-scan"
    internal const val DEFAULT_MAX_CONCURRENCY = 8
    internal const val NETWORK_STATUS_EVENT = "networkStatusChange"
    internal const val CANDIDATE_FOUND_EVENT = "candidateFound"
    internal const val NETWORK_STATUS_SETTLE_MS = 250L
    internal const val TRANSPORT_NONE = "none"
    internal const val TRANSPORT_UNKNOWN = "unknown"

    /** The one physical transport that all candidate networks share; null when none qualifies or they differ. */
    internal fun soleTransportOf(candidates: List<NetworkTransportFlags>): NetworkTransportFlags? =
      candidates
        .filter { it.hasPhysicalTransport() }
        .map { it.copy(vpn = false) }
        .distinct()
        .singleOrNull()

    /** A VPN is named only when no network beneath it is known; null flags mean there is no active network. */
    internal fun networkTransportOf(
      flags: NetworkTransportFlags?,
      underlying: NetworkTransportFlags? = null,
    ): String =
      when {
        flags == null -> TRANSPORT_NONE
        flags.wifi -> "wifi"
        flags.ethernet -> "ethernet"
        flags.cellular -> "cellular"
        flags.vpn -> underlying?.takeIf { it.hasPhysicalTransport() }?.let { networkTransportOf(it) } ?: "vpn"
        else -> TRANSPORT_UNKNOWN
      }

    internal fun routableAddressIn(interfaces: List<NetworkInterfaceSnapshot>): Boolean =
      interfaces.any { snapshot ->
        snapshot.isUp &&
          !snapshot.isLoopback &&
          snapshot.addresses.any { address ->
            !address.isLoopbackAddress && !address.isLinkLocalAddress && !address.isAnyLocalAddress
          }
      }

    /** Whether the phone holds an address that can reach its LAN. Throws when the interfaces cannot be read. */
    internal fun readsRoutableNetwork(): Boolean =
      routableAddressIn(
        Collections.list(NetworkInterface.getNetworkInterfaces()).map { networkInterface ->
          NetworkInterfaceSnapshot(
            isUp = networkInterface.isUp,
            isLoopback = networkInterface.isLoopback,
            addresses = Collections.list(networkInterface.inetAddresses),
          )
        },
      )
  }
}
