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
import org.junit.Assert.assertNull
import org.junit.Test

class LocalNetworkBinderTest {
  private fun facts(
    id: Int,
    wifi: Boolean = false,
    ethernet: Boolean = false,
    cellular: Boolean = false,
    vpn: Boolean = false,
    validated: Boolean = true,
    siteLocalIpv4: Boolean = true,
    subnets: List<Ipv4Subnet> = if (siteLocalIpv4) listOf(homeSubnet) else emptyList(),
  ) =
    NetworkFacts(
      id,
      DeviceDiscoveryPlugin.NetworkTransportFlags(vpn = vpn, wifi = wifi, ethernet = ethernet, cellular = cellular),
      validated,
      siteLocalIpv4,
      subnets,
    )

  private fun ipv4(text: String) = InetAddress.getByName(text) as Inet4Address

  private val homeSubnet = Ipv4Subnet(ipv4("192.168.1.20"), 24)
  private val c64 = ipv4("192.168.1.146")

  private val mobile = facts(1, cellular = true, siteLocalIpv4 = false)
  private val wifiWithoutInternet = facts(2, wifi = true, validated = false)
  private val wifiWithInternet = facts(2, wifi = true)
  private val ethernetWithoutInternet = facts(4, ethernet = true, validated = false)

  /** The platform in miniature: the networks it lists, the default it picked and what the app is bound to. */
  private class FakeSystem : NetworkSystem<Int> {
    var default: NetworkFacts<Int>? = null
    var all: List<NetworkFacts<Int>> = emptyList()
    var bound: Int? = null
    var refuseBinding = false
    var throwOnBinding = false
    var throwOnSnapshot = false
    val calls = mutableListOf<Int?>()

    override fun snapshot(): NetworkSnapshot<Int> {
      if (throwOnSnapshot) throw IllegalStateException("snapshot unavailable")
      return NetworkSnapshot(default, all, bound)
    }

    override fun bind(network: Int?): Boolean {
      calls.add(network)
      if (throwOnBinding) throw SecurityException("no permission")
      if (refuseBinding) return false
      bound = network
      return true
    }

    fun set(default: NetworkFacts<Int>?, vararg networks: NetworkFacts<Int>) {
      this.default = default
      all = networks.toList()
    }
  }

  private class Harness {
    val system = FakeSystem()
    val events = mutableListOf<String>()
    val warnings = mutableListOf<String>()
    val binder =
      LocalNetworkBinder(
        system = system,
        announceBound = { events.add("announce:$it") },
        onBindingChanged = { events.add("changed") },
        warn = { message, _ -> warnings.add(message) },
      )
  }

  private fun harness(setup: FakeSystem.() -> Unit = {}) = Harness().also { it.system.setup() }

  @Test
  fun mobileDataAsDefaultWithAnUnvalidatedWifiBindsToTheWifiWhileAC64IsWanted() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Address(c64)

    assertEquals(listOf<Int?>(2), h.system.calls)
    assertEquals(2, h.system.bound)
  }

  @Test
  fun theAppIsToldItIsBoundBeforeTheSystemBindsAndToldItIsUnboundOnlyAfterTheSystemReleased() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    val order = mutableListOf<String>()
    val binder =
      LocalNetworkBinder(
        system = h.system,
        announceBound = { order.add("announce:$it at bound=${h.system.bound}") },
        onBindingChanged = {},
        warn = { _, _ -> },
      )

    binder.setC64Address(c64)
    h.system.set(wifiWithInternet, mobile, wifiWithInternet)
    binder.reconcile()

    assertEquals(listOf("announce:true at bound=null", "announce:false at bound=null"), order)
  }

  @Test
  fun aWifiAsTheDefaultNetworkMakesNoBindCallAtAll() {
    val h = harness { set(wifiWithInternet, mobile, wifiWithInternet) }

    h.binder.setC64Address(c64)
    h.binder.reconcile()
    h.binder.onResume()

    assertEquals(emptyList<Int?>(), h.system.calls)
    assertEquals(emptyList<String>(), h.events)
  }

  @Test
  fun anUnvalidatedWifiThatIsTheDefaultNetworkIsNotBoundEither() {
    val h = harness { set(wifiWithoutInternet, mobile, wifiWithoutInternet) }

    h.binder.setC64Address(c64)

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun nothingIsBoundWhileNoC64IsWanted() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Address(null)
    h.binder.reconcile()

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun noLongerWantingAC64ReleasesTheBinding() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Address(c64)

    h.binder.setC64Address(null)

    assertEquals(listOf<Int?>(2, null), h.system.calls)
    assertNull(h.system.bound)
    assertEquals(false, h.binder.announced)
  }

  @Test
  fun theWifiGettingInternetAndBecomingTheDefaultReleasesTheBinding() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Address(c64)

    h.system.set(wifiWithInternet, mobile, wifiWithInternet)
    h.binder.reconcile()

    assertNull(h.system.bound)
    assertEquals(listOf<Int?>(2, null), h.system.calls)
  }

  @Test
  fun theBoundNetworkBeingLostReleasesTheBindingAtOnce() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Address(c64)

    h.system.set(mobile, mobile)
    h.binder.reconcile()

    assertNull(h.system.bound)
    assertEquals(false, h.binder.announced)
  }

  @Test
  fun aVpnAsTheDefaultNetworkNeverBindsAndReleasesAnExistingBinding() {
    val vpn = facts(3, vpn = true, wifi = true)
    val unbound = harness { set(vpn, mobile, vpn, wifiWithoutInternet) }
    unbound.binder.setC64Address(c64)
    assertEquals(emptyList<Int?>(), unbound.system.calls)

    val bound = harness { set(mobile, mobile, wifiWithoutInternet) }
    bound.binder.setC64Address(c64)
    bound.system.set(vpn, mobile, vpn, wifiWithoutInternet)
    bound.binder.reconcile()
    assertNull(bound.system.bound)
  }

  @Test
  fun aVpnOverMobileDataAsTheDefaultNeverBinds() {
    val vpnOverMobile = facts(5, vpn = true, cellular = true, siteLocalIpv4 = false)
    val h = harness { set(vpnOverMobile, vpnOverMobile, wifiWithoutInternet) }

    h.binder.setC64Address(c64)

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun aWifiWithoutAPrivateIpv4AddressIsNotBoundTo() {
    val h = harness { set(mobile, mobile, facts(2, wifi = true, validated = false, siteLocalIpv4 = false)) }

    h.binder.setC64Address(c64)

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun aCaptiveWifiThatDoesNotContainTheC64IsNotBoundTo() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Address(ipv4("10.0.0.5"))

    assertEquals(emptyList<Int?>(), h.system.calls)
    assertEquals(false, h.binder.announced)
  }

  @Test
  fun aC64InsideThePrefixOfTheWifiBindsToTheWifi() {
    val wifi = facts(2, wifi = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("10.0.4.20"), 22)))
    val h = harness { set(mobile, mobile, wifi) }

    h.binder.setC64Address(ipv4("10.0.7.9"))

    assertEquals(2, h.system.bound)
  }

  @Test
  fun aC64JustOutsideThePrefixOfTheWifiDoesNotBind() {
    val wifi = facts(2, wifi = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("10.0.4.20"), 22)))
    val h = harness { set(mobile, mobile, wifi) }

    h.binder.setC64Address(ipv4("10.0.8.1"))

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun anEthernetThatDoesNotContainTheC64LosesToTheWifiThatDoes() {
    val ethernet =
      facts(4, ethernet = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("172.16.0.2"), 16)))
    val h = harness { set(mobile, mobile, ethernet, wifiWithoutInternet) }

    h.binder.setC64Address(c64)

    assertEquals(2, h.system.bound)
  }

  @Test
  fun aC64OnTheEthernetBindsToTheEthernetEvenWhenAWifiIsListedFirst() {
    val ethernet =
      facts(4, ethernet = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("172.16.0.2"), 16)))
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernet) }

    h.binder.setC64Address(ipv4("172.16.9.9"))

    assertEquals(4, h.system.bound)
  }

  @Test
  fun changingTheAddressOfTheC64MovesOrReleasesTheBinding() {
    val ethernet =
      facts(4, ethernet = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("172.16.0.2"), 16)))
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernet) }
    h.binder.setC64Address(c64)

    h.binder.setC64Address(ipv4("172.16.9.9"))
    h.binder.setC64Address(ipv4("8.8.8.8"))

    assertEquals(listOf<Int?>(2, 4, null), h.system.calls)
  }

  @Test
  fun aPrefixOfLengthThirtyTwoContainsOnlyItsOwnAddress() {
    val subnet = Ipv4Subnet(ipv4("192.168.1.20"), 32)

    assertEquals(true, subnet.contains(ipv4("192.168.1.20")))
    assertEquals(false, subnet.contains(ipv4("192.168.1.21")))
    assertEquals(true, Ipv4Subnet(ipv4("192.168.1.20"), 0).contains(ipv4("10.1.1.1")))
  }

  @Test
  fun anEthernetNetworkIsPreferredToAWifi() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet) }

    h.binder.setC64Address(c64)

    assertEquals(4, h.system.bound)
  }

  @Test
  fun aBetterNetworkAppearingMovesTheBindingWithoutAReleaseInBetween() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Address(c64)

    h.system.set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet)
    h.binder.reconcile()

    assertEquals(listOf<Int?>(2, 4), h.system.calls)
  }

  @Test
  fun anUnchangedSnapshotBindsOnceHoweverOftenItIsReconciled() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    repeat(5) { h.binder.setC64Address(c64) }
    repeat(5) { h.binder.reconcile() }

    assertEquals(listOf<Int?>(2), h.system.calls)
  }

  @Test
  fun everyOrderOfTheCallbacksOfOneChangeEndsInTheSameBinding() {
    val states =
      listOf<Pair<NetworkFacts<Int>?, List<NetworkFacts<Int>>>>(
        mobile to listOf(mobile),
        mobile to listOf(mobile, wifiWithoutInternet),
        wifiWithInternet to listOf(mobile, wifiWithInternet),
      )
    val orders = listOf(listOf(0, 1, 2), listOf(2, 1, 0), listOf(1, 0, 2), listOf(1, 2, 0), listOf(0, 2, 1), listOf(2, 0, 1))
    for (order in orders) {
      val h = harness { set(mobile, mobile, wifiWithoutInternet) }
      h.binder.setC64Address(c64)
      for (index in order) {
        h.system.set(states[index].first, *states[index].second.toTypedArray())
        h.binder.reconcile()
      }
      val last = states[order.last()]
      h.system.set(last.first, *last.second.toTypedArray())
      h.binder.reconcile()
      val expected = if (last.first == wifiWithInternet || last.second == listOf(mobile)) null else 2
      assertEquals("order $order", expected, h.system.bound)
      assertEquals("order $order", expected != null, h.binder.announced)
    }
  }

  @Test
  fun aBindingThatIsNotTheDesiredOneIsRepairedOnResume() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Address(c64)
    h.system.bound = 99

    h.binder.onResume()

    assertEquals(2, h.system.bound)
  }

  @Test
  fun aBindingLeftBehindWhileNothingIsWantedIsReleasedOnResume() {
    val h = harness { set(wifiWithInternet, mobile, wifiWithInternet) }
    h.system.bound = 2

    h.binder.onResume()

    assertNull(h.system.bound)
  }

  @Test
  fun aRefusedBindIsAnnouncedAsNotBoundAndNotRetriedUntilTheNextResume() {
    val h = harness {
      set(mobile, mobile, wifiWithoutInternet)
      refuseBinding = true
    }

    h.binder.setC64Address(c64)
    h.binder.reconcile()
    h.binder.reconcile()

    assertEquals(listOf<Int?>(2), h.system.calls)
    assertEquals(false, h.binder.announced)
    assertEquals(listOf("announce:true", "announce:false"), h.events)

    h.system.refuseBinding = false
    h.binder.onResume()
    assertEquals(2, h.system.bound)
    assertEquals(true, h.binder.announced)
  }

  @Test
  fun aBindThatThrowsIsLoggedAndTreatedAsRefused() {
    val h = harness {
      set(mobile, mobile, wifiWithoutInternet)
      throwOnBinding = true
    }

    h.binder.setC64Address(c64)

    assertEquals(false, h.binder.announced)
    assertEquals(true, h.warnings.any { it.contains("failed") })
  }

  @Test
  fun aSnapshotThatCannotBeReadLeavesTheBindingAndTheAnnouncementAlone() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Address(c64)
    h.system.throwOnSnapshot = true

    h.binder.reconcile()

    assertEquals(2, h.system.bound)
    assertEquals(true, h.binder.announced)
    assertEquals(1, h.warnings.size)
  }

  @Test
  fun aReleaseThatIsRefusedKeepsTheAppToldItIsBound() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Address(c64)
    h.system.refuseBinding = true

    h.binder.setC64Address(null)

    assertEquals(true, h.binder.announced)
    assertEquals(2, h.system.bound)
  }

  @Test
  fun releasingOnDestroyUnbindsAndAnnouncesAndStopsWantingAC64() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Address(c64)

    h.binder.release()
    h.binder.reconcile()

    assertNull(h.system.bound)
    assertEquals(false, h.binder.announced)
    assertEquals(listOf<Int?>(2, null), h.system.calls)
  }

  @Test
  fun everyChangeOfTheBindingTellsTheStatusReader() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Address(c64)
    h.binder.setC64Address(null)

    assertEquals(listOf("announce:true", "changed", "changed", "announce:false"), h.events)
  }
}
