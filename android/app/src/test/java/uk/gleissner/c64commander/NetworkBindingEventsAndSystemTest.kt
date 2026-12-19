/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class NetworkBindingEventsAndSystemTest {
  @Test
  fun `every subscriber hears an event until it unsubscribes`() {
    val first = mutableListOf<String>()
    val second = mutableListOf<String>()
    val firstListener: () -> Unit = { first.add("event") }
    val secondListener: () -> Unit = { second.add("event") }
    NetworkBindingEvents.subscribe(firstListener)
    NetworkBindingEvents.subscribe(secondListener)

    NetworkBindingEvents.fire()
    NetworkBindingEvents.unsubscribe(firstListener)
    NetworkBindingEvents.fire()
    NetworkBindingEvents.unsubscribe(secondListener)
    NetworkBindingEvents.fire()

    assertEquals(1, first.size)
    assertEquals(2, second.size)
  }

  @Test
  fun `a listener subscribed twice hears each event once`() {
    val heard = mutableListOf<String>()
    val listener: () -> Unit = { heard.add("event") }
    NetworkBindingEvents.subscribe(listener)
    NetworkBindingEvents.subscribe(listener)

    NetworkBindingEvents.fire()
    NetworkBindingEvents.unsubscribe(listener)

    assertEquals(1, heard.size)
  }

  @Test
  fun `the snapshot of the system lists the default, the networks and the binding`() {
    val connectivity = FakeConnectivity()
    val mobile = connectivity.network(cellular = true)
    val wifi = connectivity.network(wifi = true, validated = false, address = "192.168.1.20")
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, wifi)
    connectivity.bound = wifi

    val snapshot = AndroidNetworkSystem(connectivity.manager).snapshot()

    assertSame(mobile, snapshot.default?.network)
    assertEquals(listOf(mobile, wifi), snapshot.all.map { it.network })
    assertTrue(snapshot.all[0].flags.cellular)
    assertTrue(snapshot.all[1].flags.wifi)
    assertFalse(snapshot.all[1].validated)
    assertEquals(listOf(Ipv4Subnet(C64Addresses.literal("192.168.1.20")!!, 24)), snapshot.all[1].subnets)
    assertSame(wifi, snapshot.bound)
  }

  @Test
  fun `a snapshot without a default network or binding has neither`() {
    val snapshot = AndroidNetworkSystem(FakeConnectivity().manager).snapshot()

    assertNull(snapshot.default)
    assertNull(snapshot.bound)
    assertEquals(emptyList<Any>(), snapshot.all)
  }

  @Test
  fun `binding and releasing go to the process and report the answer of the system`() {
    val connectivity = FakeConnectivity()
    val wifi = connectivity.network(wifi = true)
    val system = AndroidNetworkSystem(connectivity.manager)

    assertTrue(system.bind(wifi))
    assertSame(wifi, connectivity.bound)
    assertTrue(system.bind(null))
    assertNull(connectivity.bound)
    assertEquals(listOf(wifi, null), connectivity.bindCalls)
  }
}
