/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import org.junit.Assert.assertEquals
import org.junit.Test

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
}
