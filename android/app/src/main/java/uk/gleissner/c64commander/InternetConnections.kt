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
import android.net.Network
import java.io.IOException
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.URL
import java.net.UnknownHostException

/**
 * Connections to the internet. While the app is bound to a local network (see [LocalNetworkBinder]) a plain
 * `URL.openConnection` goes there and finds no internet, so a connection is opened on the network Android uses by
 * default, whether the app is bound or not and so also when it becomes bound while the connection is made.
 *
 * A destination on loopback stays on the process route. A destination on a local network, such as a configured
 * mirror, is opened explicitly on the local network that holds its address: the address itself decides, whether
 * it is typed as an address or is the answer of that network's DNS to a name. A local destination that no local
 * network holds fails while mobile data is the default, because mobile data cannot reach it and a connection
 * there would only expose the request.
 */
internal object InternetConnections {
  /**
   * Opens [url]. A name that does not look local is first looked up on the default network; when that network
   * does not know it (mobile data does not know a name of the home network) and [askLocalNetworks] is set, the
   * local networks are asked, so every transport reaches such a name alike. The caller clears [askLocalNetworks]
   * for the target of a redirect, which the server chose and which must not be looked up on the home network.
   */
  fun open(manager: ConnectivityManager?, url: URL, askLocalNetworks: Boolean = true): HttpURLConnection {
    val host = hostOf(url)
    if (isLoopback(host)) return url.openConnection() as HttpURLConnection
    val failures = mutableListOf<Exception>()
    if (isLocalDestination(url)) return openLocal(manager, url, failures) ?: throw noLocalRoute(host, failures)
    val defaultNetwork = manager?.activeNetwork
    val unknown = if (askLocalNetworks && manager != null && defaultNetwork != null) unknownTo(manager, defaultNetwork, host) else null
    if (unknown != null) return openLocal(manager, url, failures) ?: throw unknown.also { error -> failures.forEach(error::addSuppressed) }
    return (defaultNetwork?.openConnection(url) ?: url.openConnection()) as HttpURLConnection
  }

  fun open(context: Context?, url: URL, askLocalNetworks: Boolean = true): HttpURLConnection =
    open(context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager, url, askLocalNetworks)

  /** The failure of the default network to resolve [host], while that network is mobile data; null when it resolves. */
  private fun unknownTo(manager: ConnectivityManager, default: Network, host: String): UnknownHostException? {
    if (C64Addresses.literal(host) != null || host.contains(':')) return null
    if (!LocalNetworks.needsLocalBinding(LocalNetworks.readDefault(manager))) return null
    return try {
      default.getAllByName(host)
      null
    } catch (error: UnknownHostException) {
      error
    }
  }

  private fun noLocalRoute(host: String, failures: List<Exception>) =
    IOException("No local network holds $host, and mobile data cannot reach it, so the request is not sent").also { error ->
      failures.forEach(error::addSuppressed)
    }

  private fun openLocal(manager: ConnectivityManager?, url: URL, failures: MutableList<Exception>): HttpURLConnection? {
    val host = hostOf(url)
    val local = manager?.let { holder(it, host, failures) }
    if (local != null) return local.openConnection(url) as HttpURLConnection
    val defaultFacts = manager?.let { LocalNetworks.readDefault(it) }
    return if (manager == null || !LocalNetworks.needsLocalBinding(defaultFacts)) url.openConnection() as HttpURLConnection else null
  }

  /** The local network that holds [host]: it contains the literal address, or its DNS resolves the name to one. */
  private fun holder(manager: ConnectivityManager, host: String, failures: MutableList<Exception>): Network? {
    val literal = C64Addresses.literal(host)
    val candidates = LocalNetworks.candidates(LocalNetworks.readAll(manager))
    if (literal != null) return LocalNetworks.candidatesContaining(candidates, literal).firstOrNull()?.network
    return candidates.firstOrNull { facts -> resolvesOnto(facts, host, failures) }?.network
  }

  private fun resolvesOnto(facts: NetworkFacts<Network>, host: String, failures: MutableList<Exception>): Boolean =
    try {
      (facts.network.getAllByName(host) ?: emptyArray()).filterIsInstance<Inet4Address>().any { answer -> facts.subnets.any { it.contains(answer) } }
    } catch (error: UnknownHostException) {
      failures.add(error)
      false
    }

  private fun hostOf(url: URL) = url.host.lowercase().removeSurrounding("[", "]").trimEnd('.')

  private fun isLoopback(host: String) = host == "localhost" || host == "::1" || C64Addresses.literal(host)?.isLoopbackAddress == true

  private val LOCAL_SUFFIXES = listOf(".local", ".lan", ".home.arpa", ".internal", ".localdomain")

  /** Loopback, private and link-local addresses, `localhost`, and names that no public DNS knows by their spelling. */
  fun isLocalDestination(url: URL): Boolean {
    val host = hostOf(url)
    if (isLoopback(host) || !host.contains('.') && !host.contains(':')) return true
    if (LOCAL_SUFFIXES.any { host.endsWith(it) }) return true
    C64Addresses.literal(host)?.let { return it.isSiteLocalAddress || it.isLinkLocalAddress || isCarrierGradeNat(it.address) }
    return host.contains(':') && isLocalIpv6(host)
  }

  /** The shared address space of 100.64.0.0/10, which some home routers use inside their network. */
  private fun isCarrierGradeNat(address: ByteArray) = (address[0].toInt() and 0xff) == 100 && (address[1].toInt() and 0xc0) == 64

  /** Unique local (fc00::/7) and link-local (fe80::/10) IPv6 literals. */
  private fun isLocalIpv6(host: String): Boolean {
    val first = host.substringBefore(':').ifEmpty { return false }.toIntOrNull(16) ?: return false
    return (first and 0xfe00) == 0xfc00 || (first and 0xffc0) == 0xfe80
  }
}
