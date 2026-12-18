/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import java.net.Inet4Address
import java.util.Locale

/**
 * ETHERNET and WIFI are searched first, UNKNOWN (a hotspot, a tethering or container interface) after them, and
 * EXCLUDED is known not to hold a C64: mobile data and VPN tunnels.
 */
internal enum class LanLinkKind { ETHERNET, WIFI, UNKNOWN, EXCLUDED }

internal data class LanInterface(
  val name: String,
  val address: Inet4Address,
  val prefixLength: Int,
  val kind: LanLinkKind,
)

/** Which networks a LAN search covers, and in which order. */
internal object LanScanPlan {
  private const val BLOCK_SIZE = 256L
  private const val ADDRESS_MASK = 0xFFFFFFFFL

  /**
   * How many addresses the own blocks of all networks may hold: two /24 blocks, one for Ethernet and one for
   * Wi-Fi. Networks are added best kind first, so an interface of unknown kind only takes what is left and can
   * neither crowd out the Wi-Fi block nor make the worker pool grow beyond what two real networks need.
   */
  const val OWN_HOSTS_LIMIT = 2 * 253

  private val EXCLUDED_NAME_PREFIXES = listOf("rmnet", "ccmni", "pdp", "tun", "ppp", "wg", "ipsec", "dummy")

  /**
   * A VPN is the tunnel, not the network the C64 sits on, so it is skipped; the Wi-Fi or Ethernet network
   * beneath it is a network of its own and is searched. Mobile data never holds a C64. A transport that is
   * neither, such as Bluetooth tethering, is not known to be wrong and is searched last.
   */
  fun kindOfTransport(flags: DeviceDiscoveryPlugin.NetworkTransportFlags): LanLinkKind =
    when {
      flags.vpn -> LanLinkKind.EXCLUDED
      flags.ethernet -> LanLinkKind.ETHERNET
      flags.wifi -> LanLinkKind.WIFI
      flags.cellular -> LanLinkKind.EXCLUDED
      else -> LanLinkKind.UNKNOWN
    }

  /**
   * For an interface Android reports no network for, such as a hotspot or a USB Ethernet adapter. Only the names
   * of mobile data and tunnels are known to be wrong; any other name may be a network a C64 sits on.
   */
  fun kindOfInterfaceName(name: String): LanLinkKind {
    val lower = name.lowercase(Locale.ROOT)
    return when {
      EXCLUDED_NAME_PREFIXES.any { lower.startsWith(it) } -> LanLinkKind.EXCLUDED
      lower.startsWith("eth") || lower.startsWith("en") -> LanLinkKind.ETHERNET
      lower.startsWith("wlan") || lower.startsWith("swlan") || lower.startsWith("ap") -> LanLinkKind.WIFI
      else -> LanLinkKind.UNKNOWN
    }
  }

  /**
   * Wired before wireless, then interfaces of unknown kind, so the likeliest network is searched first. Only
   * networks in the private address ranges are searched: a public address belongs to a network the phone does
   * not own.
   */
  fun chooseInterfaces(interfaces: List<LanInterface>): List<LanInterface> =
    interfaces
      .filter { it.kind != LanLinkKind.EXCLUDED && it.address.isSiteLocalAddress }
      .sortedBy { it.kind.ordinal }

  /** The usable addresses of the network, the network and broadcast addresses excluded. */
  private fun usableRange(address: Long, prefixLength: Int): LongRange {
    val prefix = prefixLength.coerceIn(0, 32)
    val mask = if (prefix == 0) 0L else (ADDRESS_MASK shl (32 - prefix)) and ADDRESS_MASK
    val network = address and mask
    val broadcast = network or (mask.inv() and ADDRESS_MASK)
    return when {
      prefix >= 32 -> LongRange.EMPTY
      prefix == 31 -> network..broadcast
      else -> (network + 1)..(broadcast - 1)
    }
  }

  private fun blockHosts(blockStart: Long, usable: LongRange, self: Long, skipEdges: Boolean): List<Long> {
    val first = maxOf(blockStart + if (skipEdges) 1 else 0, usable.first)
    val last = minOf(blockStart + BLOCK_SIZE - 1 - if (skipEdges) 1 else 0, usable.last)
    if (first > last) return emptyList()
    return (first..last).filter { it != self }
  }

  /** The phone's own /24 block of a network, or the whole network when that is smaller, without the phone itself. */
  private fun ownBlockHosts(lanInterface: LanInterface): List<Long> {
    val self = ipv4ToLong(lanInterface.address)
    val usable = usableRange(self, lanInterface.prefixLength)
    val largerThanBlock = lanInterface.prefixLength < 24
    return blockHosts(self and (BLOCK_SIZE - 1).inv(), usable, self, skipEdges = largerThanBlock)
  }

  /**
   * The own block of each network, up to [OWN_HOSTS_LIMIT] addresses in all. A network larger than /24 is searched
   * only in the block the phone sits in, and no address outside a network is ever planned.
   */
  fun lanHosts(interfaces: List<LanInterface>, ownLimit: Int = OWN_HOSTS_LIMIT): List<String> {
    val hosts = linkedSetOf<String>()
    chooseInterfaces(interfaces).forEach { lanInterface ->
      ownBlockHosts(lanInterface).forEach { if (hosts.size < ownLimit) hosts.add(longToIpv4(it)) }
    }
    return hosts.toList()
  }

  fun ipv4ToLong(address: Inet4Address): Long =
    address.address.fold(0L) { value, byte -> (value shl 8) or (byte.toLong() and 0xff) }

  fun longToIpv4(value: Long): String =
    listOf(24, 16, 8, 0).joinToString(".") { shift -> ((value shr shift) and 0xff).toString() }
}
