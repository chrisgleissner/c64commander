/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.NetworkCapabilities
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import com.getcapacitor.Bridge
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import java.time.Duration
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
class DeviceDiscoveryStatusCallbacksTest {
  private val connectivity = FakeConnectivity()
  private lateinit var plugin: DeviceDiscoveryPlugin
  private val published = mutableListOf<Boolean>()
  private var wifiWithoutInternet = false

  @Before
  fun setUp() {
    val bridge = mock(Bridge::class.java)
    `when`(bridge.context).thenReturn(connectivity.contextOver(ApplicationProvider.getApplicationContext<Context>()))
    plugin = DeviceDiscoveryPlugin()
    Plugin::class.java.getDeclaredField("bridge").apply { isAccessible = true }.set(plugin, bridge)
    plugin.onlineReader = { true }
    plugin.transportReader = { "cellular" }
    plugin.wifiWithoutInternetReader = { wifiWithoutInternet }
    plugin.wifiSettingsAllowedReader = { true }
    plugin.networkStatusPublisher = { status -> published.add(status.wifiWithoutInternet) }
    plugin.load()
    plugin.publishNetworkStatusIfChanged()
    published.clear()
  }

  private fun settle() = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(10))

  private fun lifecycle(name: String) =
    Plugin::class.java.getDeclaredMethod(name).apply { isAccessible = true }.invoke(plugin)

  private fun callbackActions(): List<Pair<String, (ConnectivityManager.NetworkCallback) -> Unit>> {
    val network = FakeConnectivity().network(wifi = true)
    return listOf(
      "onAvailable" to { callback -> callback.onAvailable(network) },
      "onLost" to { callback -> callback.onLost(network) },
      "onCapabilitiesChanged" to
        { callback -> callback.onCapabilitiesChanged(network, mock(NetworkCapabilities::class.java)) },
      "onLinkPropertiesChanged" to
        { callback -> callback.onLinkPropertiesChanged(network, mock(LinkProperties::class.java)) },
    )
  }

  @Test
  fun `the status is read again after every kind of network callback`() {
    assertEquals(1, connectivity.callbacks.size)

    for ((name, action) in callbackActions()) {
      wifiWithoutInternet = !wifiWithoutInternet
      published.clear()

      action(connectivity.callbacks.single())
      settle()

      assertEquals(name, listOf(wifiWithoutInternet), published)
    }
  }

  @Test
  fun `the status names the link without internet only while there is one`() {
    val payloads = mutableListOf<JSObject>()
    plugin.networkStatusPublisher = { status -> payloads.add(JSObject().also { status.writeTo(it) }) }
    plugin.linkWithoutInternetReader = { "ethernet" }

    wifiWithoutInternet = true
    plugin.scheduleNetworkStatusCheck()
    settle()
    wifiWithoutInternet = false
    plugin.scheduleNetworkStatusCheck()
    settle()

    assertEquals("ethernet", payloads[0].getString("linkWithoutInternet"))
    assertEquals(false, payloads[1].has("linkWithoutInternet"))
  }

  @Test
  fun `a change of the link without internet publishes the status again`() {
    val links = mutableListOf<String?>()
    plugin.networkStatusPublisher = { status -> links.add(status.linkWithoutInternet) }
    wifiWithoutInternet = true
    plugin.linkWithoutInternetReader = { "wifi" }
    plugin.publishNetworkStatusIfChanged()

    plugin.linkWithoutInternetReader = { "ethernet" }
    plugin.publishNetworkStatusIfChanged()
    plugin.publishNetworkStatusIfChanged()

    assertEquals(listOf("wifi", "ethernet"), links)
  }

  @Test
  fun `a change of the binding reads the status again because it raises no network callback`() {
    wifiWithoutInternet = true

    NetworkBindingEvents.fire()
    settle()

    assertEquals(listOf(true), published)
  }

  @Test
  fun `several callbacks of one change publish the status once`() {
    wifiWithoutInternet = true
    val callback = connectivity.callbacks.single()
    callbackActions().forEach { (_, action) -> action(callback) }

    settle()

    assertEquals(listOf(true), published)
  }

  @Test
  fun `destroying unregisters the callback and stops listening for binding changes`() {
    lifecycle("handleOnDestroy")
    wifiWithoutInternet = true

    NetworkBindingEvents.fire()
    settle()

    assertEquals(connectivity.callbacks, connectivity.unregistered)
    assertTrue(published.isEmpty())
  }
}
