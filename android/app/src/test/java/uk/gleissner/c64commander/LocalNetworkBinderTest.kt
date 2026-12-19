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
  fun `mobile data as the default with an unvalidated Wi-Fi binds to the Wi-Fi while a C64 is wanted`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)

    assertEquals(listOf<Int?>(2), h.system.calls)
    assertEquals(2, h.system.bound)
  }

  @Test
  fun `a Wi-Fi as the default network makes no bind call at all`() {
    val h = harness { set(wifiWithInternet, mobile, wifiWithInternet) }

    h.binder.setC64Host(c64Host)
    h.binder.reconcile()
    h.binder.onResume()

    assertEquals(emptyList<Int?>(), h.system.calls)
    assertEquals(emptyList<String>(), h.events)
  }

  @Test
  fun `an unvalidated Wi-Fi that is the default network is not bound either`() {
    val h = harness { set(wifiWithoutInternet, mobile, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun `nothing is bound while no C64 is wanted`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host(null)
    h.binder.reconcile()

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun `no longer wanting a C64 releases the binding`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)

    h.binder.setC64Host(null)

    assertEquals(listOf<Int?>(2, null), h.system.calls)
    assertNull(h.system.bound)
  }

  @Test
  fun `the Wi-Fi getting internet and becoming the default releases the binding`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)

    h.system.set(wifiWithInternet, mobile, wifiWithInternet)
    h.binder.reconcile()

    assertNull(h.system.bound)
    assertEquals(listOf<Int?>(2, null), h.system.calls)
  }

  @Test
  fun `the bound network being lost releases the binding at once`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)

    h.system.set(mobile, mobile)
    h.binder.reconcile()

    assertNull(h.system.bound)
  }

  @Test
  fun `a VPN as the default network never binds and releases an existing binding`() {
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
  fun `a VPN over mobile data as the default never binds`() {
    val vpnOverMobile = facts(5, vpn = true, cellular = true, siteLocalIpv4 = false)
    val h = harness { set(vpnOverMobile, vpnOverMobile, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun `a Wi-Fi without a private IPv4 address is not bound to`() {
    val h = harness { set(mobile, mobile, facts(2, wifi = true, validated = false, siteLocalIpv4 = false)) }

    h.binder.setC64Host(c64Host)

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun `a captive Wi-Fi that does not contain the C64 is not bound to`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host("10.0.0.5")

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun `a C64 inside the prefix of the Wi-Fi binds to the Wi-Fi`() {
    val wifi = facts(2, wifi = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("10.0.4.20"), 22)))
    val h = harness { set(mobile, mobile, wifi) }

    h.binder.setC64Host("10.0.7.9")

    assertEquals(2, h.system.bound)
  }

  @Test
  fun `a C64 just outside the prefix of the Wi-Fi does not bind`() {
    val wifi = facts(2, wifi = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("10.0.4.20"), 22)))
    val h = harness { set(mobile, mobile, wifi) }

    h.binder.setC64Host("10.0.8.1")

    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun `an Ethernet that does not contain the C64 loses to the Wi-Fi that does`() {
    val ethernet =
      facts(4, ethernet = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("172.16.0.2"), 16)))
    val h = harness { set(mobile, mobile, ethernet, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)

    assertEquals(2, h.system.bound)
  }

  @Test
  fun `a C64 on the Ethernet binds to the Ethernet even when a Wi-Fi is listed first`() {
    val ethernet =
      facts(4, ethernet = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("172.16.0.2"), 16)))
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernet) }

    h.binder.setC64Host("172.16.9.9")

    assertEquals(4, h.system.bound)
  }

  @Test
  fun `changing the address of the C64 moves or releases the binding`() {
    val ethernet =
      facts(4, ethernet = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("172.16.0.2"), 16)))
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernet) }
    h.binder.setC64Host(c64Host)

    h.binder.setC64Host("172.16.9.9")
    h.binder.setC64Host("8.8.8.8")

    assertEquals(listOf<Int?>(2, 4, null), h.system.calls)
  }

  @Test
  fun `a prefix of length thirty-two contains only its own address`() {
    val subnet = Ipv4Subnet(ipv4("192.168.1.20"), 32)

    assertEquals(true, subnet.contains(ipv4("192.168.1.20")))
    assertEquals(false, subnet.contains(ipv4("192.168.1.21")))
    assertEquals(true, Ipv4Subnet(ipv4("192.168.1.20"), 0).contains(ipv4("10.1.1.1")))
  }

  @Test
  fun `two networks on which no C64 answers bind nothing and are asked again on the retry schedule`() {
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
  fun `a second network that holds the address and has no C64 keeps the binding in place`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)
    h.identifier = { network, _, _, deliver -> deliver(if (network == 2) C64Identity(true, "ID-WIFI") else C64Identity.NOT_ANSWERING) }

    h.system.set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet)
    h.binder.reconcile()

    assertEquals(listOf<Int?>(2), h.system.calls)
    assertEquals(2, h.system.bound)
  }

  @Test
  fun `an unchanged snapshot binds once however often it is reconciled`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    repeat(5) { h.binder.setC64Host(c64Host) }
    repeat(5) { h.binder.reconcile() }

    assertEquals(listOf<Int?>(2), h.system.calls)
  }

  @Test
  fun `every order of the callbacks of one change ends in the same binding`() {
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
  fun `a binding that is not the desired one is repaired on resume`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)
    h.system.bound = 99

    h.binder.onResume()

    assertEquals(2, h.system.bound)
  }

  @Test
  fun `a binding left behind while nothing is wanted is released on resume`() {
    val h = harness { set(wifiWithInternet, mobile, wifiWithInternet) }
    h.system.bound = 2

    h.binder.onResume()

    assertNull(h.system.bound)
  }

  @Test
  fun `a refused bind is not retried until the next resume`() {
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
  fun `a bind that throws is logged and treated as refused`() {
    val h = harness {
      set(mobile, mobile, wifiWithoutInternet)
      throwOnBinding = true
    }

    h.binder.setC64Host(c64Host)

    assertEquals(true, h.warnings.any { it.contains("failed") })
  }

  @Test
  fun `a snapshot that cannot be read leaves the binding alone`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)
    h.system.throwOnSnapshot = true

    h.binder.reconcile()

    assertEquals(2, h.system.bound)
    assertEquals(1, h.warnings.size)
  }

  @Test
  fun `a release that is refused keeps the binding`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)
    h.system.refuseBinding = true

    h.binder.setC64Host(null)

    assertEquals(2, h.system.bound)
  }

  @Test
  fun `releasing on destroy unbinds and stops wanting a C64`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)

    h.binder.release()
    h.binder.reconcile()

    assertNull(h.system.bound)
    assertEquals(listOf<Int?>(2, null), h.system.calls)
  }

  @Test
  fun `every change of the binding tells the status reader`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)
    h.binder.setC64Host(null)

    assertEquals(listOf("changed", "changed"), h.events)
  }

  @Test
  fun `a name is looked up once a local network appears and binds to the network that holds its address`() {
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
  fun `an address that was found is kept until the set of local networks changes`() {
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
  fun `a lookup that is still running is not started a second time`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host("c64u")
    repeat(3) { h.binder.reconcile() }

    assertEquals(1, h.lookups.size)
  }

  @Test
  fun `a lookup without an address is not repeated on the next callbacks`() {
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
  fun `a lookup without an address is repeated after five seconds and then binds`() {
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
  fun `the delay between repeated lookups grows to one minute and stays there`() {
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
  fun `a failure after an answer starts the delays again at five seconds`() {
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
  fun `no repeat is scheduled while a lookup is still running`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")

    h.clock.advance(120_000)

    assertEquals(1, h.lookups.size)
    assertEquals(emptyList<Long>(), h.clock.delays())
  }

  @Test
  fun `the repeat is canceled when the host changes or the C64 is no longer wanted`() {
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
  fun `the repeat is canceled and started again when the set of networks changes`() {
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
  fun `a repeat that is due while the Wi-Fi is the default network starts no lookup`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null)
    h.system.set(wifiWithInternet, mobile, wifiWithInternet)

    h.clock.advance(5_000)

    assertEquals(1, h.lookups.size)
  }

  @Test
  fun `resuming repeats the lookup at once and starts the delays again`() {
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
  fun `a lookup without an address is repeated when the app resumes`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null, "no answer within 3000 ms")

    h.binder.onResume()
    assertEquals(2, h.lookups.size)
    h.lookups[1].answer("192.168.1.146")

    assertEquals(2, h.system.bound)
  }

  @Test
  fun `a lookup without an address is repeated when the set of networks changes`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null)

    h.system.set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet)
    h.binder.reconcile()

    assertEquals(2, h.lookups.size)
    assertEquals(listOf(2, 4), h.lookups[1].networks.sorted())
  }

  @Test
  fun `a lookup without an address is repeated for another host`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(null)

    h.binder.setC64Host("other")
    h.binder.setC64Host("c64u")

    assertEquals(listOf("c64u", "other", "c64u"), h.lookups.map { it.host })
  }

  @Test
  fun `a lookup failure is logged once per host however often it is repeated`() {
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
  fun `a different failure of a later lookup is logged with its stack trace and the same one is not`() {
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
  fun `a clean answer lets the same failure be logged again when it comes back`() {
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
  fun `an answer for another host is ignored`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    val first = h.lookups.single()
    h.binder.setC64Host("other")
    first.answer("192.168.1.146")
    assertEquals(emptyList<Int?>(), h.system.calls)
    assertEquals(emptyList<Inet4Address?>(), h.targets)
  }

  @Test
  fun `an answer after the C64 was no longer wanted is ignored and not logged`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    val first = h.lookups.single()
    h.binder.setC64Host(null)

    first.answer(null, "no answer within 3000 ms")

    assertEquals(emptyList<String>(), h.warnings)
  }

  @Test
  fun `an answer for an older set of networks is ignored and does not start another lookup`() {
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
  fun `no name is looked up while the Wi-Fi is the default network`() {
    val h = harness { set(wifiWithInternet, mobile, wifiWithInternet) }

    h.binder.setC64Host("c64u")
    h.binder.reconcile()

    assertEquals(emptyList<String>(), h.lookups.map { it.host })
  }

  @Test
  fun `a dotted address is never looked up and is published as the target`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)
    h.binder.setC64Host(null)

    assertEquals(emptyList<String>(), h.lookups.map { it.host })
    assertEquals(listOf("192.168.1.146", null), h.targets.map { it?.hostAddress })
  }

  @Test
  fun `a refused bind is tried again after the backoff and not on every callback`() {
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
  fun `the delays between refused binds grow and a resume starts them again`() {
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
  fun `a refused handoff releases the old binding instead of keeping traffic on the wrong network`() {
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
  fun `a local network is used when Android has no default network at all`() {
    val h = harness { set(null, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)

    assertEquals(2, h.system.bound)
  }

  @Test
  fun `a name is looked up when Android has no default network at all`() {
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
  fun `two local networks with the address bind nothing until the C64s on them have said who they are`() {
    val (h, asked) = twoNetworksAnswering()

    h.binder.setC64Host(c64Host, "ID-1")
    repeat(3) { h.binder.reconcile() }

    assertEquals(listOf(4, 2), asked.map { it.network })
    assertEquals(null, h.system.bound)
    assertEquals(LocalNetworkBinder.LookupState.PENDING, h.binder.lookupState())
  }

  @Test
  fun `a binding stays while a second network that holds the address is still being asked`() {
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
  fun `the network whose C64 has the saved identity is bound whatever the order of the networks`() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")

    asked.first { it.network == 4 }.deliver(C64Identity(true, "ID-ETHERNET"))
    asked.first { it.network == 2 }.deliver(C64Identity(true, "ID-WIFI"))

    assertEquals(2, h.system.bound)
    assertEquals(LocalNetworkBinder.LookupState.FOUND, h.binder.lookupState())
  }

  @Test
  fun `the only network where a C64 answers is bound when no identity is saved`() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host)

    asked.first { it.network == 4 }.deliver(C64Identity.NOT_ANSWERING)
    asked.first { it.network == 2 }.deliver(C64Identity(true, "ID-WIFI"))

    assertEquals(2, h.system.bound)
  }

  @Test
  fun `a known identity that no network confirms binds nothing even when other C64s answer`() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-OTHER")

    asked.first { it.network == 4 }.deliver(C64Identity(true, "ID-ETHERNET"))
    asked.first { it.network == 2 }.deliver(C64Identity(true, "ID-WIFI"))

    assertEquals(null, h.system.bound)
    assertEquals(1, h.warnings.count { it.contains("the saved C64 does not answer on any of them), so the app binds to none") })
  }

  @Test
  fun `a known identity is served by the first network whose C64 hides its ID behind a password`() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")

    asked.first { it.network == 4 }.deliver(C64Identity.NOT_ANSWERING)
    asked.first { it.network == 2 }.deliver(C64Identity(true, null))

    assertEquals(2, h.system.bound)
  }

  @Test
  fun `a known identity prefers the matching network to one that hides its ID`() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")

    asked.first { it.network == 4 }.deliver(C64Identity(true, null))
    asked.first { it.network == 2 }.deliver(C64Identity(true, "ID-WIFI"))

    assertEquals(2, h.system.bound)
  }

  @Test
  fun `a known identity binds no network where a different C64 answers, even if the other is silent`() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")

    asked.first { it.network == 4 }.deliver(C64Identity(true, "ID-OTHER"))
    asked.first { it.network == 2 }.deliver(C64Identity.NOT_ANSWERING)

    assertEquals(null, h.system.bound)
  }

  @Test
  fun `a password-protected C64 reached over both networks is bound to the first without a saved identity`() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host)

    asked.forEach { it.deliver(C64Identity(true, null)) }

    assertEquals(4, h.system.bound)
  }

  @Test
  fun `the HTTP port of the saved C64 is used to ask who answers`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet) }
    h.identifier = { _, _, port, _ -> ports.add(port) }

    h.binder.setC64Host(c64Host, "ID-1", 8064)

    assertEquals(listOf(8064, 8064), ports)
  }

  @Test
  fun `a changed HTTP port asks the networks again`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet, ethernetWithoutInternet) }
    h.identifier = { _, _, port, _ -> ports.add(port) }
    h.binder.setC64Host(c64Host, "ID-1", 80)

    h.binder.setC64Host(c64Host, "ID-1", 8064)

    assertEquals(listOf(80, 80, 8064, 8064), ports)
  }

  @Test
  fun `the refresh of an answer that is due while the app is paused starts only at the resume`() {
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
  fun `an unknown identity binds only when one network answers and nothing when two do`() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host)

    asked.first { it.network == 4 }.deliver(C64Identity(true, "ID-ETHERNET"))
    asked.first { it.network == 2 }.deliver(C64Identity(true, null))

    assertEquals(null, h.system.bound)
    assertEquals(listOf(5_000L), h.clock.delays())
  }

  @Test
  fun `the same C64 reached on both networks is bound to the first of them`() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host)

    asked.forEach { it.deliver(C64Identity(true, "ID-SAME")) }

    assertEquals(4, h.system.bound)
  }

  @Test
  fun `a known identity that no network confirms is asked again and bound once the C64 answers`() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")
    asked.forEach { it.deliver(C64Identity.NOT_ANSWERING) }
    assertEquals(null, h.system.bound)

    h.clock.advance(5_000)
    asked.drop(2).forEach { it.deliver(C64Identity(true, if (it.network == 2) "ID-WIFI" else "ID-ETHERNET")) }

    assertEquals(2, h.system.bound)
  }

  @Test
  fun `the networks are asked only once however often the binder reconciles`() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")
    asked.forEach { it.deliver(C64Identity(true, if (it.network == 2) "ID-WIFI" else "ID-ETHERNET")) }

    repeat(3) { h.binder.reconcile() }

    assertEquals(2, asked.size)
  }

  @Test
  fun `a single network that holds the address is never asked`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    var asked = 0
    h.identifier = { _, _, _, _ -> asked++ }

    h.binder.setC64Host(c64Host, "ID-1")

    assertEquals(0, asked)
    assertEquals(2, h.system.bound)
  }

  @Test
  fun `the DNS answer of one network does not override the saved identity`() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host("c64u", "ID-ETHERNET")

    h.lookups.single().deliver(C64Addresses.Resolution(ipv4(c64Host), emptyList(), 2))
    asked.first { it.network == 4 }.deliver(C64Identity(true, "ID-ETHERNET"))
    asked.first { it.network == 2 }.deliver(C64Identity(true, "ID-WIFI"))

    assertEquals(4, h.system.bound)
  }

  @Test
  fun `an answer that arrives after the host changed is ignored`() {
    val (h, asked) = twoNetworksAnswering()
    h.binder.setC64Host(c64Host, "ID-WIFI")
    h.binder.setC64Host(null)

    asked.forEach { it.deliver(C64Identity(true, "ID-WIFI")) }

    assertEquals(null, h.system.bound)
  }

  @Test
  fun `a single matching network is bound without an ambiguity warning`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }

    h.binder.setC64Host(c64Host)

    assertEquals(emptyList<String>(), h.warnings)
  }

  @Test
  fun `an answer is confirmed again when its time is up and the binding stays while it is`() {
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
  fun `a changed answer on confirmation moves the binding to the network that holds the new one`() {
    val elsewhere = facts(5, wifi = true, validated = false, subnets = listOf(Ipv4Subnet(ipv4("10.0.0.5"), 24)))
    val h = harness { set(mobile, mobile, wifiWithoutInternet, elsewhere) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(c64Host)

    h.clock.advance(LocalNetworkBinder.ANSWER_TTL_MS)
    h.lookups[1].answer("10.0.0.9")

    assertEquals(5, h.system.bound)
  }

  @Test
  fun `a refresh that fails keeps the binding and is repeated on the retry schedule`() {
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
  fun `a refresh that fails after a link change of the answering network drops the answer`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].deliver(C64Addresses.Resolution(ipv4(c64Host), emptyList(), 2))
    h.binder.onLinkPropertiesChanged(2)

    h.lookups[1].answer(null, "no answer within 3000 ms")

    assertEquals(null, h.system.bound)
  }

  @Test
  fun `a failed refresh does not start a lookup on every callback while the answer is kept`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.lookups[0].answer(c64Host)
    h.clock.advance(LocalNetworkBinder.ANSWER_TTL_MS)
    h.lookups[1].answer(null, "no answer within 3000 ms")

    repeat(3) { h.binder.reconcile() }

    assertEquals(2, h.lookups.size)
  }

  @Test
  fun `an answer is dropped when a link change leaves no local network that contains it`() {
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
  fun `an answer that no local network contains is a failure that is retried`() {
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
  fun `every problem of a lookup is logged with its stack trace`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    val failure = java.net.UnknownHostException("c64u")

    h.lookups[0].answerWith(null, C64Addresses.Problem("net 2", failure.toString(), failure))

    assertEquals(listOf<Throwable>(failure), h.errors)
    assertEquals(true, h.warnings.any { it.contains("network net 2") })
  }

  @Test
  fun `a problem on one network is logged even when another network answered`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    val failure = java.net.UnknownHostException("c64u")

    h.lookups[0].answerWith(c64Host, C64Addresses.Problem("net 4", failure.toString(), failure))

    assertEquals(2, h.system.bound)
    assertEquals(listOf<Throwable>(failure), h.errors)
  }

  @Test
  fun `a disposed binder releases the binding and ignores every later call and answer`() {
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
  fun `an answer that arrives after dispose binds nothing`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.binder.dispose()

    h.lookups[0].answer(c64Host)

    assertEquals(null, h.system.bound)
    assertEquals(emptyList<Int?>(), h.system.calls)
  }

  @Test
  fun `the lookup state tells whether the lookup is running, found, failed or not needed`() {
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
  fun `a name is not looked up while the Wi-Fi is the default network so no lookup is needed`() {
    val h = harness { set(wifiWithInternet, wifiWithInternet) }

    h.binder.setC64Host("c64u")

    assertEquals(LocalNetworkBinder.LookupState.NOT_NEEDED, h.binder.lookupState())
  }

  @Test
  fun `every end of a lookup is reported`() {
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
  fun `a refused release is repeated with growing delays until Android accepts it`() {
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
  fun `a refused release is not repeated after the binder is disposed`() {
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
  fun `a change of the answering network's link properties asks the name again while the binding stays`() {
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
  fun `a change of link properties before any answer or for an addressed host asks nothing`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)

    h.binder.onLinkPropertiesChanged(2)

    assertEquals(0, h.lookups.size)
  }

  @Test
  fun `in the background no retry runs and a resume starts the lookup again`() {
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
  fun `in the background a refused bind is not retried and a resume tries again`() {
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
  fun `a failed refresh that was paused is refreshed when the app resumes`() {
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
  fun `dispose stops the retry of a refused release`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host(c64Host)
    assertEquals(2, h.system.bound)
    h.system.refuseBinding = true

    h.binder.dispose()

    assertEquals(emptyList<Long>(), h.clock.delays())
  }

  @Test
  fun `a failed answer that arrives after dispose schedules nothing and logs nothing`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.binder.dispose()
    val warnings = h.warnings.size

    h.lookups[0].answer(null, "no answer within 3000 ms")

    assertEquals(emptyList<Long>(), h.clock.delays())
    assertEquals(warnings, h.warnings.size)
  }

  @Test
  fun `a lookup that fails after the pause schedules no retry`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.binder.setC64Host("c64u")
    h.binder.onPause()

    h.lookups[0].answer(null, "no answer within 3000 ms")

    assertEquals(emptyList<Long>(), h.clock.delays())
  }

  @Test
  fun `a bind that is refused after the pause schedules no retry and a resume tries again`() {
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
  fun `a link change while the name is looked up replaces that lookup and ignores its answer`() {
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
  fun `a kept answer is dropped when its network no longer contains it, even if another network does`() {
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
  fun `an ambiguity that binds nothing and a refused bind are reported as failed, not found`() {
    val h = harness { set(mobile, mobile, wifiWithoutInternet) }
    h.system.refuseBinding = true

    h.binder.setC64Host(c64Host)

    assertEquals(LocalNetworkBinder.LookupState.FAILED, h.binder.lookupState())
  }
}
