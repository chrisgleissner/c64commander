/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import java.net.Inet4Address
import java.net.InetAddress
import org.junit.Assert.assertEquals
import org.junit.Test

class LanScanPlanTest {
  private fun lan(name: String, address: String, prefix: Int, kind: LanLinkKind) =
    LanInterface(name, InetAddress.getByName(address) as Inet4Address, prefix, kind)

  private fun flags(vpn: Boolean = false, wifi: Boolean = false, ethernet: Boolean = false, cellular: Boolean = false) =
    DeviceDiscoveryPlugin.NetworkTransportFlags(vpn = vpn, wifi = wifi, ethernet = ethernet, cellular = cellular)

  @Test
  fun wifiAndEthernetNetworksAreSearchedAndMobileDataIsNot() {
    assertEquals(LanLinkKind.WIFI, LanScanPlan.kindOfTransport(flags(wifi = true)))
    assertEquals(LanLinkKind.ETHERNET, LanScanPlan.kindOfTransport(flags(ethernet = true)))
    assertEquals(LanLinkKind.OTHER, LanScanPlan.kindOfTransport(flags(cellular = true)))
    assertEquals(LanLinkKind.OTHER, LanScanPlan.kindOfTransport(flags()))
  }

  @Test
  fun aVpnTunnelIsNotSearchedEvenWhenAndroidListsTheNetworkUnderneathItWithIt() {
    assertEquals(LanLinkKind.OTHER, LanScanPlan.kindOfTransport(flags(vpn = true)))
    assertEquals(LanLinkKind.OTHER, LanScanPlan.kindOfTransport(flags(vpn = true, wifi = true)))
    assertEquals(LanLinkKind.OTHER, LanScanPlan.kindOfTransport(flags(vpn = true, cellular = true)))
  }

  @Test
  fun interfaceNamesAreJudgedOnlyWhenAndroidListsNoNetworkForThem() {
    listOf("wlan0", "wlan1", "swlan0", "ap0").forEach { assertEquals(it, LanLinkKind.WIFI, LanScanPlan.kindOfInterfaceName(it)) }
    listOf("eth0", "eth1", "enp3s0", "enx00e04c680001").forEach {
      assertEquals(it, LanLinkKind.ETHERNET, LanScanPlan.kindOfInterfaceName(it))
    }
    listOf("rmnet_data0", "rmnet0", "ccmni1", "tun0", "ppp0", "p2p0", "dummy0", "v4-rmnet_data1", "clat4", "bt-pan").forEach {
      assertEquals(it, LanLinkKind.OTHER, LanScanPlan.kindOfInterfaceName(it))
    }
  }

  @Test
  fun chooseInterfacesDropsMobileDataAndTheVpnTunnelAndKeepsTheNetworkBehindIt() {
    val chosen =
      LanScanPlan.chooseInterfaces(
        listOf(
          lan("rmnet_data0", "10.64.12.7", 30, LanLinkKind.OTHER),
          lan("tun0", "10.8.0.2", 24, LanLinkKind.OTHER),
          lan("wlan0", "192.168.1.20", 24, LanLinkKind.WIFI),
        ),
      )

    assertEquals(listOf("wlan0"), chosen.map { it.name })
  }

  @Test
  fun chooseInterfacesSearchesEthernetBeforeWifi() {
    val chosen =
      LanScanPlan.chooseInterfaces(
        listOf(
          lan("wlan0", "192.168.1.20", 24, LanLinkKind.WIFI),
          lan("eth0", "192.168.2.20", 24, LanLinkKind.ETHERNET),
        ),
      )

    assertEquals(listOf("eth0", "wlan0"), chosen.map { it.name })
  }

  @Test
  fun chooseInterfacesFindsNothingToSearchWhenOnlyMobileDataIsUp() {
    assertEquals(
      emptyList<LanInterface>(),
      LanScanPlan.chooseInterfaces(listOf(lan("rmnet_data0", "10.64.12.7", 30, LanLinkKind.OTHER))),
    )
  }
}
