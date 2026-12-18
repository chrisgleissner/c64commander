/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import java.net.Inet6Address
import java.net.InetAddress
import java.net.UnknownHostException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class C64AddressesTest {
  private val warnings = mutableListOf<String>()
  private val warn: (String, Throwable?) -> Unit = { message, _ -> warnings.add(message) }

  private fun resolve(host: String, vararg lookups: (String) -> List<InetAddress>) =
    C64Addresses.resolve(host, lookups.toList(), warn)

  @Test
  fun aDottedAddressIsUsedWithoutAnyLookup() {
    val lookup = { _: String -> error("a literal must not be looked up") as List<InetAddress> }

    assertEquals("192.168.1.146", resolve(" 192.168.1.146 ", lookup)?.hostAddress)
    assertEquals(emptyList<String>(), warnings)
  }

  @Test
  fun textThatLooksLikeAnAddressButIsNotOneIsTreatedAsAName() {
    val calls = mutableListOf<String>()
    val lookup = { name: String -> calls.add(name); emptyList<InetAddress>() }

    for (host in listOf("999.1.1.1", "1.2.3", "1.2.3.4.5", "1..2.3", "1.2.3.-4", "a.b.c.d")) {
      assertNull(host, resolve(host, lookup))
    }

    assertEquals(6, calls.size)
  }

  @Test
  fun aNameIsLookedUpOnEachLocalNetworkUntilOneAnswers() {
    val first = { _: String -> emptyList<InetAddress>() }
    val second = { _: String -> listOf(InetAddress.getByName("192.168.1.146")) }
    val third = { _: String -> error("not reached") as List<InetAddress> }

    assertEquals("192.168.1.146", resolve("c64u", first, second, third)?.hostAddress)
  }

  @Test
  fun anIpv6AnswerIsNotUsedAndTheNextNetworkIsAsked() {
    val ipv6 = { _: String -> listOf(InetAddress.getByName("fe80::1")) }
    val ipv4 = { _: String -> listOf(InetAddress.getByName("10.0.0.7")) }

    assertEquals(true, InetAddress.getByName("fe80::1") is Inet6Address)
    assertEquals("10.0.0.7", resolve("c64u", ipv6, ipv4)?.hostAddress)
  }

  @Test
  fun aFailedLookupIsLoggedAndTheNextNetworkIsAsked() {
    val failing = { name: String -> throw UnknownHostException(name) }
    val answering = { _: String -> listOf(InetAddress.getByName("10.0.0.7")) }

    assertEquals("10.0.0.7", resolve("c64u", failing, answering)?.hostAddress)
    assertEquals(listOf("Looking up c64u on a local network failed"), warnings)
  }

  @Test
  fun aNameNoLocalNetworkKnowsGivesNoAddressAndSaysSo() {
    assertNull(resolve("c64u"))
    assertEquals(1, warnings.size)
  }
}
