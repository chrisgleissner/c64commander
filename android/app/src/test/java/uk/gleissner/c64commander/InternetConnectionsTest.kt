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
import org.junit.Assert.assertSame
import org.junit.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.never
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`

class InternetConnectionsTest {
  private val url = URL("http://hvsc.example.invalid/archive")

  @Test
  fun whileTheAppIsBoundTheConnectionIsOpenedOnTheDefaultNetwork() {
    val bound = mock(Network::class.java)
    val default = mock(Network::class.java)
    val connection = mock(HttpURLConnection::class.java)
    val manager = mock(ConnectivityManager::class.java)
    `when`(manager.boundNetworkForProcess).thenReturn(bound)
    `when`(manager.activeNetwork).thenReturn(default)
    `when`(default.openConnection(url)).thenReturn(connection)

    assertSame(connection, InternetConnections.open(manager, url))
    verify(bound, never()).openConnection(url)
  }

  @Test
  fun withoutABindingTheDefaultNetworkIsNotAskedAnything() {
    val manager = mock(ConnectivityManager::class.java)
    `when`(manager.boundNetworkForProcess).thenReturn(null)

    InternetConnections.open(manager, URL("http://127.0.0.1:9/"))

    verify(manager, never()).activeNetwork
  }
}
