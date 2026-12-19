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
import org.junit.Assert.assertThrows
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
  fun `loopback, private and link-local addresses are local`() {
    listOf("http://127.0.0.1:8080/a", "http://localhost/a", "http://[::1]/a", "http://192.168.1.5/a", "http://10.1.2.3/a",
      "http://172.16.0.9/a", "http://169.254.1.1/a").forEach { assertTrue(it, local(it)) }
  }

  @Test
  fun `names that no public DNS knows are local`() {
    listOf("http://c64u/a", "http://mirror.local/a", "http://nas.lan/a", "http://nas.home.arpa/a", "http://x.internal/a")
      .forEach { assertTrue(it, local(it)) }
  }

  @Test
  fun `home network literals and trailing dot names are local`() {
    listOf("http://[fd00::1]/a", "http://[fe80::1]/a", "http://100.64.0.1/a", "http://localhost./a", "http://c64u./a", "http://100.127.255.254/a")
      .forEach { assertTrue(it, local(it)) }
  }

  @Test
  fun `the addresses around the shared address space are not local`() {
    listOf("http://100.63.255.255/a", "http://100.128.0.1/a").forEach { assertFalse(it, local(it)) }
  }

  @Test
  fun `a name that mobile data does not know is opened on the local network whose DNS resolves it`() {
    val mobile = mobile()
    `when`(mobile.getAllByName("nas.fritz.box")).thenThrow(java.net.UnknownHostException("nas.fritz.box"))
    val wifi = lan("192.168.178.20", names = mapOf("nas.fritz.box" to "192.168.178.5"))
    networks(mobile, mobile, wifi)
    val url = URL("http://nas.fritz.box/hvsc")
    val viaWifi = mock(HttpURLConnection::class.java)
    `when`(wifi.openConnection(url)).thenReturn(viaWifi)

    assertSame(viaWifi, InternetConnections.open(connectivity.manager, url))
  }

  @Test
  fun `the target of a redirect is never looked up on the local networks`() {
    val mobile = mobile()
    `when`(mobile.getAllByName("nas.fritz.box")).thenThrow(java.net.UnknownHostException("nas.fritz.box"))
    val wifi = lan("192.168.178.20", names = mapOf("nas.fritz.box" to "192.168.178.5"))
    networks(mobile, mobile, wifi)
    val url = URL("http://nas.fritz.box/hvsc")
    val viaMobile = mock(HttpURLConnection::class.java)
    `when`(mobile.openConnection(url)).thenReturn(viaMobile)

    assertSame(viaMobile, InternetConnections.open(connectivity.manager, url, askLocalNetworks = false))
    verify(wifi, never()).openConnection(url)
  }

  @Test
  fun `a name that no network knows fails with the lookup errors of the local networks attached`() {
    val mobile = mobile()
    `when`(mobile.getAllByName("nas.fritz.box")).thenThrow(java.net.UnknownHostException("nas.fritz.box"))
    val wifi = lan("192.168.178.20")
    `when`(wifi.getAllByName("nas.fritz.box")).thenThrow(java.net.UnknownHostException("nas.fritz.box on wifi"))
    networks(mobile, mobile, wifi)

    try {
      InternetConnections.open(connectivity.manager, URL("http://nas.fritz.box/hvsc"))
      throw AssertionError("an unknown name must fail")
    } catch (expected: java.net.UnknownHostException) {
      assertEquals("nas.fritz.box", expected.message)
      assertEquals(listOf("nas.fritz.box on wifi"), expected.suppressed.map { it.message })
    }
  }

  @Test
  fun `a local name that no local network resolves carries the lookup errors as suppressed`() {
    val mobile = mobile()
    val wifi = lan("192.168.1.20")
    `when`(wifi.getAllByName("nas.local")).thenThrow(java.net.UnknownHostException("no nas.local"))
    networks(mobile, mobile, wifi)

    try {
      InternetConnections.open(connectivity.manager, URL("http://nas.local/hvsc"))
      throw AssertionError("an unresolved local name must fail")
    } catch (expected: java.io.IOException) {
      assertEquals(listOf("no nas.local"), expected.suppressed.map { it.message })
    }
  }

  @Test
  fun `a request that is canceled while its local name is looked up never connects`() {
    val mobile = mobile()
    val wifi = lan("192.168.1.20")
    networks(mobile, mobile, wifi)
    val deadlines = java.util.concurrent.Executors.newSingleThreadScheduledExecutor()
    val tracker = InternetRequestTracker(deadlines)
    tracker.queued("a")
    val url = URL("http://nas.local/hvsc")
    org.mockito.Mockito.doAnswer {
        tracker.cancel("a")
        arrayOf(java.net.InetAddress.getByName("192.168.1.5"))
      }
      .`when`(wifi)
      .getAllByName("nas.local")
    val connection = mock(HttpURLConnection::class.java)
    `when`(wifi.openConnection(url)).thenReturn(connection)

    try {
      InternetRequests.execute(
        connectivity.manager,
        mock(com.getcapacitor.PluginCall::class.java),
        url,
        onOpened = { tracker.started("a", it) },
        checkNotStopped = { tracker.checkNotStopped("a") },
      )
      throw AssertionError("a cancelled request must not run")
    } catch (expected: RequestCancelledException) {
      verify(connection, never()).connect()
    } finally {
      deadlines.shutdownNow()
    }
  }

  @Test
  fun `public names and addresses are not local`() {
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
  fun `an internet connection is opened on the default network even while the process is not bound`() {
    val default = mock(Network::class.java)
    val url = URL("https://hvsc.example/a")
    val connection = mock(HttpURLConnection::class.java)
    `when`(default.openConnection(url)).thenReturn(connection)

    val opened = InternetConnections.open(managerWithDefault(default, null), url)

    assertEquals(connection, opened)
    verify(default).openConnection(url)
  }

  @Test
  fun `while the app is bound the connection is still opened on the default network`() {
    val bound = mock(Network::class.java)
    val default = mock(Network::class.java)
    val url = URL("http://hvsc.example.invalid/archive")
    val connection = mock(HttpURLConnection::class.java)
    `when`(default.openConnection(url)).thenReturn(connection)

    assertSame(connection, InternetConnections.open(managerWithDefault(default, bound), url))
    verify(bound, never()).openConnection(url)
  }

  @Test
  fun `a local destination never goes through the default network`() {
    val default = mock(Network::class.java)
    val url = URL("http://127.0.0.1:1/a")

    val opened = InternetConnections.open(managerWithDefault(default, mock(Network::class.java)), url)

    assertTrue(opened is HttpURLConnection)
    verify(default, never()).openConnection(url)
  }

  @Test
  fun `without a default network or a manager the connection is the plain one`() {
    val manager = mock(ConnectivityManager::class.java)
    val url = URL("http://127.0.0.1:1/a")

    assertTrue(InternetConnections.open(manager, url) is HttpURLConnection)
    assertTrue(InternetConnections.open(null as ConnectivityManager?, url) is HttpURLConnection)
  }

  private val connectivity = FakeConnectivity()

  private fun mobile() = connectivity.network(cellular = true)

  private fun lan(address: String, prefix: Int = 24, names: Map<String, String> = emptyMap()) =
    connectivity.network(wifi = true, validated = false, address = address, prefixLength = prefix, names = names)

  private fun networks(default: Network, vararg all: Network) {
    connectivity.default = default
    connectivity.networks = all.toList()
  }

  @Test
  fun `a private address is opened on the local network that holds it while mobile data is the default`() {
    val mobile = mobile()
    val other = lan("10.0.0.7", 8)
    val wifi = lan("192.168.1.20")
    networks(mobile, mobile, other, wifi)
    val url = URL("http://192.168.1.50/hvsc")
    val connection = mock(HttpURLConnection::class.java)
    `when`(wifi.openConnection(url)).thenReturn(connection)

    assertSame(connection, InternetConnections.open(connectivity.manager, url))
    verify(mobile, never()).openConnection(url)
  }

  @Test
  fun `a private address that no local network holds fails while mobile data is the default`() {
    val mobile = mobile()
    networks(mobile, mobile, lan("192.168.1.20"))
    val url = URL("http://172.16.4.4/hvsc")

    try {
      InternetConnections.open(connectivity.manager, url)
      throw AssertionError("a connection that could only go over mobile data must not be opened")
    } catch (expected: java.io.IOException) {
      assertTrue(expected.message!!.contains("172.16.4.4"))
    }
    verify(mobile, never()).openConnection(url)
  }

  @Test
  fun `a private address that no local network holds uses the process route when the Wi-Fi is the default`() {
    val wifi = lan("192.168.1.20")
    networks(wifi, wifi)
    val url = URL("http://172.16.4.4:1/hvsc")

    assertTrue(InternetConnections.open(connectivity.manager, url) is HttpURLConnection)
    verify(wifi, never()).openConnection(url)
  }

  @Test
  fun `a name that a local network's DNS resolves to an address on that network is opened there`() {
    val mobile = mobile()
    val wifi = lan("192.168.1.20", names = mapOf("nas.local" to "192.168.1.5"))
    networks(mobile, mobile, wifi)
    val url = URL("http://nas.local/hvsc")
    val connection = mock(HttpURLConnection::class.java)
    `when`(wifi.openConnection(url)).thenReturn(connection)

    assertSame(connection, InternetConnections.open(connectivity.manager, url))
  }

  @Test
  fun `a name that no local network resolves fails while mobile data is the default`() {
    val mobile = mobile()
    val wifi = lan("192.168.1.20")
    `when`(wifi.getAllByName("nas.local")).thenThrow(java.net.UnknownHostException("nas.local"))
    networks(mobile, mobile, wifi)

    try {
      InternetConnections.open(connectivity.manager, URL("http://nas.local/hvsc"))
      throw AssertionError("an unresolved local name must not go over mobile data")
    } catch (expected: java.io.IOException) {
      assertTrue(expected.message!!.contains("nas.local"))
    }
  }

  @Test
  fun `a name with a trailing dot and private IPv6 literals are local destinations`() {
    listOf("http://nas.local./a", "http://c64u./a", "http://[fd12:3456::1]/a", "http://[fe80::1]/a", "http://[::1]/a")
      .forEach { assertTrue(it, local(it)) }
    assertFalse(local("http://[2001:db8::1]/a"))
    assertFalse(local("https://hvsc.example./a"))
  }

  @Test
  fun `an address outside the prefix of the answering network is not opened and the name fails as unknown`() {
    val mobile = mobile()
    val wifi = lan("192.168.1.20", names = mapOf("nas.example.com" to "93.184.216.34"))
    `when`(mobile.getAllByName("nas.example.com")).thenThrow(java.net.UnknownHostException("nas.example.com"))
    networks(mobile, mobile, wifi)

    assertThrows(java.net.UnknownHostException::class.java) {
      InternetConnections.open(connectivity.manager, URL("http://nas.example.com/hvsc"))
    }
    verify(wifi, never()).openConnection(org.mockito.ArgumentMatchers.any(URL::class.java))
  }
}
