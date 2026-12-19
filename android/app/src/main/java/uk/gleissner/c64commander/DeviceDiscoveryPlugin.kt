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
import android.os.UserManager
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
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.PriorityBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import org.json.JSONObject

@CapacitorPlugin(name = "DeviceDiscovery")
class DeviceDiscoveryPlugin : Plugin() {
  private val executor = Executors.newSingleThreadExecutor()
  private val logTag = "DeviceDiscoveryPlugin"
  internal var httpConnectionFactory: (URL) -> HttpURLConnection = { url -> url.openConnection() as HttpURLConnection }

  // Test seam: the real enumeration walks the host's own interfaces, so a test cannot
  // otherwise assert the shape or the order of the LAN sweep.
  internal var lanHostEnumerator: () -> LanHosts = { LanScanPlan.lanHosts(lanInterfaceReader()) }

  internal data class DiscoveryTarget(
    val host: String,
    val port: Int = DEFAULT_HTTP_PORT,
    val source: String,
    // 0 is searched first, with its retries. A higher tier is searched after the tier below it, and only
    // while the caller's deadline allows.
    val tier: Int = 0,
    // The address lies in a block of the phone's own network, whatever name or source the target came by.
    val ownBlock: Boolean = false,
  )

  internal data class DiscoveryCandidate(
    val address: String,
    val host: String?,
    val httpPort: Int,
    val sources: Set<String>,
    val product: String?,
    val firmwareVersion: String?,
    val fpgaVersion: String?,
    val coreVersion: String?,
    val hostname: String?,
    val uniqueId: String?,
    val requiresPassword: Boolean,
    // An Ultimate on Ethernet and Wi-Fi answers on both addresses; the app needs all of them to
    // keep the address it saved instead of whichever probe happened to answer first.
    val addresses: Set<String> = setOf(address),
  )

  internal data class ProbeResult(
    val candidate: DiscoveryCandidate?,
    // Only a timeout is worth a second attempt: a refused connection or an answer will not change.
    val timedOut: Boolean,
  )

  // Runs by rank, then by submission order: every tier's first attempts go ahead of any retry.
  private class ProbeTask(
    private val rank: Int,
    private val sequence: Long,
    private val body: Runnable,
  ) : Runnable, Comparable<ProbeTask> {
    override fun run() = body.run()

    override fun compareTo(other: ProbeTask): Int =
      if (rank != other.rank) rank.compareTo(other.rank) else sequence.compareTo(other.sequence)
  }

  private data class ProbeOutcome(
    val target: DiscoveryTarget,
    val result: ProbeResult,
    val attempt: Int,
  )

  @PluginMethod
  fun discover(call: PluginCall) {
    val knownHosts = parseKnownHosts(call)
    val includeLanScan = call.getBoolean("includeLanScan") ?: true
    val timeoutMs = (call.getInt("timeoutMs") ?: 8_000).coerceIn(1_000, 30_000)
    // A single probe must never be allowed to outlive the whole scan budget, otherwise
    // one slow host can blow the entire deadline and starve every other candidate. Cap
    // the per-probe connect/read timeout to the overall deadline after both are read.
    val connectTimeoutMs = (call.getInt("connectTimeoutMs") ?: 650).coerceIn(200, 5_000).coerceAtMost(timeoutMs)
    val maxConcurrency = (call.getInt("maxConcurrency") ?: 24).coerceIn(1, 64)
    val scanId = call.getString("scanId")?.takeIf { it.isNotBlank() }

    executor.execute {
      val startedAt = System.nanoTime()
      try {
        val targets = buildTargets(knownHosts, includeLanScan)
        val candidates =
          runProbes(targets, timeoutMs, connectTimeoutMs, maxConcurrency) { found ->
            if (scanId != null) candidateEventPublisher(scanId, found)
          }
        val payload = JSObject()
        payload.put("candidates", candidatesToJson(candidates))
        payload.put("scannedHosts", targets.size)
        payload.put("elapsedMs", elapsedMillis(startedAt))
        call.resolve(payload)
      } catch (error: Exception) {
        AppLogger.error(context, logTag, "Device discovery failed", "DeviceDiscoveryPlugin", error)
        call.reject("Device discovery failed: ${error.message}", error)
      }
    }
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
  internal var wifiWithoutInternetReader: () -> Boolean = { readWifiWithoutInternet() }
  internal var linkWithoutInternetReader: () -> String = { readLinkWithoutInternet() }
  internal var wifiSettingsAllowedReader: () -> Boolean = { readWifiSettingsAllowed() }
  internal var networkStatusPublisher: (NetworkStatusSnapshot) -> Unit = { status ->
    notifyListeners(NETWORK_STATUS_EVENT, JSObject().put("supported", true).also { status.writeTo(it) })
  }

  private val bindingChanged: () -> Unit = { scheduleNetworkStatusCheck() }

  override fun load() {
    super.load()
    registerNetworkCallback()
    NetworkBindingEvents.subscribe(bindingChanged)
  }

  override fun handleOnDestroy() {
    NetworkBindingEvents.unsubscribe(bindingChanged)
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
        readWifiWithoutInternet(),
        wifiSettingsAllowedReader(),
        readLinkWithoutInternet(),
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

  // Reported false on failure: the flag only words a hint and chooses no route.
  private fun readWifiWithoutInternet(): Boolean =
    try {
      val manager = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      manager != null && LocalNetworks.wifiWithoutInternet(LocalNetworks.readDefault(manager), LocalNetworks.readAll(manager), C64Target.address)
    } catch (error: Exception) {
      AppLogger.warn(
        context,
        logTag,
        "Failed to read whether the Wi-Fi has no internet; reporting that it has",
        "DeviceDiscoveryPlugin",
        error,
      )
      false
    }

  // Empty on failure and when no network lacks internet; the text then says Wi-Fi.
  private fun readLinkWithoutInternet(): String =
    try {
      val manager = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      manager?.let { LocalNetworks.linkWithoutInternet(LocalNetworks.readDefault(it), LocalNetworks.readAll(it), C64Target.address) }.orEmpty()
    } catch (error: Exception) {
      AppLogger.warn(
        context,
        logTag,
        "Failed to read which network has no internet; reporting none",
        "DeviceDiscoveryPlugin",
        error,
      )
      ""
    }

  // A device policy can forbid changing Wi-Fi; its settings screen then only says so. Reported allowed on
  // failure, because the screen failing to open is handled where it is opened.
  private fun readWifiSettingsAllowed(): Boolean =
    try {
      val users = context?.getSystemService(Context.USER_SERVICE) as? UserManager
      users == null || !users.hasUserRestriction(UserManager.DISALLOW_CONFIG_WIFI)
    } catch (error: Exception) {
      AppLogger.warn(
        context,
        logTag,
        "Failed to read whether changing Wi-Fi is restricted; reporting that it is allowed",
        "DeviceDiscoveryPlugin",
        error,
      )
      true
    }

  internal data class NetworkTransportFlags(
    val vpn: Boolean,
    val wifi: Boolean,
    val ethernet: Boolean,
    val cellular: Boolean,
  ) {
    fun hasPhysicalTransport() = wifi || ethernet || cellular
  }

  private fun transportFlagsOf(capabilities: NetworkCapabilities) =
    NetworkTransportFlags(
      vpn = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN),
      wifi = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI),
      ethernet = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET),
      cellular = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR),
    )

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

  internal fun parseKnownHosts(call: PluginCall): List<String> {
    val array = call.getArray("knownHosts") ?: return emptyList()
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

  internal fun buildTargets(knownHosts: List<String>, includeLanScan: Boolean): List<DiscoveryTarget> {
    val targets = linkedMapOf<String, DiscoveryTarget>()
    val savedCustomPorts = linkedSetOf<Int>()
    knownHosts.forEach { spec ->
      val (host, port) = splitHostAndPort(spec)
      if (host.isBlank()) return@forEach
      if (port != DEFAULT_HTTP_PORT) savedCustomPorts.add(port)
      val target = DiscoveryTarget(host = host, port = port, source = "hostname")
      targets[targetKey(target)] = target
    }
    if (includeLanScan) {
      val lanHosts = lanHostEnumerator()
      // Port 80 covers every stock device and is submitted first: runProbes drains the
      // pool in submission order under one deadline, so widening the sweep to a saved
      // custom port must not push the default sweep past the budget.
      fun addOwnBlockTarget(target: DiscoveryTarget) {
        val key = targetKey(target)
        val existing = targets[key]
        targets[key] = existing?.copy(ownBlock = true) ?: target
      }
      lanHosts.own.forEach { host ->
        addOwnBlockTarget(DiscoveryTarget(host = host, source = LAN_SCAN_SOURCE, ownBlock = true))
      }
      savedCustomPorts.forEach { port ->
        lanHosts.own.forEach { host ->
          addOwnBlockTarget(DiscoveryTarget(host = host, port = port, source = LAN_SCAN_SOURCE, ownBlock = true))
        }
      }
      lanHosts.extended.forEach { host ->
        val target = DiscoveryTarget(host = host, source = LAN_SCAN_SOURCE, tier = 1)
        targets.putIfAbsent(targetKey(target), target)
      }
    }
    return targets.values.toList()
  }

  internal var lanInterfaceReader: () -> List<LanInterface> = { readLanInterfaces() }

  private fun readLanInterfaces(): List<LanInterface> {
    val interfaces = mutableListOf<LanInterface>()
    val kindsByName = readLinkKindsByInterfaceName()
    try {
      Collections.list(NetworkInterface.getNetworkInterfaces()).forEach networkInterfaceLoop@{ networkInterface ->
        if (!networkInterface.isUp || networkInterface.isLoopback || networkInterface.isVirtual) {
          return@networkInterfaceLoop
        }
        val kind = kindsByName[networkInterface.name] ?: LanScanPlan.kindOfInterfaceName(networkInterface.name)
        networkInterface.interfaceAddresses.forEach interfaceAddressLoop@{ interfaceAddress ->
          val address = interfaceAddress.address
          if (address !is Inet4Address || address.isLoopbackAddress || !address.isSiteLocalAddress) {
            return@interfaceAddressLoop
          }
          interfaces.add(LanInterface(networkInterface.name, address, interfaceAddress.networkPrefixLength.toInt(), kind))
        }
      }
    } catch (error: Exception) {
      AppLogger.warn(
        context,
        logTag,
        "Failed to enumerate local network interfaces for device discovery",
        "DeviceDiscoveryPlugin",
        error,
      )
    }
    return interfaces
  }

  // Android knows which transport carries each interface; the interface name only says so for the ones it
  // does not list, such as a hotspot. A failure here leaves the names to decide, which still skips mobile data.
  private fun readLinkKindsByInterfaceName(): Map<String, LanLinkKind> =
    try {
      val manager = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      val kinds = mutableMapOf<String, LanLinkKind>()
      @Suppress("DEPRECATION")
      manager?.allNetworks?.forEach { network ->
        val name = manager.getLinkProperties(network)?.interfaceName ?: return@forEach
        val capabilities = manager.getNetworkCapabilities(network) ?: return@forEach
        kinds[name] =
          LanScanPlan.kindOfTransport(
            transportFlagsOf(capabilities),
          )
      }
      kinds
    } catch (error: Exception) {
      AppLogger.warn(
        context,
        logTag,
        "Failed to read which network carries each interface; judging by interface name",
        "DeviceDiscoveryPlugin",
        error,
      )
      emptyMap()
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

  /** What a search whose own block stayed silent may take in all: three times the caller's budget, at most 30 s. */
  internal fun extendedDeadlineMs(timeoutMs: Int): Int =
    (timeoutMs * EXTENDED_DEADLINE_PERCENT / 100).coerceAtMost(MAX_SEARCH_DEADLINE_MS).coerceAtLeast(timeoutMs)

  /** Sized for the whole plan inside the longest deadline it may get; with further blocks at most 40 workers. */
  internal fun probeWorkers(
    targets: List<DiscoveryTarget>,
    timeoutMs: Int,
    connectTimeoutMs: Int,
    maxConcurrency: Int,
  ): Int {
    val furtherBlocks = targets.any { it.tier > 0 }
    val deadlineMs = if (furtherBlocks) extendedDeadlineMs(timeoutMs) else timeoutMs
    val workers = effectiveConcurrency(targets.size, deadlineMs, connectTimeoutMs, maxConcurrency)
    return if (furtherBlocks) workers.coerceAtMost(MAX_FURTHER_BLOCKS_CONCURRENCY.coerceAtLeast(maxConcurrency)) else workers
  }

  internal fun runProbes(
    targets: List<DiscoveryTarget>,
    timeoutMs: Int,
    connectTimeoutMs: Int,
    maxConcurrency: Int,
    onCandidate: (DiscoveryCandidate) -> Unit = {},
  ): List<DiscoveryCandidate> {
    if (targets.isEmpty()) return emptyList()

    val workers = probeWorkers(targets, timeoutMs, connectTimeoutMs, maxConcurrency)
    // Daemon workers: `HttpURLConnection.connect()` does not respond to the interrupt
    // that `shutdownNow()` sends, so a worker probing a dead host keeps running until its
    // own connect/read timeout elapses. Daemon threads can't keep the process alive or
    // accumulate as non-daemon stragglers across repeated scans (startup + rediscovery).
    val probePool =
      ThreadPoolExecutor(workers, workers, 0L, TimeUnit.MILLISECONDS, PriorityBlockingQueue<Runnable>()) { runnable ->
        Thread(runnable, "device-discovery-probe").apply { isDaemon = true }
      }
    val outcomes = LinkedBlockingQueue<ProbeOutcome>()
    val sequence = AtomicLong()
    val startedAt = System.nanoTime()
    var deadline = startedAt + TimeUnit.MILLISECONDS.toNanos(timeoutMs.toLong())
    var pending = 0

    fun submit(target: DiscoveryTarget, attempt: Int) {
      val body = Runnable {
        val result =
          try {
            probeOutcome(target, connectTimeoutMs)
          } catch (error: Exception) {
            AppLogger.warn(context, logTag, "Device discovery probe crashed for ${target.host}", "DeviceDiscoveryPlugin", error)
            ProbeResult(candidate = null, timedOut = false)
          }
        outcomes.add(ProbeOutcome(target, result, attempt))
      }
      probePool.execute(ProbeTask(attempt * RETRY_RANK_STEP + target.tier, sequence.getAndIncrement(), body))
      pending += 1
    }

    targets.forEach { target -> submit(target, attempt = 0) }

    val candidatesByKey = linkedMapOf<String, MutableList<DiscoveryCandidate>>()
    var retried = 0
    var firstBlockAttemptsOpen = targets.count { it.tier == 0 }
    var extensionDecided = targets.none { it.tier > 0 }
    var ownBlockAnswered = false

    // The further blocks only get more time when the own block has not produced a C64 by the end of its first
    // attempts or by the caller's deadline, whichever comes first. A saved name that is not in the own block does not count.
    fun decideExtension() {
      extensionDecided = true
      if (!ownBlockAnswered) {
        deadline = startedAt + TimeUnit.MILLISECONDS.toNanos(extendedDeadlineMs(timeoutMs).toLong())
      }
    }

    try {
      while (pending > 0) {
        val remainingNanos = deadline - System.nanoTime()
        val outcome = if (remainingNanos > 0L) outcomes.poll(remainingNanos, TimeUnit.NANOSECONDS) else null
        if (outcome == null) {
          if (extensionDecided) break
          decideExtension()
          continue
        }
        pending -= 1
        if (outcome.result.timedOut && outcome.attempt == 0) {
          submit(outcome.target, attempt = 1)
          retried += 1
        }
        if (outcome.attempt == 0 && outcome.target.tier == 0) firstBlockAttemptsOpen -= 1
        outcome.result.candidate?.let { candidate ->
          if (outcome.target.ownBlock) ownBlockAnswered = true
          reportCandidate(candidate, onCandidate)
          candidatesByKey.getOrPut(candidateGroupKey(candidate)) { mutableListOf() }.add(candidate)
        }
        if (!extensionDecided && firstBlockAttemptsOpen == 0) decideExtension()
      }
    } catch (error: Exception) {
      AppLogger.warn(context, logTag, "Device discovery probe loop failed", "DeviceDiscoveryPlugin", error)
    } finally {
      probePool.shutdownNow()
    }
    Log.d(logTag, "Device discovery probed ${targets.size} targets, retried $retried that timed out")

    return candidatesByKey.values.map { group -> mergeCandidateGroup(group) }
  }

  // A failure to report early must not cost the search its result.
  private fun reportCandidate(candidate: DiscoveryCandidate, onCandidate: (DiscoveryCandidate) -> Unit) {
    try {
      onCandidate(candidate)
    } catch (error: Exception) {
      AppLogger.warn(context, logTag, "Failed to report a device found by discovery", "DeviceDiscoveryPlugin", error)
    }
  }

  // The user can set the unique id, so two Ultimates may share one; the hostname (MAC-derived by
  // default) must match too before two answers are treated as one device on two addresses.
  internal fun candidateGroupKey(candidate: DiscoveryCandidate): String {
    val uniqueId = candidate.uniqueId?.trim()?.lowercase().orEmpty()
    val hostname = candidate.hostname?.trim()?.lowercase().orEmpty()
    if (uniqueId.isEmpty() || hostname.isEmpty()) return "address:${candidate.address}"
    return "id:$uniqueId@$hostname"
  }

  // Merged in a fixed order rather than completion order, so the primary address of a device that
  // answers on two addresses is the same on every scan: a known host first, then the lowest address.
  internal fun mergeCandidateGroup(group: List<DiscoveryCandidate>): DiscoveryCandidate =
    group
      .sortedWith(compareBy<DiscoveryCandidate>({ "hostname" !in it.sources }, { it.address }, { it.httpPort }))
      .reduce { left, right -> mergeCandidate(left, right) }

  internal fun probeOutcome(target: DiscoveryTarget, connectTimeoutMs: Int): ProbeResult {
    var timedOut = false
    val candidate = probeCandidate(target, connectTimeoutMs) { timedOut = true }
    return ProbeResult(candidate, timedOut)
  }

  private fun probeCandidate(target: DiscoveryTarget, connectTimeoutMs: Int, onTimeout: () -> Unit): DiscoveryCandidate? {
    // Captured outside the try body (and disconnected in `finally` below) so
    // an exception thrown while reading the response body - not just the
    // explicit success/4xx paths - still releases the socket/FD. A device
    // dropping mid-body under load previously leaked the connection on every
    // such probe, accumulating during repeated rediscovery. See HARD9-076.
    var openedConnection: HttpURLConnection? = null
    var connected = false
    return try {
      val url = URL("http://${target.host}:${target.port}/v1/info")
      val connection = httpConnectionFactory(url)
      openedConnection = connection
      connection.connectTimeout = connectTimeoutMs
      connection.readTimeout = connectTimeoutMs
      connection.requestMethod = "GET"
      connection.instanceFollowRedirects = false
      connection.useCaches = false
      connection.connect()
      connected = true

      // Resolve the IP only after a successful connect. The host is reachable at
      // this point and the platform resolver cache is warm, so we avoid the extra
      // pre-connect InetAddress.getByName() lookup — a non-interruptible call that
      // could otherwise block a probe worker thread on a slow/failing DNS resolver
      // for a named host (e.g. u64/c64u) that never answers.
      val resolvedAddress = resolveHostAddress(target.host)

      val responseCode = connection.responseCode
      // A password-protected Ultimate gates every /v1/* route behind the `X-Password`
      // header, so an unauthenticated discovery probe is answered with 401 Unauthorized
      // OR 403 Forbidden — current firmware returns 403 with a `{"errors":["Forbidden."]}`
      // body (see 1541ultimate/software/api/routes.h). Either way the device is present
      // and reachable; surface it as a candidate that needs a password so the app can
      // prompt for one instead of silently dropping the device from discovery.
      if (responseCode == HttpURLConnection.HTTP_UNAUTHORIZED ||
        responseCode == HttpURLConnection.HTTP_FORBIDDEN
      ) {
        val errorBody = readErrorBody(connection)
        connection.disconnect()
        // 401 on /v1/info is Ultimate-specific enough to accept on its own. 403 is far
        // more common from generic web servers/proxies, so only accept it when the body
        // carries the Ultimate's JSON error envelope — otherwise discovery would pollute
        // the list with unrelated devices.
        if (responseCode == HttpURLConnection.HTTP_FORBIDDEN && !looksLikeUltimateErrorBody(errorBody)) {
          return null
        }
        return passwordProtectedCandidate(target, resolvedAddress)
      }
      if (responseCode !in 200..299) {
        connection.disconnect()
        return null
      }

      val payload =
        BufferedReader(InputStreamReader(connection.inputStream, StandardCharsets.UTF_8)).use { reader ->
          reader.readText()
        }
      connection.disconnect()

      val info = JSONObject(payload)
      val product = info.optString("product").takeIf { it.isNotBlank() }
      if (!isUltimateProduct(product)) return null

      DiscoveryCandidate(
        address = resolvedAddress,
        host = target.host.takeUnless { isIpv4Literal(it) },
        httpPort = target.port,
        sources = setOf(target.source),
        product = product,
        firmwareVersion = info.optString("firmware_version").takeIf { it.isNotBlank() },
        fpgaVersion = info.optString("fpga_version").takeIf { it.isNotBlank() },
        coreVersion = info.optString("core_version").takeIf { it.isNotBlank() },
        hostname = info.optString("hostname").takeIf { it.isNotBlank() },
        uniqueId = info.optString("unique_id").takeIf { it.isNotBlank() },
        requiresPassword = false,
      )
    } catch (error: Exception) {
      if (error is SocketTimeoutException && !connected) onTimeout()
      if (isExpectedProbeMiss(error)) {
        // An ordinary LAN scan probes hundreds of IPs/hostnames that never answer —
        // refused connections, timeouts, and DNS failures are EXPECTED misses, not
        // actionable warnings. Logging each one with a full stack trace floods package
        // logcat (and hides real issues). Demote the common cases to a one-line debug note.
        Log.d(
          logTag,
          "Device discovery probe miss for ${target.host}:${target.port}: ${error::class.java.simpleName}",
        )
      } else {
        // A non-network failure (e.g. malformed JSON from a host that DID answer
        // /v1/info with a 2xx) is unexpected and could mask a real discovery bug,
        // so keep the message and stack trace at warning level.
        Log.w(
          logTag,
          "Unexpected device discovery probe failure for ${target.host}:${target.port}",
          error,
        )
      }
      null
    } finally {
      // Also covers the explicit-disconnect paths above (HttpURLConnection.disconnect()
      // is idempotent) - this is the only path that reliably runs when an exception is
      // thrown while reading the response body, which the try body's explicit calls
      // never reach.
      openedConnection?.disconnect()
    }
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

  private fun passwordProtectedCandidate(target: DiscoveryTarget, resolvedAddress: String): DiscoveryCandidate {
    val namedHost = target.host.takeUnless { isIpv4Literal(it) }
    return DiscoveryCandidate(
      address = resolvedAddress,
      host = namedHost,
      httpPort = target.port,
      sources = setOf(target.source),
      product = "C64 Ultimate",
      firmwareVersion = null,
      fpgaVersion = null,
      coreVersion = null,
      hostname = namedHost,
      uniqueId = null,
      requiresPassword = true,
    )
  }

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
    // The Ultimate REST API replies with a JSON envelope `{"errors":[...]}` even for auth
    // failures; a generic 403 page (HTML, proxy text) will not parse to that shape.
    return runCatching { JSONObject(trimmed).has("errors") }.getOrDefault(false)
  }

  internal fun resolveHostAddress(host: String): String =
    runCatching { InetAddress.getByName(host).hostAddress }.getOrNull()?.takeIf { it.isNotBlank() } ?: host

  internal fun isUltimateProduct(product: String?): Boolean {
    val normalized = product?.trim()?.lowercase() ?: return false
    return normalized.contains("ultimate") || normalized == "c64u"
  }

  internal fun mergeCandidate(left: DiscoveryCandidate, right: DiscoveryCandidate): DiscoveryCandidate {
    return left.copy(
      address = left.address.ifBlank { right.address },
      host = left.host ?: right.host,
      httpPort = left.httpPort,
      sources = left.sources + right.sources,
      product = left.product ?: right.product,
      firmwareVersion = left.firmwareVersion ?: right.firmwareVersion,
      fpgaVersion = left.fpgaVersion ?: right.fpgaVersion,
      coreVersion = left.coreVersion ?: right.coreVersion,
      hostname = left.hostname ?: right.hostname,
      uniqueId = left.uniqueId ?: right.uniqueId,
      requiresPassword = left.requiresPassword || right.requiresPassword,
      addresses = (left.addresses + right.addresses).filter { it.isNotBlank() }.toSortedSet(),
    )
  }

  internal fun candidatesToJson(candidates: List<DiscoveryCandidate>): JSArray {
    val array = JSArray()
    candidates.forEach { candidate -> array.put(candidateToJson(candidate)) }
    return array
  }

  internal fun candidateToJson(candidate: DiscoveryCandidate): JSObject {
    val sources = JSArray()
    candidate.sources.forEach { source -> sources.put(source) }
    val item = JSObject()
    item.put("address", candidate.address)
    item.put("host", candidate.host)
    item.put("httpPort", candidate.httpPort)
    item.put("source", sources)
    item.put("product", candidate.product)
    item.put("firmwareVersion", candidate.firmwareVersion)
    item.put("fpgaVersion", candidate.fpgaVersion)
    item.put("coreVersion", candidate.coreVersion)
    item.put("hostname", candidate.hostname)
    item.put("uniqueId", candidate.uniqueId)
    item.put("requiresPassword", candidate.requiresPassword)
    val addresses = JSArray()
    candidate.addresses.sorted().forEach { address -> addresses.put(address) }
    item.put("addresses", addresses)
    return item
  }

  internal fun targetKey(target: DiscoveryTarget): String {
    return "${target.host.trim().lowercase()}:${target.port}"
  }

  internal fun isIpv4Literal(value: String): Boolean {
    return Regex("^\\d{1,3}(?:\\.\\d{1,3}){3}$").matches(value)
  }

  internal fun ipv4ToInt(bytes: ByteArray): Int {
    return ((bytes[0].toInt() and 0xff) shl 24) or
      ((bytes[1].toInt() and 0xff) shl 16) or
      ((bytes[2].toInt() and 0xff) shl 8) or
      (bytes[3].toInt() and 0xff)
  }

  internal fun intToIpv4(value: Int): String {
    return listOf(
      (value ushr 24) and 0xff,
      (value ushr 16) and 0xff,
      (value ushr 8) and 0xff,
      value and 0xff,
    ).joinToString(".")
  }

  private fun elapsedMillis(startedAt: Long): Long {
    return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt)
  }

  internal companion object {
    internal const val DEFAULT_HTTP_PORT = 80
    internal const val MAX_PROBE_CONCURRENCY = 64
    // Leave headroom in the deadline for probes that are slower than the connect timeout
    // and for the completion loop itself.
    internal const val PROBE_BUDGET_PERCENT = 80
    internal const val EXTENDED_DEADLINE_PERCENT = 300
    internal const val MAX_FURTHER_BLOCKS_CONCURRENCY = 40
    private const val LAN_SCAN_SOURCE = "lan-scan"
    internal const val MAX_SEARCH_DEADLINE_MS = 30_000
    private const val RETRY_RANK_STEP = 100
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
