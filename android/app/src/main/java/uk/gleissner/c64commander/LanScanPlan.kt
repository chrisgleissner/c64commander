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

/** Which networks a LAN search covers, and in which order. */
internal object LanScanPlan {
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
}
