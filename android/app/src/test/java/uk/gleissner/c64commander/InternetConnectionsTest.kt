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
import java.net.HttpURLConnection
import java.net.URL
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.Mockito.mock
import org.mockito.Mockito.never
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class InternetConnectionsTest {
  private fun local(url: String) = InternetConnections.isLocalDestination(URL(url))

  @Test
  fun loopbackPrivateAndLinkLocalAddressesAreLocal() {
    listOf("http://127.0.0.1:8080/a", "http://localhost/a", "http://[::1]/a", "http://192.168.1.5/a", "http://10.1.2.3/a",
      "http://172.16.0.9/a", "http://169.254.1.1/a").forEach { assertTrue(it, local(it)) }
  }

  @Test
  fun namesThatNoPublicDnsKnowsAreLocal() {
    listOf("http://c64u/a", "http://mirror.local/a", "http://nas.lan/a", "http://nas.home.arpa/a", "http://x.internal/a")
      .forEach { assertTrue(it, local(it)) }
  }

  @Test
  fun publicNamesAndAddressesAreNotLocal() {
    listOf("https://hvsc.example/a", "https://8.8.8.8/a", "http://172.32.0.1/a", "https://commoserve.files.commodore.net/a")
      .forEach { assertFalse(it, local(it)) }
  }

  private fun managerWithDefault(default: Network, bound: Network?): ConnectivityManager {
    val manager = mock(ConnectivityManager::class.java)
    `when`(manager.activeNetwork).thenReturn(default)
    `when`(manager.boundNetworkForProcess).thenReturn(bound)
    return manager
  }

  @Test
  fun anInternetConnectionIsOpenedOnTheDefaultNetworkEvenWhileTheProcessIsNotBound() {
    val default = mock(Network::class.java)
    val url = URL("https://hvsc.example/a")
    val connection = mock(HttpURLConnection::class.java)
    `when`(default.openConnection(url)).thenReturn(connection)

    val opened = InternetConnections.open(managerWithDefault(default, null), url)

    assertEquals(connection, opened)
    verify(default).openConnection(url)
  }

  @Test
  fun whileTheAppIsBoundTheConnectionIsStillOpenedOnTheDefaultNetwork() {
    val bound = mock(Network::class.java)
    val default = mock(Network::class.java)
    val url = URL("http://hvsc.example.invalid/archive")
    val connection = mock(HttpURLConnection::class.java)
    `when`(default.openConnection(url)).thenReturn(connection)

    assertSame(connection, InternetConnections.open(managerWithDefault(default, bound), url))
    verify(bound, never()).openConnection(url)
  }

  @Test
  fun aLocalDestinationNeverGoesThroughTheDefaultNetwork() {
    val default = mock(Network::class.java)
    val url = URL("http://127.0.0.1:1/a")

    val opened = InternetConnections.open(managerWithDefault(default, mock(Network::class.java)), url)

    assertTrue(opened is HttpURLConnection)
    verify(default, never()).openConnection(url)
  }

  @Test
  fun withoutADefaultNetworkOrAManagerTheConnectionIsThePlainOne() {
    val manager = mock(ConnectivityManager::class.java)
    val url = URL("http://127.0.0.1:1/a")

    assertTrue(InternetConnections.open(manager, url) is HttpURLConnection)
    assertTrue(InternetConnections.open(null as ConnectivityManager?, url) is HttpURLConnection)
  }
}
