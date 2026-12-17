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

internal enum class LanLinkKind { ETHERNET, WIFI, OTHER }

internal data class LanInterface(
  val name: String,
  val address: Inet4Address,
  val prefixLength: Int,
  val kind: LanLinkKind,
)

/**
 * The addresses of a LAN search. [own] is the phone's own /24 block of every searched network, probed first and
 * sized as it always was. [extended] holds the rest of a network larger than /24, nearest block first.
 */
internal data class LanHosts(val own: List<String>, val extended: List<String> = emptyList())

/** Which networks a LAN search covers, and in which order. */
internal object LanScanPlan {
  private const val BLOCK_SIZE = 256L
  private const val ADDRESS_MASK = 0xFFFFFFFFL

  /**
   * How many addresses beyond the own blocks one search may queue: three further /24 blocks, which covers a
   * /22 completely. The workers probe about 330 silent addresses in a caller's 8 s budget, and an address that
   * refuses at once costs almost nothing, so a longer queue would only be cut by the deadline. The cost of a
   * longer queue is that the first-queued blocks are the likeliest to hold the C64, so the order matters
   * more than the limit.
   */
  const val EXTENDED_HOSTS_LIMIT = 3 * 256

  /**
   * A VPN is the tunnel, not the network the C64 sits on, so it is skipped; the Wi-Fi or Ethernet network
   * beneath it is a network of its own and is searched. Mobile data never holds a C64.
   */
  fun kindOfTransport(flags: DeviceDiscoveryPlugin.NetworkTransportFlags): LanLinkKind =
    when {
      flags.vpn -> LanLinkKind.OTHER
      flags.ethernet -> LanLinkKind.ETHERNET
      flags.wifi -> LanLinkKind.WIFI
      else -> LanLinkKind.OTHER
    }

  /** For an interface Android reports no network for, such as a hotspot or a USB Ethernet adapter. */
  fun kindOfInterfaceName(name: String): LanLinkKind {
    val lower = name.lowercase(Locale.ROOT)
    return when {
      lower.startsWith("eth") || lower.startsWith("en") -> LanLinkKind.ETHERNET
      lower.startsWith("wlan") || lower.startsWith("swlan") || lower.startsWith("ap") -> LanLinkKind.WIFI
      else -> LanLinkKind.OTHER
    }
  }

  /** Wired before wireless, so the network most likely to hold a fixed C64 is searched first. */
  fun chooseInterfaces(interfaces: List<LanInterface>): List<LanInterface> =
    interfaces.filter { it.kind != LanLinkKind.OTHER }.sortedBy { it.kind.ordinal }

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

  private data class InterfaceHosts(val own: List<Long>, val extended: List<Long>)

  private fun planInterface(lanInterface: LanInterface, extendedLimit: Int): InterfaceHosts {
    val self = ipv4ToLong(lanInterface.address)
    val usable = usableRange(self, lanInterface.prefixLength)
    val ownBlock = self and (BLOCK_SIZE - 1).inv()
    val largerThanBlock = lanInterface.prefixLength < 24
    val own = blockHosts(ownBlock, usable, self, skipEdges = largerThanBlock)
    val extended = mutableListOf<Long>()
    if (largerThanBlock) {
      extended.addAll(listOf(ownBlock, ownBlock + BLOCK_SIZE - 1).filter { it in usable && it != self })
    }
    var distance = 1L
    while (largerThanBlock && extended.size < extendedLimit) {
      val after = ownBlock + distance * BLOCK_SIZE
      val before = ownBlock - distance * BLOCK_SIZE
      val afterHosts = if (after <= usable.last) blockHosts(after, usable, self, skipEdges = false) else emptyList()
      val beforeHosts =
        if (before + BLOCK_SIZE - 1 >= usable.first) blockHosts(before, usable, self, skipEdges = false) else emptyList()
      if (afterHosts.isEmpty() && beforeHosts.isEmpty()) break
      extended.addAll(afterHosts)
      extended.addAll(beforeHosts)
      distance += 1
    }
    return InterfaceHosts(own, extended)
  }

  /**
   * The own block of each network first, as before. For a network larger than /24 the rest of its real range
   * follows, nearest block first, up to [EXTENDED_HOSTS_LIMIT] addresses in all. A network smaller than /24
   * contributes only its real range, and no address outside a network is ever planned.
   */
  fun lanHosts(interfaces: List<LanInterface>, extendedLimit: Int = EXTENDED_HOSTS_LIMIT): LanHosts {
    val plans = chooseInterfaces(interfaces).map { planInterface(it, extendedLimit) }
    val own = linkedSetOf<String>()
    plans.forEach { plan -> plan.own.forEach { own.add(longToIpv4(it)) } }
    val extended = linkedSetOf<String>()
    val longest = plans.maxOfOrNull { it.extended.size } ?: 0
    var index = 0
    while (index < longest && extended.size < extendedLimit) {
      plans.forEach { plan ->
        val host = plan.extended.getOrNull(index)?.let { longToIpv4(it) }
        if (host != null && host !in own && extended.size < extendedLimit) extended.add(host)
      }
      index += 1
    }
    return LanHosts(own.toList(), extended.toList())
  }

  fun ipv4ToLong(address: Inet4Address): Long =
    address.address.fold(0L) { value, byte -> (value shl 8) or (byte.toLong() and 0xff) }

  fun longToIpv4(value: Long): String =
    listOf(24, 16, 8, 0).joinToString(".") { shift -> ((value shr shift) and 0xff).toString() }
}
