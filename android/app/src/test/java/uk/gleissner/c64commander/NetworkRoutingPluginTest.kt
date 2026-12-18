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
import com.getcapacitor.PluginCall
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentCaptor
import org.mockito.ArgumentMatchers.any
import org.mockito.ArgumentMatchers.startsWith
import org.mockito.Mockito.mock
import org.mockito.Mockito.never
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
class NetworkRoutingPluginTest {
  /** Runs a task at once, or keeps it until [runAll] so that a test can finish tasks in any order. */
  private class TestExecutor : AbstractExecutorService() {
    var deferred = false
    val tasks = mutableListOf<Runnable>()
    var shutDown = false

    override fun execute(command: Runnable) {
      if (deferred) tasks.add(command) else command.run()
    }

    override fun shutdown() {
      shutDown = true
    }

    override fun shutdownNow(): MutableList<Runnable> = mutableListOf()

    override fun isShutdown() = shutDown

    override fun isTerminated() = shutDown

    override fun awaitTermination(timeout: Long, unit: TimeUnit) = true
  }

  private val connectivity = FakeConnectivity()
  private val executor = TestExecutor()
  private lateinit var plugin: NetworkRoutingPlugin
  private val bindingChanges = mutableListOf<String>()
  private val bindingListener: () -> Unit = { bindingChanges.add("changed") }

  private val mobile = connectivity.network(cellular = true)
  private val wifi = connectivity.network(wifi = true, validated = false, address = "192.168.1.20")
  private val c64 = "192.168.1.146"

  @Before
  fun setUp() {
    val bridge = mock(Bridge::class.java)
    `when`(bridge.context).thenReturn(connectivity.contextOver(ApplicationProvider.getApplicationContext<Context>()))
    plugin = NetworkRoutingPlugin()
    Plugin::class.java.getDeclaredField("bridge").apply { isAccessible = true }.set(plugin, bridge)
    plugin.requests = executor
    NetworkBindingEvents.subscribe(bindingListener)
  }

  @After
  fun tearDown() {
    NetworkBindingEvents.unsubscribe(bindingListener)
  }

  private fun lifecycle(name: String) =
    Plugin::class.java.getDeclaredMethod(name).apply { isAccessible = true }.invoke(plugin)

  private fun idle() = shadowOf(Looper.getMainLooper()).idle()

  private fun wantC64(host: String? = c64, wanted: Boolean = true): PluginCall {
    val call = mock(PluginCall::class.java)
    `when`(call.getBoolean("wanted")).thenReturn(wanted)
    `when`(call.getString("host")).thenReturn(host)
    plugin.setC64Wanted(call)
    idle()
    return call
  }

  private fun mobileDefaultWithCaptiveWifi() {
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, wifi)
  }

  @Test
  fun loadingRegistersACallbackForAllNetworksAndOneForTheDefaultNetwork() {
    plugin.load()

    assertEquals(2, connectivity.callbacks.size)
  }

  @Test
  fun destroyingUnregistersBothCallbacksReleasesTheBindingAndStopsTheRequestPool() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()
    wantC64()
    assertSame(wifi, connectivity.bound)

    lifecycle("handleOnDestroy")
    idle()

    assertEquals(connectivity.callbacks, connectivity.unregistered)
    assertNull(connectivity.bound)
    assertTrue(executor.shutDown)
  }

  @Test
  fun aCallbackThatCannotBeUnregisteredDoesNotKeepTheOtherOneRegistered() {
    plugin.load()
    connectivity.unregistrationError = IllegalArgumentException("NetworkCallback was not registered")

    lifecycle("handleOnDestroy")

    assertEquals(2, connectivity.unregistered.size)
  }

  @Test
  fun aRefusedRegistrationLeavesNothingToUnregisterAndTheBindingStillWorksOnResume() {
    connectivity.registrationError = SecurityException("no permission")
    plugin.load()
    mobileDefaultWithCaptiveWifi()
    wantC64()
    connectivity.bound = null
    connectivity.bindCalls.clear()

    lifecycle("handleOnResume")
    idle()
    lifecycle("handleOnDestroy")

    assertSame(null, connectivity.bound)
    assertEquals(listOf(wifi, null), connectivity.bindCalls)
    assertTrue(connectivity.unregistered.isEmpty())
  }

  @Test
  fun everyKindOfNetworkCallbackMakesTheBinderReadTheNetworksAgain() {
    plugin.load()
    wantC64()
    val actions =
      listOf<(ConnectivityManager.NetworkCallback) -> Unit>(
        { it.onAvailable(wifi) },
        { it.onLost(mobile) },
        { it.onCapabilitiesChanged(wifi, mock(NetworkCapabilities::class.java)) },
        { it.onLinkPropertiesChanged(wifi, mock(LinkProperties::class.java)) },
      )
    for (callback in connectivity.callbacks) {
      for ((index, action) in actions.withIndex()) {
        connectivity.bound = null
        connectivity.default = wifi
        connectivity.networks = listOf(wifi)
        idle()
        connectivity.default = mobile
        connectivity.networks = listOf(mobile, wifi)

        action(callback)
        idle()

        assertSame("action $index of callback ${connectivity.callbacks.indexOf(callback)}", wifi, connectivity.bound)
      }
    }
  }

  @Test
  fun aC64InsideTheWifiPrefixBindsTheWifiAndOneElsewhereReleasesIt() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()

    val inside = wantC64("192.168.1.146")
    assertSame(wifi, connectivity.bound)
    verify(inside).resolve()

    wantC64("10.9.8.7")
    assertNull(connectivity.bound)
  }

  @Test
  fun noHostOrAC64NoLongerWantedReleasesTheBinding() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()
    wantC64()

    wantC64(host = "")
    assertNull(connectivity.bound)

    wantC64()
    assertSame(wifi, connectivity.bound)
    wantC64(wanted = false)
    assertNull(connectivity.bound)
  }

  @Test
  fun aNameIsLookedUpOnTheLocalNetworkAndAnUnknownNameBindsNothing() {
    val named = connectivity.network(wifi = true, validated = false, address = "192.168.1.20", names = mapOf("c64u" to c64))
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, named)
    plugin.load()

    wantC64("c64u")
    assertSame(named, connectivity.bound)

    wantC64("other")
    assertNull(connectivity.bound)
  }

  @Test
  fun aNewerRequestWinsEvenWhenAnOlderLookupFinishesLater() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()
    executor.deferred = true
    val older = wantC64("192.168.1.146")
    val newer = wantC64(wanted = false)
    assertEquals(2, executor.tasks.size)

    executor.tasks.reversed().forEach { it.run() }
    idle()

    assertNull(connectivity.bound)
    verify(older).resolve()
    verify(newer).resolve()
  }

  @Test
  fun everyChangeOfTheBindingTellsTheStatusReader() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()

    wantC64()
    wantC64(wanted = false)

    assertEquals(listOf("changed", "changed"), bindingChanges)
  }

  @Test
  fun resumingRepairsABindingThatIsNotTheRightOne() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()
    wantC64()
    connectivity.bound = mobile

    lifecycle("handleOnResume")
    idle()

    assertSame(wifi, connectivity.bound)
  }

  @Test
  fun getRoutingAnswersWhetherTheAppHasBeenToldItIsBound() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()
    val before = mock(PluginCall::class.java)
    plugin.getRouting(before)
    idle()
    wantC64()
    val after = mock(PluginCall::class.java)
    plugin.getRouting(after)
    idle()

    val answers = ArgumentCaptor.forClass(JSObject::class.java)
    verify(before).resolve(answers.capture())
    verify(after).resolve(answers.capture())
    assertEquals(listOf(false, true), answers.allValues.map { it.getBool("bound") })
  }

  @Test
  fun anInternetRequestWithoutAUrlIsRejected() {
    val call = mock(PluginCall::class.java)

    plugin.internetRequest(call)

    verify(call).reject("An internet request needs a url")
    verify(call, never()).resolve(any<JSObject>())
  }

  @Test
  fun anInternetRequestThatCannotConnectIsRejectedWithTheReason() {
    plugin.load()
    val call = mock(PluginCall::class.java)
    `when`(call.getString("url")).thenReturn("http://127.0.0.1:1/")
    `when`(call.getInt("connectTimeoutMs")).thenReturn(2000)

    plugin.internetRequest(call)

    verify(call).reject(startsWith("Internet request failed: "), any<Exception>())
    verify(call, never()).resolve(any<JSObject>())
  }
}
