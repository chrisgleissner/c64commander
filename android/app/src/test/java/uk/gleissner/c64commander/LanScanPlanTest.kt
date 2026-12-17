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

    assertEquals(253, plan.own.size)
    assertEquals("192.168.43.2", plan.own.first())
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

    assertEquals(506, plan.own.size)
    assertEquals("192.168.1.1", plan.own.first())
    assertEquals("192.168.42.1", plan.own[253])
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

    assertEquals(LanScanPlan.OWN_HOSTS_LIMIT, plan.own.size)
    assertEquals(253, plan.own.count { it.startsWith("192.168.2.") })
    assertEquals(253, plan.own.count { it.startsWith("192.168.1.") })
    assertEquals(0, plan.own.count { it.startsWith("192.168.42.") || it.startsWith("172.16.0.") })
  }

  @Test
  fun chooseInterfacesFindsNothingToSearchWhenOnlyMobileDataIsUp() {
    assertEquals(
      emptyList<LanInterface>(),
      LanScanPlan.chooseInterfaces(listOf(lan("rmnet_data0", "10.64.12.7", 30, LanLinkKind.EXCLUDED))),
    )
  }

  // ---- address planning ------------------------------------------------------

  private fun hostsOf(address: String, prefix: Int, limit: Int = LanScanPlan.EXTENDED_HOSTS_LIMIT) =
    LanScanPlan.lanHosts(listOf(lan("wlan0", address, prefix, LanLinkKind.WIFI)), limit)

  private fun all(plan: LanHosts) = plan.own + plan.extended

  @Test
  fun aSlash24SearchesItsOwnBlockWithoutTheNetworkBroadcastAndPhoneAddresses() {
    val plan = hostsOf("192.168.1.20", 24)

    assertEquals(253, plan.own.size)
    assertEquals("192.168.1.1", plan.own.first())
    assertEquals("192.168.1.254", plan.own.last())
    assertEquals(emptyList<String>(), plan.extended)
    assertEquals(false, plan.own.contains("192.168.1.0"))
    assertEquals(false, plan.own.contains("192.168.1.255"))
    assertEquals(false, plan.own.contains("192.168.1.20"))
  }

  @Test
  fun aSlash25SearchesOnlyItsLowerHalfWhenThePhoneIsInTheLowerHalf() {
    val plan = hostsOf("192.168.1.20", 25)

    assertEquals("192.168.1.1", plan.own.first())
    assertEquals("192.168.1.126", plan.own.last())
    assertEquals(125, plan.own.size)
    assertEquals(emptyList<String>(), plan.extended)
  }

  @Test
  fun aSlash25SearchesOnlyItsUpperHalfWhenThePhoneIsInTheUpperHalf() {
    val plan = hostsOf("192.168.1.130", 25)

    assertEquals("192.168.1.129", plan.own.first())
    assertEquals("192.168.1.254", plan.own.last())
    assertEquals(125, plan.own.size)
    assertEquals(false, plan.own.contains("192.168.1.128"))
    assertEquals(false, plan.own.contains("192.168.1.255"))
  }

  @Test
  fun aSlash30SearchesTheOneOtherUsableAddress() {
    assertEquals(listOf("192.168.1.2"), hostsOf("192.168.1.1", 30).own)
    assertEquals(listOf("192.168.1.1"), hostsOf("192.168.1.2", 30).own)
  }

  @Test
  fun aSlash22SearchesItsOwnBlockFirstThenTheNeighboringBlocksWithinItsRealRange() {
    val plan = hostsOf("10.0.5.9", 22)

    assertEquals(253, plan.own.size)
    assertEquals("10.0.5.1", plan.own.first())
    assertEquals("10.0.5.254", plan.own.last())
    // The own block's two edge addresses, then 10.0.6 (next), 10.0.4 (previous), 10.0.7 (next).
    assertEquals(listOf("10.0.5.0", "10.0.5.255", "10.0.6.0"), plan.extended.take(3))
    assertEquals("10.0.6.255", plan.extended[257])
    assertEquals("10.0.4.1", plan.extended[258])
    assertEquals(768, plan.extended.size)
  }

  @Test
  fun aSlash22IsSearchedCompletelyAndNeverBeyondItsNetworkAndBroadcastAddresses() {
    val searched = all(hostsOf("10.0.5.9", 22)).toSet()

    assertEquals(1021, searched.size)
    assertEquals(true, searched.contains("10.0.4.1"))
    assertEquals(true, searched.contains("10.0.7.254"))
    assertEquals(false, searched.contains("10.0.4.0"))
    assertEquals(false, searched.contains("10.0.7.255"))
    assertEquals(false, searched.contains("10.0.5.9"))
    assertEquals(false, searched.contains("10.0.3.255"))
    assertEquals(false, searched.contains("10.0.8.0"))
  }

  @Test
  fun aSlash22PhoneAtTheEdgeOfItsRangeNeverSearchesOutsideIt() {
    val searched = all(hostsOf("10.0.4.1", 22)).toSet()

    assertEquals(true, searched.all { it.startsWith("10.0.4.") || it.startsWith("10.0.5.") || it.startsWith("10.0.6.") || it.startsWith("10.0.7.") })
    assertEquals(false, searched.contains("10.0.4.0"))
    assertEquals(false, searched.contains("10.0.4.1"))
  }

  @Test
  fun aSlash20IsCutAtTheLimitNearestBlocksFirst() {
    val plan = hostsOf("10.0.9.9", 20)

    assertEquals(768, plan.extended.size)
    val blocks = plan.extended.map { it.substringBeforeLast('.') }.toSet()
    assertEquals(setOf("10.0.9", "10.0.10", "10.0.8", "10.0.11"), blocks)
    assertEquals(true, plan.extended.all { it.startsWith("10.0.") })
  }

  @Test
  fun aSlash16IsCutAtTheLimitAndStaysInsideItsNetwork() {
    val plan = hostsOf("172.16.40.7", 16)

    assertEquals(253, plan.own.size)
    assertEquals(768, plan.extended.size)
    assertEquals(true, all(plan).all { it.startsWith("172.16.") })
    assertEquals(false, all(plan).contains("172.16.0.0"))
    assertEquals(false, all(plan).contains("172.16.255.255"))
  }

  @Test
  fun aSlash16AtTheFirstAndLastBlockOfItsRangeStaysInsideIt() {
    val first = all(hostsOf("192.168.0.9", 16)).toSet()
    val last = all(hostsOf("192.168.255.9", 16)).toSet()

    assertEquals(true, first.contains("192.168.0.1"))
    assertEquals(false, first.contains("192.168.0.0"))
    assertEquals(true, first.all { it.startsWith("192.168.") })
    assertEquals(true, last.contains("192.168.255.254"))
    assertEquals(false, last.contains("192.168.255.255"))
    assertEquals(true, last.all { it.startsWith("192.168.") })
  }

  @Test
  fun aHugeNetworkIsPlannedWithoutListingItsWholeRange() {
    val plan = hostsOf("10.20.30.40", 8)

    assertEquals(768, plan.extended.size)
    assertEquals(true, plan.extended.all { it.startsWith("10.") })
  }

  @Test
  fun theLimitCapsTheExtendedAddressesOfAllNetworksTogetherAndSharesItBetweenThem() {
    val plan =
      LanScanPlan.lanHosts(
        listOf(
          lan("eth0", "10.1.5.9", 16, LanLinkKind.ETHERNET),
          lan("wlan0", "10.2.5.9", 16, LanLinkKind.WIFI),
        ),
        extendedLimit = 100,
      )

    assertEquals(100, plan.extended.size)
    assertEquals(50, plan.extended.count { it.startsWith("10.1.") })
    assertEquals(50, plan.extended.count { it.startsWith("10.2.") })
    assertEquals(506, plan.own.size)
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

    assertEquals(plan.own.size, plan.own.toSet().size)
  }
}
