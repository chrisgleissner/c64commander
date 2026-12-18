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
  ) =
    NetworkFacts(
      id,
      DeviceDiscoveryPlugin.NetworkTransportFlags(vpn = vpn, wifi = wifi, ethernet = ethernet, cellular = cellular),
      validated,
      siteLocalIpv4,
    )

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
