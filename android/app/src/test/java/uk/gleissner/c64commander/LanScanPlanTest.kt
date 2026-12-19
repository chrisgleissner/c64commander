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
    assertEquals(LanLinkKind.EXCLUDED, LanScanPlan.kindOfTransport(flags(cellular = true)))
  }

  @Test
  fun aTransportThatIsNeitherKnownRightNorKnownWrongIsSearchedAfterTheOthers() {
    assertEquals(LanLinkKind.UNKNOWN, LanScanPlan.kindOfTransport(flags()))
  }

  @Test
  fun aVpnTunnelIsNotSearchedEvenWhenAndroidListsTheNetworkUnderneathItWithIt() {
    assertEquals(LanLinkKind.EXCLUDED, LanScanPlan.kindOfTransport(flags(vpn = true)))
    assertEquals(LanLinkKind.EXCLUDED, LanScanPlan.kindOfTransport(flags(vpn = true, wifi = true)))
    assertEquals(LanLinkKind.EXCLUDED, LanScanPlan.kindOfTransport(flags(vpn = true, cellular = true)))
  }

  @Test
  fun interfaceNamesAreJudgedOnlyWhenAndroidListsNoNetworkForThem() {
    listOf("wlan0", "wlan1", "swlan0", "ap0").forEach { assertEquals(it, LanLinkKind.WIFI, LanScanPlan.kindOfInterfaceName(it)) }
    listOf("eth0", "eth1", "enp3s0", "enx00e04c680001").forEach {
      assertEquals(it, LanLinkKind.ETHERNET, LanScanPlan.kindOfInterfaceName(it))
    }
  }

  @Test
  fun theNamesOfMobileDataAndTunnelsAreKnownToHoldNoC64() {
    listOf("rmnet_data0", "rmnet0", "ccmni1", "pdp0", "tun0", "ppp0", "wg0", "ipsec0", "dummy0").forEach {
      assertEquals(it, LanLinkKind.EXCLUDED, LanScanPlan.kindOfInterfaceName(it))
    }
  }

  @Test
  fun anyOtherNameMayBeANetworkAC64SitsOnAndIsNotDropped() {
    listOf("softap0", "wigig0", "usb0", "rndis0", "ncm0", "bt-pan", "br0", "p2p0", "docker0", "lxcbr0").forEach {
      assertEquals(it, LanLinkKind.UNKNOWN, LanScanPlan.kindOfInterfaceName(it))
    }
  }

  @Test
  fun chooseInterfacesDropsMobileDataAndTheVpnTunnelAndKeepsTheNetworkBehindIt() {
    val chosen =
      LanScanPlan.chooseInterfaces(
        listOf(
          lan("rmnet_data0", "10.64.12.7", 30, LanLinkKind.EXCLUDED),
          lan("tun0", "10.8.0.2", 24, LanLinkKind.EXCLUDED),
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
  fun chooseInterfacesSearchesInterfacesOfUnknownKindAfterEthernetAndWifi() {
    val chosen =
      LanScanPlan.chooseInterfaces(
        listOf(
          lan("usb0", "192.168.42.2", 24, LanLinkKind.UNKNOWN),
          lan("wlan0", "192.168.1.20", 24, LanLinkKind.WIFI),
          lan("rmnet_data0", "10.64.12.7", 24, LanLinkKind.EXCLUDED),
          lan("eth0", "192.168.2.20", 24, LanLinkKind.ETHERNET),
        ),
      )

    assertEquals(listOf("eth0", "wlan0", "usb0"), chosen.map { it.name })
  }

  @Test
  fun anInterfaceOfUnknownKindIsTheWholeSearchWhenItIsTheOnlyNetwork() {
    val plan = LanScanPlan.lanHosts(listOf(lan("softap0", "192.168.43.1", 24, LanLinkKind.UNKNOWN)))

    assertEquals(253, plan.size)
    assertEquals("192.168.43.2", plan.first())
  }

  @Test
  fun anExtraInterfaceFillsOnlyWhatTheWifiBlockLeavesOfTheOwnLimit() {
    val plan =
      LanScanPlan.lanHosts(
        listOf(
          lan("usb0", "192.168.42.2", 24, LanLinkKind.UNKNOWN),
          lan("wlan0", "192.168.1.20", 24, LanLinkKind.WIFI),
        ),
      )

    assertEquals(506, plan.size)
    assertEquals("192.168.1.1", plan.first())
    assertEquals("192.168.42.1", plan[253])
  }

  @Test
  fun ownBlocksNeverExceedTheLimitAndTheEthernetAndWifiBlocksComeBeforeAnyExtraInterface() {
    val plan =
      LanScanPlan.lanHosts(
        listOf(
          lan("br0", "172.16.0.2", 24, LanLinkKind.UNKNOWN),
          lan("usb0", "192.168.42.2", 24, LanLinkKind.UNKNOWN),
          lan("wlan0", "192.168.1.20", 24, LanLinkKind.WIFI),
          lan("eth0", "192.168.2.20", 24, LanLinkKind.ETHERNET),
        ),
      )

    assertEquals(506, plan.size)
    assertEquals(253, plan.count { it.startsWith("192.168.2.") })
    assertEquals(253, plan.count { it.startsWith("192.168.1.") })
    assertEquals(0, plan.count { it.startsWith("192.168.42.") || it.startsWith("172.16.0.") })
  }

  @Test
  fun aNetworkThatDoesNotFitTheLimitWholeIsLeftOutInsteadOfBeingSearchedInPart() {
    val plan =
      LanScanPlan.lanHosts(
        listOf(
          lan("eth0", "10.0.5.9", 22, LanLinkKind.ETHERNET),
          lan("wlan0", "10.1.5.9", 22, LanLinkKind.WIFI),
          lan("usb0", "192.168.42.2", 24, LanLinkKind.UNKNOWN),
        ),
      )

    assertEquals(510, plan.size)
    assertEquals(255, plan.count { it.startsWith("10.0.5.") })
    assertEquals(255, plan.count { it.startsWith("10.1.5.") })
    assertEquals(0, plan.count { it.startsWith("192.168.42.") })
  }

  @Test
  fun chooseInterfacesFindsNothingToSearchWhenOnlyMobileDataIsUp() {
    assertEquals(
      emptyList<LanInterface>(),
      LanScanPlan.chooseInterfaces(listOf(lan("rmnet_data0", "10.64.12.7", 30, LanLinkKind.EXCLUDED))),
    )
  }

  // ---- address planning ------------------------------------------------------

  private fun hostsOf(address: String, prefix: Int) =
    LanScanPlan.lanHosts(listOf(lan("wlan0", address, prefix, LanLinkKind.WIFI)))

  @Test
  fun aSlash24SearchesItsOwnBlockWithoutTheNetworkBroadcastAndPhoneAddresses() {
    val plan = hostsOf("192.168.1.20", 24)

    assertEquals(253, plan.size)
    assertEquals("192.168.1.1", plan.first())
    assertEquals("192.168.1.254", plan.last())
    assertEquals(false, plan.contains("192.168.1.0"))
    assertEquals(false, plan.contains("192.168.1.255"))
    assertEquals(false, plan.contains("192.168.1.20"))
  }

  @Test
  fun aSlash25SearchesOnlyItsLowerHalfWhenThePhoneIsInTheLowerHalf() {
    val plan = hostsOf("192.168.1.20", 25)

    assertEquals("192.168.1.1", plan.first())
    assertEquals("192.168.1.126", plan.last())
    assertEquals(125, plan.size)
  }

  @Test
  fun aSlash25SearchesOnlyItsUpperHalfWhenThePhoneIsInTheUpperHalf() {
    val plan = hostsOf("192.168.1.130", 25)

    assertEquals("192.168.1.129", plan.first())
    assertEquals("192.168.1.254", plan.last())
    assertEquals(125, plan.size)
    assertEquals(false, plan.contains("192.168.1.128"))
    assertEquals(false, plan.contains("192.168.1.255"))
  }

  @Test
  fun aSlash30SearchesTheOneOtherUsableAddress() {
    assertEquals(listOf("192.168.1.2"), hostsOf("192.168.1.1", 30))
    assertEquals(listOf("192.168.1.1"), hostsOf("192.168.1.2", 30))
  }

  @Test
  fun aSlash22IsSearchedInTheBlockOfThePhoneOnlyAndKeepsTheAddressesAtTheEdgesOfThatBlock() {
    val plan = hostsOf("10.0.5.9", 22)

    assertEquals(255, plan.size)
    assertEquals(true, plan.all { it.startsWith("10.0.5.") })
    assertEquals("10.0.5.0", plan.first())
    assertEquals("10.0.5.255", plan.last())
    assertEquals(false, plan.contains("10.0.5.9"))
  }

  @Test
  fun aSlash22LeavesOutItsOwnNetworkAndBroadcastAddressesOnly() {
    val first = hostsOf("10.0.4.9", 22)
    val last = hostsOf("10.0.7.9", 22)

    assertEquals(false, first.contains("10.0.4.0"))
    assertEquals(true, first.contains("10.0.4.1"))
    assertEquals(true, first.contains("10.0.4.255"))
    assertEquals(true, last.contains("10.0.7.0"))
    assertEquals(true, last.contains("10.0.7.254"))
    assertEquals(false, last.contains("10.0.7.255"))
  }

  @Test
  fun aSlash16AndAHugeNetworkAreSearchedInTheBlockOfThePhoneOnly() {
    assertEquals(true, hostsOf("172.16.40.7", 16).all { it.startsWith("172.16.40.") })
    assertEquals(true, hostsOf("10.20.30.40", 8).all { it.startsWith("10.20.30.") })
    assertEquals(255, hostsOf("10.20.30.40", 8).size)
  }

  @Test
  fun aNetworkInAPublicAddressRangeIsNeverSearched() {
    val plan =
      LanScanPlan.lanHosts(
        listOf(
          lan("wlan0", "203.0.113.20", 24, LanLinkKind.WIFI),
          lan("eth0", "100.64.1.9", 24, LanLinkKind.ETHERNET),
          lan("wlan1", "169.254.3.4", 24, LanLinkKind.WIFI),
        ),
      )

    assertEquals(emptyList<String>(), plan)
  }

  @Test
  fun everyPrivateRangeIsSearchedAndTheAddressesJustOutsideItAreNot() {
    listOf("10.1.2.3", "172.16.0.5", "172.31.255.9", "192.168.0.7").forEach { address ->
      assertEquals(address, true, hostsOf(address, 24).isNotEmpty())
    }
    listOf("172.32.0.5", "172.15.255.9", "11.0.0.7", "192.169.0.7").forEach { address ->
      assertEquals(address, true, hostsOf(address, 24).isEmpty())
    }
  }

  @Test
  fun aNetworkSeenOnTwoInterfacesIsPlannedOnce() {
    val plan =
      LanScanPlan.lanHosts(
        listOf(
          lan("eth0", "192.168.1.20", 24, LanLinkKind.ETHERNET),
          lan("wlan0", "192.168.1.21", 24, LanLinkKind.WIFI),
        ),
      )

    assertEquals(plan.size, plan.toSet().size)
  }
}
