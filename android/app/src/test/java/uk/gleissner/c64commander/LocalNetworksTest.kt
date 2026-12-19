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
import java.net.InetAddress
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test
import org.mockito.Mockito.`when`
import org.mockito.Mockito.mock

class LocalNetworksTest {
  private fun facts(
    id: Int,
    wifi: Boolean = false,
    ethernet: Boolean = false,
    cellular: Boolean = false,
    vpn: Boolean = false,
    validated: Boolean = true,
    siteLocalIpv4: Boolean = true,
    subnets: List<Ipv4Subnet> = emptyList(),
  ) =
    NetworkFacts(
      id,
      DeviceDiscoveryPlugin.NetworkTransportFlags(vpn = vpn, wifi = wifi, ethernet = ethernet, cellular = cellular),
      validated,
      siteLocalIpv4,
      subnets,
    )

  private fun subnet(address: String, prefixLength: Int) = Ipv4Subnet(ipv4(address), prefixLength)

  private fun ipv4(text: String) = InetAddress.getByName(text) as Inet4Address

  private val mobile = facts(1, cellular = true, siteLocalIpv4 = false)

  @Test
  fun anUnvalidatedWifiWhileMobileDataIsTheDefaultIsWifiWithoutInternet() {
    assertEquals(true, LocalNetworks.wifiWithoutInternet(mobile, listOf(mobile, facts(2, wifi = true, validated = false))))
  }

  @Test
  fun anUnvalidatedEthernetCountsLikeAnUnvalidatedWifi() {
    assertEquals(true, LocalNetworks.wifiWithoutInternet(mobile, listOf(mobile, facts(2, ethernet = true, validated = false))))
  }

  @Test
  fun theLinkWithoutInternetIsNamedAsEthernetOrWifi() {
    val wifi = facts(2, wifi = true, validated = false)
    val ethernet = facts(4, ethernet = true, validated = false)

    assertEquals("wifi", LocalNetworks.linkWithoutInternet(mobile, listOf(mobile, wifi)))
    assertEquals("ethernet", LocalNetworks.linkWithoutInternet(mobile, listOf(mobile, ethernet)))
    assertEquals("ethernet", LocalNetworks.linkWithoutInternet(mobile, listOf(mobile, wifi, ethernet)))
  }

  @Test
  fun aWiredNetworkWithInternetDoesNotHideAWifiWithoutInternet() {
    val wired = facts(4, ethernet = true)
    val wifi = facts(2, wifi = true, validated = false)

    assertEquals("wifi", LocalNetworks.linkWithoutInternet(mobile, listOf(mobile, wired, wifi)))
  }

  @Test
  fun noLinkIsNamedWhenEveryNetworkHasInternetOrTheDefaultIsNotMobileData() {
    val wifi = facts(2, wifi = true, validated = false)

    assertEquals(null, LocalNetworks.linkWithoutInternet(mobile, listOf(mobile, facts(2, wifi = true))))
    assertEquals(null, LocalNetworks.linkWithoutInternet(wifi, listOf(mobile, wifi)))
    assertEquals(null, LocalNetworks.linkWithoutInternet<Int>(null, listOf(wifi)))
  }

  @Test
  fun anAddressIsRoutedThroughItsLocalNetworkOnlyWhileMobileDataOrNothingIsTheDefault() {
    val wifi = facts(2, wifi = true, validated = false, subnets = listOf(subnet("192.168.1.20", 24)))
    val tunnel = facts(3, vpn = true, wifi = true, subnets = listOf(subnet("192.168.1.9", 24)))
    val all = listOf(mobile, wifi, tunnel)
    val c64 = ipv4("192.168.1.146")

    assertEquals(2, LocalNetworks.routeTo(c64, mobile, all))
    assertEquals(2, LocalNetworks.routeTo(c64, null, all))
    assertEquals(null, LocalNetworks.routeTo(ipv4("10.0.0.5"), mobile, all))
    assertEquals(null, LocalNetworks.routeTo(c64, wifi, all))
    assertEquals(null, LocalNetworks.routeTo(c64, tunnel, all))
  }

  @Test
  fun theLinkNamedIsTheOneThatHoldsTheC64NotTheFirstOneWithoutInternet() {
    val wired = facts(4, ethernet = true, validated = false, subnets = listOf(subnet("172.16.0.2", 16)))
    val wifi = facts(2, wifi = true, validated = false, subnets = listOf(subnet("192.168.1.20", 24)))
    val all = listOf(mobile, wired, wifi)

    assertEquals("ethernet", LocalNetworks.linkWithoutInternet(mobile, all))
    assertEquals("wifi", LocalNetworks.linkWithoutInternet(mobile, all, ipv4("192.168.1.146")))
    assertEquals("ethernet", LocalNetworks.linkWithoutInternet(mobile, all, ipv4("172.16.9.9")))
    assertEquals(true, LocalNetworks.wifiWithoutInternet(mobile, all, ipv4("192.168.1.146")))
  }

  @Test
  fun noLinkIsNamedWhenNoNetworkWithoutInternetHoldsTheC64() {
    val wifi = facts(2, wifi = true, validated = false, subnets = listOf(subnet("192.168.1.20", 24)))

    assertEquals(null, LocalNetworks.linkWithoutInternet(mobile, listOf(mobile, wifi), ipv4("10.9.8.7")))
    assertEquals(false, LocalNetworks.wifiWithoutInternet(mobile, listOf(mobile, wifi), ipv4("10.9.8.7")))
  }

  @Test
  fun noLinkIsNamedWhenTheNetworkThatHoldsTheC64HasInternetEvenIfAnotherHasNot() {
    val wired = facts(4, ethernet = true, validated = false, subnets = listOf(subnet("172.16.0.2", 16)))
    val wifi = facts(2, wifi = true, subnets = listOf(subnet("192.168.1.20", 24)))

    assertEquals(null, LocalNetworks.linkWithoutInternet(mobile, listOf(mobile, wired, wifi), ipv4("192.168.1.146")))
  }

  @Test
  fun aWifiWithInternetIsNotWifiWithoutInternet() {
    assertEquals(false, LocalNetworks.wifiWithoutInternet(mobile, listOf(mobile, facts(2, wifi = true))))
  }

  @Test
  fun whenTheWifiIsTheDefaultNetworkItIsNotWifiWithoutInternet() {
    val wifi = facts(2, wifi = true, validated = false)
    assertEquals(false, LocalNetworks.wifiWithoutInternet(wifi, listOf(mobile, wifi)))
  }

  @Test
  fun aVpnAsTheDefaultNetworkMakesNoClaim() {
    val vpn = facts(3, vpn = true, wifi = true)
    assertEquals(false, LocalNetworks.wifiWithoutInternet(vpn, listOf(mobile, vpn, facts(2, wifi = true, validated = false))))
  }

  @Test
  fun anUnvalidatedWifiWithoutAPrivateIpv4AddressIsNotAnetworkAC64CanSitOn() {
    assertEquals(
      false,
      LocalNetworks.wifiWithoutInternet(mobile, listOf(mobile, facts(2, wifi = true, validated = false, siteLocalIpv4 = false))),
    )
  }

  @Test
  fun aVpnOverMobileDataIsNotMobileData() {
    val vpnOverMobile = facts(5, vpn = true, cellular = true, siteLocalIpv4 = false)

    assertEquals(false, LocalNetworks.isMobile(vpnOverMobile))
    assertEquals(true, LocalNetworks.isMobile(mobile))
  }

  @Test
  fun aVpnOverMobileDataAsTheDefaultMakesNoClaimAboutAnUnvalidatedWifi() {
    val vpnOverMobile = facts(5, vpn = true, cellular = true, siteLocalIpv4 = false)

    assertEquals(
      false,
      LocalNetworks.wifiWithoutInternet(vpnOverMobile, listOf(vpnOverMobile, facts(2, wifi = true, validated = false))),
    )
  }

  @Test
  fun withoutADefaultNetworkThereIsNothingToSay() {
    assertEquals(false, LocalNetworks.wifiWithoutInternet(null, listOf(facts(2, wifi = true, validated = false))))
  }

  @Test
  fun candidatesAreWiredBeforeWirelessAndLeaveOutVpnsAndMobileData() {
    val candidates =
      LocalNetworks.candidates(
        listOf(mobile, facts(2, wifi = true), facts(3, vpn = true, wifi = true), facts(4, ethernet = true), facts(5, wifi = true, siteLocalIpv4 = false)),
      )

    assertEquals(listOf(4, 2), candidates.map { it.network })
  }

  private fun managerWith(bound: Network?, active: Network?, boundHasCapabilities: Boolean = true):
    ConnectivityManager {
    val manager = mock(ConnectivityManager::class.java)
    `when`(manager.boundNetworkForProcess).thenReturn(bound)
    `when`(manager.activeNetwork).thenReturn(active)
    if (bound != null && boundHasCapabilities) {
      `when`(manager.getNetworkCapabilities(bound))
        .thenReturn(mock(NetworkCapabilities::class.java))
    }
    return manager
  }

  @Test
  fun theNetworkTheAppUsesIsTheBoundOneWhileTheAppIsBound() {
    val bound = mock(Network::class.java)
    val active = mock(Network::class.java)

    assertSame(bound, LocalNetworks.networkTheAppUses(managerWith(bound, active)))
  }

  @Test
  fun theNetworkTheAppUsesIsTheDefaultOneWhenNothingIsBound() {
    val active = mock(Network::class.java)

    assertSame(active, LocalNetworks.networkTheAppUses(managerWith(null, active)))
  }

  @Test
  fun aBoundNetworkThatIsGoneIsNotReportedAsTheOneTheAppUses() {
    val bound = mock(Network::class.java)
    val active = mock(Network::class.java)

    assertSame(active, LocalNetworks.networkTheAppUses(managerWith(bound, active, boundHasCapabilities = false)))
  }
}
