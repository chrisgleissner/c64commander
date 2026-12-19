/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.getcapacitor.Bridge
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import java.net.Inet4Address
import java.net.InetAddress
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentCaptor
import org.mockito.Mockito.mock
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class DeviceDiscoveryNetworkStatusTest {
  private val connectivity = FakeConnectivity()
  private lateinit var plugin: DeviceDiscoveryPlugin

  @Before
  fun setUp() {
    val mobile = connectivity.network(cellular = true)
    val wired = connectivity.network(ethernet = true, validated = false, address = "172.16.0.2", prefixLength = 16)
    val wifi = connectivity.network(wifi = true, validated = false, address = "192.168.1.20")
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, wired, wifi)
    val bridge = mock(Bridge::class.java)
    `when`(bridge.context).thenReturn(connectivity.contextOver(ApplicationProvider.getApplicationContext<Context>()))
    plugin = DeviceDiscoveryPlugin()
    Plugin::class.java.getDeclaredField("bridge").apply { isAccessible = true }.set(plugin, bridge)
  }

  @After
  fun tearDown() {
    C64Target.address = null
  }

  private fun status(c64: String?): JSObject {
    C64Target.address = c64?.let { InetAddress.getByName(it) as Inet4Address }
    val call = mock(PluginCall::class.java)
    plugin.getNetworkStatus(call)
    val payload = ArgumentCaptor.forClass(JSObject::class.java)
    verify(call).resolve(payload.capture())
    return payload.value
  }

  @Test
  fun `the status names the Wi-Fi that holds the C64 when a wired network without internet is listed first`() {
    val answer = status("192.168.1.146")

    assertEquals(true, answer.getBoolean("wifiWithoutInternet"))
    assertEquals("wifi", answer.getString("linkWithoutInternet"))
  }

  @Test
  fun `the status names the wired network that holds the C64`() {
    assertEquals("ethernet", status("172.16.9.9").getString("linkWithoutInternet"))
  }

  @Test
  fun `the status reports no network without internet when none holds the C64`() {
    val answer = status("10.9.8.7")

    assertEquals(false, answer.getBoolean("wifiWithoutInternet"))
    assertEquals(false, answer.has("linkWithoutInternet"))
  }

  @Test
  fun `the status names the first network without internet while the address of the C64 is not known`() {
    val answer = status(null)

    assertEquals(true, answer.getBoolean("wifiWithoutInternet"))
    assertEquals("ethernet", answer.getString("linkWithoutInternet"))
  }
}
