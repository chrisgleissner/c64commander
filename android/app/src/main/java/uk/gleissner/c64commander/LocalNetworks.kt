/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import java.net.Inet4Address

/** An IPv4 address of a network together with the length of that network's prefix. */
internal data class Ipv4Subnet(val address: Inet4Address, val prefixLength: Int) {
  fun contains(other: Inet4Address): Boolean {
    val mask = if (prefixLength <= 0) 0 else -1 shl (32 - prefixLength.coerceAtMost(32))
    return (asInt(address) and mask) == (asInt(other) and mask)
  }

  private fun asInt(value: Inet4Address) = value.address.fold(0) { acc, byte -> (acc shl 8) or (byte.toInt() and 0xff) }
}

/** What Android says about one network, without the platform handle so that the rules below run on the JVM. */
internal data class NetworkFacts<N>(
  val network: N,
  val flags: DeviceDiscoveryPlugin.NetworkTransportFlags,
  val validated: Boolean,
  val siteLocalIpv4: Boolean,
  val subnets: List<Ipv4Subnet> = emptyList(),
)

/** The Wi-Fi and Ethernet networks a C64 can sit on, and the one case where Android does not use them by default. */
internal object LocalNetworks {
  /** A VPN is a tunnel over some other network, never the network the C64 is on. */
  fun <N> isLocalLink(facts: NetworkFacts<N>) = !facts.flags.vpn && (facts.flags.wifi || facts.flags.ethernet)

  /** Wired before wireless, as the search orders them; a network without a private IPv4 address cannot hold a C64. */
  fun <N> candidates(all: List<NetworkFacts<N>>): List<NetworkFacts<N>> =
    all.filter { isLocalLink(it) && it.siteLocalIpv4 }.sortedBy { if (it.flags.ethernet) 0 else 1 }

  /** The candidates whose own IPv4 prefix contains [c64], so a C64 is only looked for on the network it is on. */
  fun <N> candidatesContaining(all: List<NetworkFacts<N>>, c64: Inet4Address): List<NetworkFacts<N>> =
    candidates(all).filter { facts -> facts.subnets.any { it.contains(c64) } }

  /** Mobile data is the default, or Android has no default at all, so that nothing else carries local traffic. */
  fun <N> needsLocalBinding(default: NetworkFacts<N>?) = default == null || isMobile(default)

  fun <N> isMobile(facts: NetworkFacts<N>?) =
    facts != null && !facts.flags.vpn && facts.flags.cellular && !facts.flags.wifi && !facts.flags.ethernet

  /**
   * Android keeps a network that failed its internet check but does not use it as the default while mobile data
   * has internet, so requests that follow the default network go to mobile data.
   */
  fun <N> wifiWithoutInternet(default: NetworkFacts<N>?, all: List<NetworkFacts<N>>, c64: Inet4Address? = null): Boolean =
    linkWithoutInternet(default, all, c64) != null

  /**
   * "ethernet" or "wifi" for the network that [wifiWithoutInternet] is about. With the address of the C64 that is
   * the network the binder binds to, the first one that contains it; without it, the first one that lacks internet.
   */
  fun <N> linkWithoutInternet(default: NetworkFacts<N>?, all: List<NetworkFacts<N>>, c64: Inet4Address? = null): String? {
    if (!isMobile(default)) return null
    val network =
      if (c64 == null) candidates(all).firstOrNull { !it.validated } else candidatesContaining(all, c64).firstOrNull()
    if (network == null || network.validated) return null
    return if (network.flags.ethernet) LINK_ETHERNET else LINK_WIFI
  }

  const val LINK_WIFI = "wifi"
  const val LINK_ETHERNET = "ethernet"

  @Suppress("DEPRECATION")
  fun readAll(manager: ConnectivityManager): List<NetworkFacts<Network>> =
    manager.allNetworks.mapNotNull { network -> read(manager, network) }

  fun read(manager: ConnectivityManager, network: Network): NetworkFacts<Network>? {
    val capabilities = manager.getNetworkCapabilities(network) ?: return null
    val addresses = manager.getLinkProperties(network)?.linkAddresses.orEmpty()
    return NetworkFacts(
      network = network,
      flags =
        DeviceDiscoveryPlugin.NetworkTransportFlags(
          vpn = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN),
          wifi = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI),
          ethernet = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET),
          cellular = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR),
        ),
      validated = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED),
      siteLocalIpv4 = addresses.any { (it.address as? Inet4Address)?.isSiteLocalAddress == true },
      subnets = addresses.mapNotNull { link -> (link.address as? Inet4Address)?.let { Ipv4Subnet(it, link.prefixLength) } },
    )
  }

  /** The network the app's own traffic leaves on: the one it is bound to, else the system default. */
  fun networkTheAppUses(manager: ConnectivityManager): Network? =
    manager.boundNetworkForProcess?.takeIf { manager.getNetworkCapabilities(it) != null } ?: manager.activeNetwork

  fun readDefault(manager: ConnectivityManager): NetworkFacts<Network>? =
    manager.activeNetwork?.let { read(manager, it) }
}
