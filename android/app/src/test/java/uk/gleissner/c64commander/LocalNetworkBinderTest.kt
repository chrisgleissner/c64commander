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
import org.junit.Assert.assertTrue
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
  private val c64Host = "192.168.1.146"
  private val BinderTtl = LocalNetworkBinder.ANSWER_TTL_MS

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
    var refuseBindingTo: Int? = null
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
      if (refuseBinding || (network != null && network == refuseBindingTo)) return false
      bound = network
      return true
    }

    fun set(default: NetworkFacts<Int>?, vararg networks: NetworkFacts<Int>) {
      this.default = default
      all = networks.toList()
    }
  }

  private class Lookup(
    val host: String,
    val networks: List<Int>,
    val deliver: (C64Addresses.Resolution) -> Unit,
  ) {
    fun answerWith(address: String?, vararg problems: C64Addresses.Problem) =
      deliver(C64Addresses.Resolution(address?.let { InetAddress.getByName(it) as Inet4Address }, problems.toList()))

    fun answer(address: String?, vararg problems: String) =
      deliver(
        C64Addresses.Resolution(
          address?.let { InetAddress.getByName(it) as Inet4Address },
          problems.map { C64Addresses.Problem("net", it) },
        ),
      )
  }

  /** A clock that runs the tasks which are due, in order, when it is moved on. */
  private class FakeClock {
    class Task(val dueAt: Long, val run: () -> Unit) {
      var cancelled = false
    }

    var now = 0L
    val tasks = mutableListOf<Task>()

    fun schedule(delayMs: Long, run: () -> Unit): () -> Unit {
      val task = Task(now + delayMs, run)
      tasks.add(task)
      return { task.cancelled = true }
    }

    fun pending() = tasks.filter { !it.cancelled }

    fun delays() = pending().map { it.dueAt - now }

    fun advance(ms: Long) {
      val end = now + ms
      while (true) {
        val next = pending().filter { it.dueAt <= end }.minByOrNull { it.dueAt } ?: break
        now = next.dueAt
        tasks.remove(next)
        next.run()
      }
      now = end
    }
  }

  private class Harness {
    val system = FakeSystem()
    val clock = FakeClock()
    val events = mutableListOf<String>()
    val warnings = mutableListOf<String>()
    val errors = mutableListOf<Throwable>()
    val targets = mutableListOf<Inet4Address?>()
    val lookups = mutableListOf<Lookup>()
    var identifier: (Int, Inet4Address, Int, (C64Identity) -> Unit) -> Unit = { _, _, _, deliver -> deliver(C64Identity.NOT_ANSWERING) }
    val binder =
      LocalNetworkBinder(
        system = system,
        onBindingChanged = { events.add("changed") },
        onTargetChanged = { targets.add(it) },
        resolve = { host, networks, deliver -> lookups.add(Lookup(host, networks, deliver)) },
        schedule = clock::schedule,
        warn = { message, error ->
          warnings.add(message)
          error?.let { errors.add(it) }
        },
        identify = { network, address, port, deliver -> identifier(network, address, port, deliver) },
      )
  }

  private fun harness(setup: FakeSystem.() -> Unit = {}) = Harness().also { it.system.setup() }

  @Test
  fun mobileDataAsDefaultWithAnUnvalidatedWifiBindsToTheWifiWhileAC64IsWanted() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)

    assertEquals(listOf<Int?>(2), h.system.calls)
    assertEquals(2, h.system.bound)
  }

  @Test
  fun aWifiAsTheDefaultNetworkMakesNoBindCallAtAll() {
    val h = harness { set(wifiWithInternet, mobile, wifiWithInternet) }

    h.binder.setC64Host(c64Host)
    h.binder.reconcile()
    h.binder.onResume()

    assertEquals(emptyList<Int?>(), h.system.calls)
    assertEquals(emptyList<String>(), h.events)
  }

  @Test
  fun anUnvalidatedWifiThatIsTheDefaultNetworkIsNotBoundEither() {
    val h = harness { set(wifiWithoutInternet, mobile, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun nothingIsBoundWhileNoC64IsWanted() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host(null)
    h.binder.reconcile()

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun noLongerWantingAC64ReleasesTheBinding() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)

    h.binder.setC64Host(null)

    assertEquals(listOf<Int?>(2, null), h.system.calls)
    assertNull(h.system.bound)
  }

  @Test
  fun theWifiGettingInternetAndBecomingTheDefaultReleasesTheBinding() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)

    h.system.set(wifiWithInternet, mobile, wifiWithInternet)
    h.binder.reconcile()

    assertNull(h.system.bound)
    assertEquals(listOf<Int?>(2, null), h.system.calls)
  }

  @Test
  fun theBoundNetworkBeingLostReleasesTheBindingAtOnce() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)

    h.system.set(mobile, mobile)
    h.binder.reconcile()

    assertNull(h.system.bound)
  }

  @Test
  fun aVpnAsTheDefaultNetworkNeverBindsAndReleasesAnExistingBinding() {
    val vpn = facts(3, vpn = true, wifi = true)
    val unbound = harness { set(vpn, mobile, vpn, wifiWithoutInternet) }
    unbound.binder.setC64Host(c64Host)
    assertEquals(emptyList<Int?>(), unbound.system.calls)

    val bound = harness { set(mobile, mobile, wifiWithoutInternet) }
    bound.binder.setC64Host(c64Host)
    bound.system.set(vpn, mobile, vpn, wifiWithoutInternet)
    bound.binder.reconcile()
    assertNull(bound.system.bound)
  }

  @Test
  fun aVpnOverMobileDataAsTheDefaultNeverBinds() {
    val vpnOverMobile = facts(5, vpn = true, cellular = true, siteLocalIpv4 = false)
    val h = harness { set(vpnOverMobile, vpnOverMobile, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun aWifiWithoutAPrivateIpv4AddressIsNotBoundTo() {
    val h = harness { set(mobile, mobile, facts(2, wifi = true, validated = false, siteLocalIpv4 = false)) }

    h.binder.setC64Host(c64Host)

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun aCaptiveWifiThatDoesNotContainTheC64IsNotBoundTo() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host("10.0.0.5")

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun aC64InsideThePrefixOfTheWifiBindsToTheWifi() {
    val wifi = facts(2, wifi = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("10.0.4.20"), 22)))
    val h = harness { set(mobile, mobile, wifi) }

    h.binder.setC64Host("10.0.7.9")

    assertEquals(2, h.system.bound)
  }

  @Test
  fun aC64JustOutsideThePrefixOfTheWifiDoesNotBind() {
    val wifi = facts(2, wifi = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("10.0.4.20"), 22)))
    val h = harness { set(mobile, mobile, wifi) }

    h.binder.setC64Host("10.0.8.1")

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun anEthernetThatDoesNotContainTheC64LosesToTheWifiThatDoes() {
    val ethernet =
      facts(4, ethernet = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("172.16.0.2"), 16)))
    val h = harness { set(mobile, mobile, ethernet, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)

    assertEquals(2, h.system.bound)
  }

  @Test
  fun aC64OnTheEthernetBindsToTheEthernetEvenWhenAWifiIsListedFirst() {
    val ethernet =
      facts(4, ethernet = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("172.16.0.2"), 16)))
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernet) }

    h.binder.setC64Host("172.16.9.9")

    assertEquals(4, h.system.bound)
  }

  @Test
  fun changingTheAddressOfTheC64MovesOrReleasesTheBinding() {
    val ethernet =
      facts(4, ethernet = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("172.16.0.2"), 16)))
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernet) }
    h.binder.setC64Host(c64Host)

    h.binder.setC64Host("172.16.9.9")
    h.binder.setC64Host("8.8.8.8")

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
  fun twoNetworksOnWhichNoC64AnswersBindNothingAndAreAskedAgainOnTheRetrySchedule() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host)

    asked.forEach { it.deliver(C64Identity.NOT_ANSWERING) }

    assertEquals(null, h.system.bound)
    assertEquals(LocalNetworkBinder.LookupState.FAILED, h.binder.lookupState())
    assertEquals(listOf(5_000L), h.clock.delays())
    h.clock.advance(5_000)
    assertEquals(4, asked.size)
    asked.drop(2).first { it.network == 4 }.deliver(C64Identity.NOT_ANSWERING)
    asked.drop(2).first { it.network == 2 }.deliver(C64Identity(true, "ID-WIFI"))
    assertEquals(2, h.system.bound)
    assertEquals(emptyList<Long>(), h.clock.delays().filter { it < LocalNetworkBinder.ANSWER_TTL_MS })
  }

  @Test
  fun aSecondNetworkThatHoldsTheAddressAndHasNoC64KeepsTheBindingInPlace() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)
    h.identifier = { network, _, _, deliver -> deliver(if (network == 2) C64Identity(true, "ID-WIFI") else C64Identity.NOT_ANSWERING) }

    h.system.set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet)
    h.binder.reconcile()

    assertEquals(listOf<Int?>(2), h.system.calls)
    assertEquals(2, h.system.bound)
  }

  @Test
  fun anUnchangedSnapshotBindsOnceHoweverOftenItIsReconciled() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    repeat(5) { h.binder.setC64Host(c64Host) }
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
      h.binder.setC64Host(c64Host)
      for (index in order) {
        h.system.set(states[index].first, *states[index].second.toTypedArray())
        h.binder.reconcile()
      }
      val last = states[order.last()]
      h.system.set(last.first, *last.second.toTypedArray())
      h.binder.reconcile()
      val expected = if (last.first == wifiWithInternet || last.second == listOf(mobile)) null else 2
      assertEquals("order $order", expected, h.system.bound)
    }
  }

  @Test
  fun aBindingThatIsNotTheDesiredOneIsRepairedOnResume() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)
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
  fun aRefusedBindIsNotRetriedUntilTheNextResume() {
    val h = harness {
      set(mobile, mobile, wifiWithoutInternet)
      refuseBinding = true
    }

    h.binder.setC64Host(c64Host)
    h.binder.reconcile()
    h.binder.reconcile()

    assertEquals(listOf<Int?>(2), h.system.calls)
    assertEquals(emptyList<String>(), h.events)

    h.system.refuseBinding = false
    h.binder.onResume()
    assertEquals(2, h.system.bound)
  }

  @Test
  fun aBindThatThrowsIsLoggedAndTreatedAsRefused() {
    val h = harness {
      set(mobile, mobile, wifiWithoutInternet)
      throwOnBinding = true
    }

    h.binder.setC64Host(c64Host)

    assertEquals(true, h.warnings.any { it.contains("failed") })
  }

  @Test
  fun aSnapshotThatCannotBeReadLeavesTheBindingAlone() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)
    h.system.throwOnSnapshot = true

    h.binder.reconcile()

    assertEquals(2, h.system.bound)
    assertEquals(1, h.warnings.size)
  }

  @Test
  fun aReleaseThatIsRefusedKeepsTheBinding() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)
    h.system.refuseBinding = true

    h.binder.setC64Host(null)

    assertEquals(2, h.system.bound)
  }

  @Test
  fun releasingOnDestroyUnbindsAndStopsWantingAC64() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)

    h.binder.release()
    h.binder.reconcile()

    assertNull(h.system.bound)
    assertEquals(listOf<Int?>(2, null), h.system.calls)
  }

  @Test
  fun everyChangeOfTheBindingTellsTheStatusReader() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)
    h.binder.setC64Host(null)

    assertEquals(listOf("changed", "changed"), h.events)
  }

  @Test
  fun aNameIsLookedUpOnceALocalNetworkAppearsAndThenBindsToTheNetworkThatHoldsItsAddress() {
    val h = harness { set(mobile, mobile) }

    h.binder.setC64Host("c64u")
    assertEquals(emptyList<String>(), h.lookups.map { it.host })

    h.system.set(mobile, mobile, wifiWithoutInternet)
    h.binder.reconcile()
    assertEquals(listOf("c64u"), h.lookups.map { it.host })
    assertEquals(listOf(2), h.lookups.single().networks)
    assertEquals(emptyList<Int?>(), h.system.calls)

    h.lookups.single().answer("192.168.1.146")

    assertEquals(2, h.system.bound)
    assertEquals(listOf("192.168.1.146"), h.targets.map { it?.hostAddress })
  }

  @Test
  fun anAddressThatWasFoundIsKeptUntilTheSetOfLocalNetworksChanges() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups.single().answer("192.168.1.146")

    repeat(3) { h.binder.reconcile() }
    assertEquals(1, h.lookups.size)

    h.system.set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet)
    h.binder.reconcile()

    assertEquals(2, h.lookups.size)
    assertEquals(listOf(2, 4), h.lookups.last().networks.sorted())
    assertEquals(null, h.targets.last())
  }

  @Test
  fun aLookupThatIsStillRunningIsNotStartedASecondTime() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host("c64u")
    repeat(3) { h.binder.reconcile() }

    assertEquals(1, h.lookups.size)
  }

  @Test
  fun aLookupWithoutAnAddressIsNotRepeatedOnTheNextCallbacks() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")

    h.lookups[0].answer(null, "no answer within 3000 ms")
    repeat(3) { h.binder.reconcile() }
    assertEquals(listOf(5_000L), h.clock.delays())
    h.clock.advance(4_999)

    assertEquals(1, h.lookups.size)
    assertEquals(1, h.clock.pending().size)
    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun aLookupWithoutAnAddressIsRepeatedAfterFiveSecondsAndThenBinds() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null, "no answer within 3000 ms")
    assertEquals(listOf(5_000L), h.clock.delays())

    h.clock.advance(5_000)
    assertEquals(2, h.lookups.size)
    h.lookups[1].answer("192.168.1.146")

    assertEquals(2, h.system.bound)
    assertEquals(listOf(BinderTtl), h.clock.delays())
  }

  @Test
  fun theDelayBetweenRepeatedLookupsGrowsToOneMinuteAndStaysThere() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    val delays = mutableListOf<Long>()

    repeat(6) {
      h.lookups.last().answer(null)
      delays.add(h.clock.delays().single())
      h.clock.advance(h.clock.delays().single())
    }

    assertEquals(listOf(5_000L, 15_000L, 60_000L, 60_000L, 60_000L, 60_000L), delays)
    assertEquals(7, h.lookups.size)
  }

  @Test
  fun aFailureAfterAnAnswerStartsTheDelaysAgainAtFiveSeconds() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null)
    h.clock.advance(5_000)
    h.lookups[1].answer("192.168.1.146")

    h.system.set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet)
    h.binder.reconcile()
    h.lookups[2].answer(null)

    assertEquals(listOf(5_000L), h.clock.delays())
  }

  @Test
  fun noRepeatIsScheduledWhileALookupIsStillRunning() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")

    h.clock.advance(120_000)

    assertEquals(1, h.lookups.size)
    assertEquals(emptyList<Long>(), h.clock.delays())
  }

  @Test
  fun theRepeatIsCancelledWhenTheHostChangesOrTheC64IsNoLongerWanted() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null)

    h.binder.setC64Host("other")
    assertEquals(emptyList<Long>(), h.clock.delays())
    h.lookups[1].answer(null)
    assertEquals(listOf(5_000L), h.clock.delays())
    h.binder.release()
    h.clock.advance(120_000)

    assertEquals(listOf("c64u", "other"), h.lookups.map { it.host })
    assertEquals(emptyList<Long>(), h.clock.delays())
  }

  @Test
  fun theRepeatIsCancelledAndStartedAgainWhenTheSetOfNetworksChanges() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null)

    h.system.set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet)
    h.binder.reconcile()
    assertEquals(2, h.lookups.size)
    h.clock.advance(5_000)

    assertEquals(2, h.lookups.size)
    h.lookups[1].answer(null)
    assertEquals(listOf(5_000L), h.clock.delays())
  }

  @Test
  fun aRepeatThatIsDueWhileTheWifiIsTheDefaultNetworkStartsNoLookup() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null)
    h.system.set(wifiWithInternet, mobile, wifiWithInternet)

    h.clock.advance(5_000)

    assertEquals(1, h.lookups.size)
  }

  @Test
  fun resumingRepeatsTheLookupAtOnceAndStartsTheDelaysAgain() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null)
    h.clock.advance(5_000)
    h.lookups[1].answer(null)
    assertEquals(listOf(15_000L), h.clock.delays())

    h.binder.onResume()
    assertEquals(3, h.lookups.size)
    h.lookups[2].answer(null)

    assertEquals(listOf(5_000L), h.clock.delays())
  }

  @Test
  fun aLookupWithoutAnAddressIsRepeatedWhenTheAppResumes() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null, "no answer within 3000 ms")

    h.binder.onResume()
    assertEquals(2, h.lookups.size)
    h.lookups[1].answer("192.168.1.146")

    assertEquals(2, h.system.bound)
  }

  @Test
  fun aLookupWithoutAnAddressIsRepeatedWhenTheSetOfNetworksChanges() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null)

    h.system.set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet)
    h.binder.reconcile()

    assertEquals(2, h.lookups.size)
    assertEquals(listOf(2, 4), h.lookups[1].networks.sorted())
  }

  @Test
  fun aLookupWithoutAnAddressIsRepeatedForAnotherHost() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null)

    h.binder.setC64Host("other")
    h.binder.setC64Host("c64u")

    assertEquals(listOf("c64u", "other", "c64u"), h.lookups.map { it.host })
  }

  @Test
  fun aLookupFailureIsLoggedOncePerHostHoweverOftenItIsRepeated() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")

    repeat(3) {
      h.lookups.last().answer(null, "no answer within 3000 ms")
      h.binder.onResume()
    }
    assertEquals(2, h.warnings.size)
    assertEquals(true, h.warnings.all { it.contains("c64u") })

    h.binder.setC64Host("other")
    h.lookups.last().answer(null)
    h.binder.onResume()
    h.lookups.last().answer(null)
    assertEquals(3, h.warnings.size)
  }

  @Test
  fun aDifferentFailureOfALaterLookupIsLoggedWithItsStackTraceAndTheSameOneIsNot() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups.last().answer(null, "no answer within 3000 ms")
    h.binder.onResume()
    val failure = java.net.SocketException("socket closed")
    h.lookups.last().answerWith(null, C64Addresses.Problem("net", "java.net.SocketException: socket closed", failure))
    h.binder.onResume()
    h.lookups.last().answerWith(null, C64Addresses.Problem("net", "java.net.SocketException: socket closed", failure))

    assertEquals(listOf<Throwable>(failure), h.errors)
    assertEquals(1, h.warnings.count { it.contains("socket closed") })
  }

  @Test
  fun aCleanAnswerLetsTheSameFailureBeLoggedAgainWhenItComesBack() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups.last().answer(null, "no answer within 3000 ms")
    h.binder.onResume()
    h.lookups.last().answer("192.168.1.146")
    h.clock.advance(LocalNetworkBinder.ANSWER_TTL_MS + 1)
    h.lookups.last().answer(null, "no answer within 3000 ms")

    assertEquals(2, h.warnings.count { it.contains("no answer within 3000 ms") })
  }

  @Test
  fun anAnswerForAnotherHostIsIgnored() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    val first = h.lookups.single()
    h.binder.setC64Host("other")
    first.answer("192.168.1.146")
    assertEquals(emptyList<Int?>(), h.system.calls)
    assertEquals(emptyList<Inet4Address?>(), h.targets)
  }

  @Test
  fun anAnswerAfterTheC64WasNoLongerWantedIsIgnoredAndNotLogged() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    val first = h.lookups.single()
    h.binder.setC64Host(null)

    first.answer(null, "no answer within 3000 ms")

    assertEquals(emptyList<String>(), h.warnings)
  }

  @Test
  fun anAnswerForAnOlderSetOfNetworksIsIgnoredAndDoesNotStartAnotherLookup() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    val older = h.lookups[0]
    h.system.set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet)
    h.binder.reconcile()
    assertEquals(2, h.lookups.size)

    older.answer("192.168.1.146")

    assertEquals(2, h.lookups.size)
    assertEquals(emptyList<Int?>(), h.system.calls)
    h.identifier = { network, _, _, deliver -> deliver(if (network == 4) C64Identity(true, "ID-ETHERNET") else C64Identity.NOT_ANSWERING) }
    h.lookups[1].answer("192.168.1.146")
    assertEquals(4, h.system.bound)
  }

  @Test
  fun noNameIsLookedUpWhileTheWifiIsTheDefaultNetwork() {
    val h = harness { set(wifiWithInternet, mobile, wifiWithInternet) }

    h.binder.setC64Host("c64u")
    h.binder.reconcile()

    assertEquals(emptyList<String>(), h.lookups.map { it.host })
  }

  @Test
  fun aDottedAddressIsNeverLookedUpAndIsPublishedAsTheTarget() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)
    h.binder.setC64Host(null)

    assertEquals(emptyList<String>(), h.lookups.map { it.host })
    assertEquals(listOf("192.168.1.146", null), h.targets.map { it?.hostAddress })
  }

  @Test
  fun aRefusedBindIsTriedAgainAfterTheBackoffAndNotOnEveryCallback() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.system.refuseBinding = true
    h.binder.setC64Host(c64Host)
    repeat(3) { h.binder.reconcile() }

    assertEquals(listOf<Int?>(2), h.system.calls)
    assertEquals(listOf(5_000L), h.clock.delays())

    h.system.refuseBinding = false
    h.clock.advance(5_000)

    assertEquals(2, h.system.bound)
    assertEquals(emptyList<Long>(), h.clock.delays())
  }

  @Test
  fun theDelaysBetweenRefusedBindsGrowAndAResumeStartsThemAgain() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.system.refuseBinding = true
    h.binder.setC64Host(c64Host)
    val delays = mutableListOf<Long>()

    repeat(4) {
      delays.add(h.clock.delays().single())
      h.clock.advance(h.clock.delays().single())
    }
    h.binder.onResume()

    assertEquals(listOf(5_000L, 15_000L, 60_000L, 60_000L), delays)
    assertEquals(listOf(5_000L), h.clock.delays())
  }

  @Test
  fun aRefusedHandoffReleasesTheOldBindingInsteadOfKeepingTrafficOnTheWrongNetwork() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet) }
    h.system.bound = 4
    h.system.refuseBindingTo = 2
    h.system.set(mobile, mobile, wifiWithoutInternet)
    h.events.clear()

    h.binder.setC64Host(c64Host)

    assertEquals(listOf<Int?>(2, null), h.system.calls)
    assertEquals(null, h.system.bound)
    assertEquals(listOf("changed"), h.events)
    assertEquals(false, h.warnings.any { it.contains("stays on the default network") })
  }

  @Test
  fun aLocalNetworkIsUsedWhenAndroidHasNoDefaultNetworkAtAll() {
    val h = harness { set(null, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)

    assertEquals(2, h.system.bound)
  }

  @Test
  fun aNameIsLookedUpWhenAndroidHasNoDefaultNetworkAtAll() {
    val h = harness { set(null, wifiWithoutInternet) }

    h.binder.setC64Host("c64u")
    h.lookups.single().answer(c64Host)

    assertEquals(2, h.system.bound)
  }

  private val ports = mutableListOf<Int>()

  private class Asked(val network: Int, val address: Inet4Address, val deliver: (C64Identity) -> Unit)

  private fun twoNetworksAnswering(): Pair<Harness, MutableList<Asked>> {
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet) }
    val asked = mutableListOf<Asked>()
    h.identifier = { network, address, port, deliver -> asked.add(Asked(network, address, deliver)).also { ports.add(port) } }
    return h to asked
  }

  @Test
  fun twoLocalNetworksWithTheAddressBindNothingUntilTheC64sOnThemHaveSaidWhoTheyAre() {
    val (h, asked) = twoNetworksAnswering()

    h.binder.setC64Host(c64Host, "ID-1")
    repeat(3) { h.binder.reconcile() }

    assertEquals(listOf(4, 2), asked.map { it.network })
    assertEquals(null, h.system.bound)
    assertEquals(LocalNetworkBinder.LookupState.PENDING, h.binder.lookupState())
  }

  @Test
  fun aBindingStaysWhileASecondNetworkThatHoldsTheAddressIsStillBeingAsked() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host, "ID-WIFI")
    val asked = mutableListOf<Asked>()
    h.identifier = { network, address, port, deliver -> asked.add(Asked(network, address, deliver)).also { ports.add(port) } }

    h.system.set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet)
    h.binder.reconcile()

    assertEquals(2, h.system.bound)
    assertEquals(listOf<Int?>(2), h.system.calls)
    asked.first { it.network == 4 }.deliver(C64Identity(true, "ID-ETHERNET"))
    asked.first { it.network == 2 }.deliver(C64Identity(true, "ID-WIFI"))
    assertEquals(2, h.system.bound)
    assertEquals(listOf<Int?>(2), h.system.calls)
  }

  @Test
  fun theNetworkWhoseC64HasTheSavedIdentityIsBoundWhateverTheOrderOfTheNetworks() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")

    asked.first { it.network == 4 }.deliver(C64Identity(true, "ID-ETHERNET"))
    asked.first { it.network == 2 }.deliver(C64Identity(true, "ID-WIFI"))

    assertEquals(2, h.system.bound)
    assertEquals(LocalNetworkBinder.LookupState.FOUND, h.binder.lookupState())
  }

  @Test
  fun theOnlyNetworkWhereAC64AnswersIsBoundWhenNoIdentityIsSaved() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host)

    asked.first { it.network == 4 }.deliver(C64Identity.NOT_ANSWERING)
    asked.first { it.network == 2 }.deliver(C64Identity(true, "ID-WIFI"))

    assertEquals(2, h.system.bound)
  }

  @Test
  fun aKnownIdentityThatNoNetworkConfirmsBindsNothingEvenWhenOtherC64sAnswer() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-OTHER")

    asked.first { it.network == 4 }.deliver(C64Identity(true, "ID-ETHERNET"))
    asked.first { it.network == 2 }.deliver(C64Identity(true, "ID-WIFI"))

    assertEquals(null, h.system.bound)
    assertEquals(1, h.warnings.count { it.contains("the saved C64 does not answer on any of them), so the app binds to none") })
  }

  @Test
  fun aKnownIdentityIsServedByTheFirstNetworkWhoseC64HidesItsIdBecauseItAsksForAPassword() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")

    asked.first { it.network == 4 }.deliver(C64Identity.NOT_ANSWERING)
    asked.first { it.network == 2 }.deliver(C64Identity(true, null))

    assertEquals(2, h.system.bound)
  }

  @Test
  fun aKnownIdentityPrefersTheMatchingNetworkToOneThatHidesItsId() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")

    asked.first { it.network == 4 }.deliver(C64Identity(true, null))
    asked.first { it.network == 2 }.deliver(C64Identity(true, "ID-WIFI"))

    assertEquals(2, h.system.bound)
  }

  @Test
  fun aKnownIdentityBindsNoNetworkWhereADifferentC64AnswersEvenWhenTheOtherNetworkIsSilent() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")

    asked.first { it.network == 4 }.deliver(C64Identity(true, "ID-OTHER"))
    asked.first { it.network == 2 }.deliver(C64Identity.NOT_ANSWERING)

    assertEquals(null, h.system.bound)
  }

  @Test
  fun aPasswordProtectedC64ReachedOverBothNetworksIsBoundToTheFirstWithoutASavedIdentity() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host)

    asked.forEach { it.deliver(C64Identity(true, null)) }

    assertEquals(4, h.system.bound)
  }

  @Test
  fun theHttpPortOfTheSavedC64IsUsedToAskWhoAnswers() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet) }
    h.identifier = { _, _, port, _ -> ports.add(port) }

    h.binder.setC64Host(c64Host, "ID-1", 8064)

    assertEquals(listOf(8064, 8064), ports)
  }

  @Test
  fun aChangedHttpPortAsksTheNetworksAgain() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet) }
    h.identifier = { _, _, port, _ -> ports.add(port) }
    h.binder.setC64Host(c64Host, "ID-1", 80)

    h.binder.setC64Host(c64Host, "ID-1", 8064)

    assertEquals(listOf(80, 80, 8064, 8064), ports)
  }

  @Test
  fun theRefreshOfAnAnswerThatIsDueWhileTheAppIsPausedStartsOnlyAtTheResume() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(c64Host)
    h.binder.onPause()

    h.clock.advance(LocalNetworkBinder.ANSWER_TTL_MS)

    assertEquals(1, h.lookups.size)
    h.binder.onResume()
    assertEquals(2, h.lookups.size)
  }

  @Test
  fun anUnknownIdentityBindsOnlyWhenOneNetworkAnswersAndNothingWhenTwoDo() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host)

    asked.first { it.network == 4 }.deliver(C64Identity(true, "ID-ETHERNET"))
    asked.first { it.network == 2 }.deliver(C64Identity(true, null))

    assertEquals(null, h.system.bound)
    assertEquals(listOf(5_000L), h.clock.delays())
  }

  @Test
  fun theSameC64ReachedOnBothNetworksIsBoundToTheFirstOfThem() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host)

    asked.forEach { it.deliver(C64Identity(true, "ID-SAME")) }

    assertEquals(4, h.system.bound)
  }

  @Test
  fun aKnownIdentityThatNoNetworkConfirmsIsAskedAgainAndBoundOnceTheC64Answers() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")
    asked.forEach { it.deliver(C64Identity.NOT_ANSWERING) }
    assertEquals(null, h.system.bound)

    h.clock.advance(5_000)
    asked.drop(2).forEach { it.deliver(C64Identity(true, if (it.network == 2) "ID-WIFI" else "ID-ETHERNET")) }

    assertEquals(2, h.system.bound)
  }

  @Test
  fun theNetworksAreAskedOnlyOnceHoweverOftenTheBinderReconciles() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")
    asked.forEach { it.deliver(C64Identity(true, if (it.network == 2) "ID-WIFI" else "ID-ETHERNET")) }

    repeat(3) { h.binder.reconcile() }

    assertEquals(2, asked.size)
  }

  @Test
  fun aSingleNetworkThatHoldsTheAddressIsNeverAsked() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    var asked = 0
    h.identifier = { _, _, _, _ -> asked++ }

    h.binder.setC64Host(c64Host, "ID-1")

    assertEquals(0, asked)
    assertEquals(2, h.system.bound)
  }

  @Test
  fun theDnsAnswerOfOneNetworkDoesNotOverrideTheSavedIdentity() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host("c64u", "ID-ETHERNET")

    h.lookups.single().deliver(C64Addresses.Resolution(ipv4(c64Host), emptyList(), 2))
    asked.first { it.network == 4 }.deliver(C64Identity(true, "ID-ETHERNET"))
    asked.first { it.network == 2 }.deliver(C64Identity(true, "ID-WIFI"))

    assertEquals(4, h.system.bound)
  }

  @Test
  fun anAnswerThatArrivesAfterTheHostChangedIsIgnored() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")
    h.binder.setC64Host(null)

    asked.forEach { it.deliver(C64Identity(true, "ID-WIFI")) }

    assertEquals(null, h.system.bound)
  }

  @Test
  fun aSingleMatchingNetworkIsBoundWithoutAnAmbiguityWarning() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)

    assertEquals(emptyList<String>(), h.warnings)
  }

  @Test
  fun anAnswerIsConfirmedAgainWhenItsTimeIsUpAndTheBindingStaysWhileItIs() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(c64Host)

    h.clock.advance(LocalNetworkBinder.ANSWER_TTL_MS)
    assertEquals(2, h.lookups.size)
    assertEquals(2, h.system.bound)
    h.lookups[1].answer(c64Host)

    assertEquals(2, h.system.bound)
    assertEquals(listOf(LocalNetworkBinder.ANSWER_TTL_MS), h.clock.delays())
  }

  @Test
  fun anAnswerThatChangedWhenItIsConfirmedAgainMovesTheBindingToTheNetworkThatHoldsTheNewOne() {
    val elsewhere = facts(5, wifi = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("10.0.0.5"), 24)))
    val h = harness { set(mobile, mobile, wifiWithoutInternet, elsewhere) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(c64Host)

    h.clock.advance(LocalNetworkBinder.ANSWER_TTL_MS)
    h.lookups[1].answer("10.0.0.9")

    assertEquals(5, h.system.bound)
  }

  @Test
  fun aRefreshThatFailsKeepsTheBindingAndIsRepeatedOnTheRetrySchedule() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(c64Host)

    h.clock.advance(LocalNetworkBinder.ANSWER_TTL_MS)
    h.lookups[1].answer(null, "no answer within 3000 ms")

    assertEquals(2, h.system.bound)
    assertEquals(listOf(5_000L), h.clock.delays())
    h.clock.advance(5_000)
    assertEquals(3, h.lookups.size)
    h.lookups[2].answer(null, "no answer within 3000 ms")
    assertEquals(2, h.system.bound)
    assertEquals(listOf(15_000L), h.clock.delays())
    h.clock.advance(15_000)
    h.lookups[3].answer(c64Host)
    assertEquals(2, h.system.bound)
    assertEquals(emptyList<Long>(), h.clock.delays().filter { it < LocalNetworkBinder.ANSWER_TTL_MS })
  }

  @Test
  fun aRefreshThatFailsAfterALinkChangeOfTheAnsweringNetworkDropsTheAnswer() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].deliver(C64Addresses.Resolution(ipv4(c64Host), emptyList(), 2))
    h.binder.onLinkPropertiesChanged(2)

    h.lookups[1].answer(null, "no answer within 3000 ms")

    assertEquals(null, h.system.bound)
  }

  @Test
  fun aFailedRefreshDoesNotStartALookupOnEveryCallbackWhileTheAnswerIsKept() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(c64Host)
    h.clock.advance(LocalNetworkBinder.ANSWER_TTL_MS)
    h.lookups[1].answer(null, "no answer within 3000 ms")

    repeat(3) { h.binder.reconcile() }

    assertEquals(2, h.lookups.size)
  }

  @Test
  fun anAnswerIsDroppedWhenALinkChangeLeavesNoLocalNetworkThatContainsIt() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(c64Host)
    val moved = facts(2, wifi = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("10.0.0.5"), 24)))

    h.system.set(mobile, mobile, moved)
    h.binder.reconcile()

    assertEquals(null, h.system.bound)
    assertEquals(2, h.lookups.size)
    h.lookups[1].answer("10.0.0.9")
    assertEquals(2, h.system.bound)
  }

  @Test
  fun anAnswerThatNoLocalNetworkContainsIsAFailureThatIsRetried() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")

    h.lookups[0].answer("172.16.9.9")

    assertEquals(emptyList<Int?>(), h.system.calls)
    assertEquals(listOf(5_000L), h.clock.delays())
    assertEquals(true, h.warnings.any { it.contains("answered 172.16.9.9, which no local network contains") })
    h.clock.advance(5_000)
    h.lookups[1].answer(c64Host)
    assertEquals(2, h.system.bound)
  }

  @Test
  fun everyProblemOfALookupIsLoggedWithItsStackTrace() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    val failure = java.net.UnknownHostException("c64u")

    h.lookups[0].answerWith(null, C64Addresses.Problem("net 2", failure.toString(), failure))

    assertEquals(listOf<Throwable>(failure), h.errors)
    assertEquals(true, h.warnings.any { it.contains("network net 2") })
  }

  @Test
  fun aProblemOnOneNetworkIsLoggedEvenWhenAnotherNetworkAnswered() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    val failure = java.net.UnknownHostException("c64u")

    h.lookups[0].answerWith(c64Host, C64Addresses.Problem("net 4", failure.toString(), failure))

    assertEquals(2, h.system.bound)
    assertEquals(listOf<Throwable>(failure), h.errors)
  }

  @Test
  fun aDisposedBinderReleasesTheBindingAndIgnoresEveryLaterCallAndAnswer() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(c64Host)
    assertEquals(2, h.system.bound)

    h.binder.dispose()
    h.binder.setC64Host(c64Host)
    h.binder.onResume()
    h.binder.reconcile()
    h.clock.advance(1_000_000)

    assertEquals(null, h.system.bound)
    assertEquals(emptyList<Long>(), h.clock.delays())
    assertEquals(1, h.lookups.size)
  }

  @Test
  fun anAnswerThatArrivesAfterDisposeBindsNothing() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.binder.dispose()

    h.lookups[0].answer(c64Host)

    assertEquals(null, h.system.bound)
    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun theLookupStateTellsWhetherTheLookupIsRunningFoundFailedOrNotNeeded() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    assertEquals(LocalNetworkBinder.LookupState.NOT_NEEDED, h.binder.lookupState())

    h.binder.setC64Host("c64u")
    assertEquals(LocalNetworkBinder.LookupState.PENDING, h.binder.lookupState())
    h.lookups[0].answer(null, "no answer within 3000 ms")
    assertEquals(LocalNetworkBinder.LookupState.FAILED, h.binder.lookupState())
    h.clock.advance(5_000)
    assertEquals(LocalNetworkBinder.LookupState.PENDING, h.binder.lookupState())
    h.lookups[1].answer(c64Host)
    assertEquals(LocalNetworkBinder.LookupState.FOUND, h.binder.lookupState())
    h.binder.dispose()
    assertEquals(LocalNetworkBinder.LookupState.NOT_NEEDED, h.binder.lookupState())
  }

  @Test
  fun aNameIsNotLookedUpWhileTheWifiIsTheDefaultNetworkSoNoLookupIsNeeded() {
    val h = harness { set(wifiWithInternet, wifiWithInternet) }

    h.binder.setC64Host("c64u")

    assertEquals(LocalNetworkBinder.LookupState.NOT_NEEDED, h.binder.lookupState())
  }

  @Test
  fun everyEndOfALookupIsReported() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    var ended = 0
    h.binder.onLookupEnded = { ended++ }
    h.binder.setC64Host("c64u")

    h.lookups[0].answer(null, "no answer")
    h.clock.advance(5_000)
    h.lookups[1].answer(c64Host)

    assertEquals(2, ended)
  }

  @Test
  fun aRefusedReleaseIsRepeatedWithGrowingDelaysUntilAndroidAcceptsIt() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)
    assertEquals(2, h.system.bound)
    h.system.refuseBinding = true

    h.binder.setC64Host(null)
    assertEquals(2, h.system.bound)
    h.clock.advance(5_000)
    assertEquals(2, h.system.bound)
    h.system.refuseBinding = false
    h.clock.advance(14_999)
    assertEquals(2, h.system.bound)
    h.clock.advance(1)

    assertEquals(null, h.system.bound)
  }

  @Test
  fun aRefusedReleaseIsNotRepeatedAfterTheBinderIsDisposed() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)
    h.system.refuseBinding = true
    h.binder.setC64Host(null)
    h.binder.dispose()
    h.system.refuseBinding = false

    h.clock.advance(120_000)

    assertEquals(2, h.system.bound)
    assertEquals(0, h.clock.pending().size)
  }

  @Test
  fun aChangeOfTheAnsweringNetworksLinkPropertiesAsksTheNameAgainWhileTheBindingStays() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].deliver(C64Addresses.Resolution(ipv4(c64Host), emptyList(), 2))

    h.binder.onLinkPropertiesChanged(1)
    assertEquals(1, h.lookups.size)
    h.binder.onLinkPropertiesChanged(2)

    assertEquals(2, h.lookups.size)
    assertEquals(2, h.system.bound)
  }

  @Test
  fun aChangeOfLinkPropertiesBeforeAnyAnswerOrForAnAddressedHostAsksNothing() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)

    h.binder.onLinkPropertiesChanged(2)

    assertEquals(0, h.lookups.size)
  }

  @Test
  fun inTheBackgroundNoRetryRunsAndAResumeStartsTheLookupAgain() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null, "no answer within 3000 ms")
    assertEquals(listOf(5_000L), h.clock.delays())

    h.binder.onPause()
    h.clock.advance(120_000)
    h.binder.reconcile()

    assertEquals(emptyList<Long>(), h.clock.delays())
    assertEquals(1, h.lookups.size)
    h.binder.onResume()
    assertEquals(2, h.lookups.size)
  }

  @Test
  fun inTheBackgroundARefusedBindIsNotRetriedAndAResumeTriesAgain() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.system.refuseBinding = true
    h.binder.setC64Host(c64Host)
    assertEquals(listOf(5_000L), h.clock.delays())

    h.binder.onPause()
    h.clock.advance(120_000)

    assertEquals(listOf<Int?>(2), h.system.calls)
    h.system.refuseBinding = false
    h.binder.onResume()
    assertEquals(2, h.system.bound)
  }

  @Test
  fun aFailedRefreshThatWasPausedIsRefreshedWhenTheAppResumes() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(c64Host)
    h.clock.advance(LocalNetworkBinder.ANSWER_TTL_MS)
    h.lookups[1].answer(null, "no answer within 3000 ms")
    h.binder.onPause()

    h.binder.onResume()

    assertEquals(3, h.lookups.size)
    assertEquals(2, h.system.bound)
  }

  @Test
  fun disposeStopsTheRetryOfARefusedRelease() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)
    assertEquals(2, h.system.bound)
    h.system.refuseBinding = true

    h.binder.dispose()

    assertEquals(emptyList<Long>(), h.clock.delays())
  }

  @Test
  fun aFailedAnswerThatArrivesAfterDisposeSchedulesNothingAndLogsNothing() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.binder.dispose()
    val warnings = h.warnings.size

    h.lookups[0].answer(null, "no answer within 3000 ms")

    assertEquals(emptyList<Long>(), h.clock.delays())
    assertEquals(warnings, h.warnings.size)
  }

  @Test
  fun aLookupThatFailsAfterThePauseSchedulesNoRetry() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.binder.onPause()

    h.lookups[0].answer(null, "no answer within 3000 ms")

    assertEquals(emptyList<Long>(), h.clock.delays())
  }

  @Test
  fun aBindThatIsRefusedAfterThePauseSchedulesNoRetryAndAResumeTriesAgain() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.onPause()
    h.system.refuseBinding = true

    h.binder.setC64Host(c64Host)

    assertEquals(emptyList<Long>(), h.clock.delays())
    h.system.refuseBinding = false
    h.binder.onResume()
    assertEquals(2, h.system.bound)
  }

  @Test
  fun aLinkChangeWhileTheNameIsLookedUpReplacesThatLookupAndIgnoresItsAnswer() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")

    h.binder.onLinkPropertiesChanged(2)
    assertEquals(2, h.lookups.size)
    h.lookups[0].deliver(C64Addresses.Resolution(ipv4("192.168.1.99"), emptyList(), 2))
    assertEquals(null, h.system.bound)
    h.lookups[1].deliver(C64Addresses.Resolution(ipv4(c64Host), emptyList(), 2))

    assertEquals(2, h.system.bound)
  }

  @Test
  fun aKeptAnswerIsDroppedWhenTheNetworkThatGaveItNoLongerContainsItEvenIfAnotherNetworkDoes() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet) }
    h.identifier = { network, _, _, deliver -> deliver(if (network == 2) C64Identity(true, "ID-WIFI") else C64Identity.NOT_ANSWERING) }
    h.binder.setC64Host("c64u", "ID-WIFI")
    h.lookups[0].deliver(C64Addresses.Resolution(ipv4(c64Host), emptyList(), 2))
    val moved = facts(2, wifi = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("10.0.0.5"), 24)))

    h.system.set(mobile, mobile, moved, ethernetWithoutInternet)
    h.binder.reconcile()

    assertEquals(2, h.lookups.size)
  }

  @Test
  fun anAmbiguityThatBindsNothingAndARefusedBindAreReportedAsFailedNotFound() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.system.refuseBinding = true

    h.binder.setC64Host(c64Host)

    assertEquals(LocalNetworkBinder.LookupState.FAILED, h.binder.lookupState())
  }
}
