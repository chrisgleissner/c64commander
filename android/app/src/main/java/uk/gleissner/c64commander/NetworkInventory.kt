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
import android.net.NetworkCapabilities
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.Collections

/** What the phone's networks are: the interfaces a LAN search may use, and the Android network behind each. */
internal class NetworkInventory(private val context: Context?, private val warn: (String, Throwable?) -> Unit) {
  fun identNetworks(lanInterfaces: List<LanInterface>): List<IdentNetwork> {
    val networks = androidNetworksByInterfaceName()
    return LanScanPlan.chooseInterfaces(lanInterfaces)
      .filter { it.prefixLength in MIN_IDENT_PREFIX..MAX_IDENT_PREFIX }
      .map { IdentNetwork(it.name, it.address, it.prefixLength, networks[it.name]) }
      .distinctBy { it.address }
      .onEach {
        if (it.network == null) {
          warn("No Android network is known for ${it.name}; its ident broadcast is bound by source address only", null)
        }
      }
  }

  /** Reads the networks once; the result names the local network an address has to be asked through, if any. */
  fun localRoutes(): (Inet4Address) -> Network? =
    try {
      val manager = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      val default = manager?.let { LocalNetworks.readDefault(it) }
      val all = manager?.let { LocalNetworks.readAll(it) }.orEmpty()
      val route: (Inet4Address) -> Network? = { LocalNetworks.routeTo(it, default, all) }
      route
    } catch (error: Exception) {
      warn("Failed to read the local networks; the search follows the default network", error)
      val none: (Inet4Address) -> Network? = { null }
      none
    }

  // The network an interface belongs to decides where Android routes a socket, which a source address does not.
  private fun androidNetworksByInterfaceName(): Map<String, Network> =
    try {
      val manager = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      val networks = mutableMapOf<String, Network>()
      @Suppress("DEPRECATION")
      manager?.allNetworks?.forEach { network ->
        manager.getLinkProperties(network)?.interfaceName?.let { networks[it] = network }
      }
      networks
    } catch (error: Exception) {
      warn("Failed to read the Android networks for the ident broadcast", error)
      emptyMap()
    }

  fun lanInterfaces(): List<LanInterface> {
    val interfaces = mutableListOf<LanInterface>()
    val kindsByName = linkKindsByInterfaceName()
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
      warn("Failed to enumerate local network interfaces for device discovery", error)
    }
    return interfaces
  }

  // Android knows which transport carries each interface; the interface name only says so for the ones it
  // does not list, such as a hotspot. A failure here leaves the names to decide, which still skips mobile data.
  private fun linkKindsByInterfaceName(): Map<String, LanLinkKind> =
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
      warn("Failed to read which network carries each interface; judging by interface name", error)
      emptyMap()
    }

  private companion object {
    const val MIN_IDENT_PREFIX = 8
    const val MAX_IDENT_PREFIX = 30
  }
}

internal fun transportFlagsOf(capabilities: NetworkCapabilities) =
  DeviceDiscoveryPlugin.NetworkTransportFlags(
    vpn = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN),
    wifi = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI),
    ethernet = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET),
    cellular = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR),
  )
