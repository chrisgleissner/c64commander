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
import java.net.InetAddress
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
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
  private val resolver = TestExecutor()
  private val lookups = TestExecutor()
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
    plugin.resolver = resolver
    plugin.lookups = lookups
    NetworkBindingEvents.subscribe(bindingListener)
  }

  @After
  fun tearDown() {
    C64Target.address = null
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
    assertTrue(resolver.shutDown)
    assertTrue(lookups.shutDown)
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
  fun aNameIsLookedUpAgainWhenALocalNetworkThatKnowsItAppearsLater() {
    connectivity.default = mobile
    connectivity.networks = listOf(mobile)
    plugin.load()
    wantC64("c64u")
    assertNull(connectivity.bound)

    val named = connectivity.network(wifi = true, validated = false, address = "192.168.1.20", names = mapOf("c64u" to c64))
    connectivity.networks = listOf(mobile, named)
    connectivity.callbacks.first().onAvailable(named)
    idle()

    assertSame(named, connectivity.bound)
  }

  @Test
  fun aNameThatAnswersLateIsBoundOnceTheAnswerArrives() {
    val named = connectivity.network(wifi = true, validated = false, address = "192.168.1.20", names = mapOf("c64u" to c64))
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, named)
    plugin.load()
    resolver.deferred = true
    wantC64("c64u")
    assertNull(connectivity.bound)

    resolver.tasks.single().run()
    idle()

    assertSame(named, connectivity.bound)
  }

  @Test
  fun aLookupThatFinishesAfterTheC64WasNoLongerWantedBindsNothing() {
    val named = connectivity.network(wifi = true, validated = false, address = "192.168.1.20", names = mapOf("c64u" to c64))
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, named)
    plugin.load()
    resolver.deferred = true
    wantC64("c64u")
    wantC64(wanted = false)

    resolver.tasks.forEach { it.run() }
    idle()

    assertNull(connectivity.bound)
  }

  @Test
  fun aLookupThatDoesNotAnswerWithinTheLimitLeavesTheBindingAndIsLoggedOnce() {
    val stuck = CountDownLatch(1)
    val named = connectivity.network(wifi = true, validated = false, address = "192.168.1.20")
    `when`(named.getAllByName("c64u")).thenAnswer {
      stuck.await()
      emptyArray<InetAddress>()
    }
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, named)
    plugin.load()
    val pool = Executors.newFixedThreadPool(1)
    plugin.lookups = pool
    plugin.lookupTimeoutMs = 100

    wantC64("c64u")
    stuck.countDown()
    pool.shutdownNow()

    assertNull(connectivity.bound)
  }

  @Test
  fun everyChangeOfTheAddressOrOfTheBindingTellsTheStatusReader() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()

    wantC64()
    wantC64(wanted = false)

    assertEquals(4, bindingChanges.size)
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

  @Test
  fun cancellingAnInternetRequestEndsItsConnectionAndAnswersTheCall() {
    val connection = mock(java.net.HttpURLConnection::class.java)
    plugin.tracker.queued("r1")
    plugin.tracker.started("r1", connection)
    val call = mock(PluginCall::class.java)
    `when`(call.getString("requestId")).thenReturn("r1")

    plugin.cancelInternetRequest(call)

    verify(connection).disconnect()
    verify(call).resolve()
  }

  @Test
  fun theAddressOfTheC64IsSharedWithTheStatusReaderAndDroppedWhenItIsNoLongerWanted() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()

    wantC64()
    assertEquals(c64, C64Target.address?.hostAddress)

    wantC64(wanted = false)
    assertNull(C64Target.address)

    wantC64()
    lifecycle("handleOnDestroy")
    assertNull(C64Target.address)
  }

  /** Answers every connection with 200 and counts them. */
  private fun countingServer(connections: java.util.concurrent.atomic.AtomicInteger): java.net.ServerSocket {
    val server = java.net.ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
    Thread {
        while (true) {
          val client = try { server.accept() } catch (_: java.io.IOException) { return@Thread }
          connections.incrementAndGet()
          client.use {
            it.getInputStream().bufferedReader().readLine()
            it.getOutputStream().apply {
              write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".toByteArray())
              flush()
            }
          }
        }
      }
      .apply { isDaemon = true }
      .start()
    return server
  }

  private fun requestCall(url: String, id: String?): PluginCall {
    val call = mock(PluginCall::class.java)
    `when`(call.getString("url")).thenReturn(url)
    `when`(call.getString("requestId")).thenReturn(id)
    `when`(call.getInt("connectTimeoutMs")).thenReturn(10_000)
    `when`(call.getInt("readTimeoutMs")).thenReturn(10_000)
    return call
  }

  @Test
  fun anInternetRequestThatIsCancelledWhileItWaitsForAThreadNeverReachesTheServer() {
    val connections = java.util.concurrent.atomic.AtomicInteger()
    val server = countingServer(connections)
    plugin.load()
    executor.deferred = true
    val call = requestCall("http://127.0.0.1:${server.localPort}/", "r1")
    val cancel = mock(PluginCall::class.java)
    `when`(cancel.getString("requestId")).thenReturn("r1")

    plugin.internetRequest(call)
    plugin.cancelInternetRequest(cancel)
    executor.tasks.single().run()
    server.close()

    assertEquals(0, connections.get())
    verify(call).reject(startsWith("Internet request failed: "), any<Exception>())
    verify(call, never()).resolve(any<JSObject>())
  }

  @Test
  fun anInternetRequestWithoutACancelIsAnswered() {
    val connections = java.util.concurrent.atomic.AtomicInteger()
    val server = countingServer(connections)
    plugin.load()
    val call = requestCall("http://127.0.0.1:${server.localPort}/", "r1")

    plugin.internetRequest(call)
    server.close()

    assertEquals(1, connections.get())
    verify(call).resolve(any<JSObject>())
  }

  @Test
  fun destroyingStopsTheRequestsThatWaitAndTheDeadlineScheduler() {
    val connections = java.util.concurrent.atomic.AtomicInteger()
    val server = countingServer(connections)
    plugin.load()
    executor.deferred = true
    val call = requestCall("http://127.0.0.1:${server.localPort}/", "r1")
    plugin.internetRequest(call)

    lifecycle("handleOnDestroy")
    executor.tasks.single().run()
    server.close()

    assertEquals(0, connections.get())
    verify(call).reject(startsWith("Internet request failed: "), any<Exception>())
    assertTrue(plugin.deadlines.isShutdown)
  }

  private fun wifiThatDoesNotKnowTheName(): android.net.Network {
    val named = connectivity.network(wifi = true, validated = false, address = "192.168.1.20")
    `when`(named.getAllByName("c64u")).thenThrow(java.net.UnknownHostException("c64u"))
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, named)
    return named
  }

  @Test
  fun aNameThatTheWifiLearnsLaterIsBoundAfterTheRetryDelay() {
    val named = wifiThatDoesNotKnowTheName()
    plugin.load()
    wantC64("c64u")
    assertNull(connectivity.bound)

    org.mockito.Mockito.doReturn(arrayOf(InetAddress.getByName(c64))).`when`(named).getAllByName("c64u")
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(4))
    assertNull(connectivity.bound)
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(2))

    assertSame(named, connectivity.bound)
  }

  @Test
  fun destroyingLeavesNoRetryOfAFailedLookupOnTheMainThread() {
    wifiThatDoesNotKnowTheName()
    plugin.load()
    wantC64("c64u")
    assertNotEquals(java.time.Duration.ZERO, shadowOf(Looper.getMainLooper()).nextScheduledTaskTime)

    lifecycle("handleOnDestroy")
    idle()

    assertEquals(java.time.Duration.ZERO, shadowOf(Looper.getMainLooper()).nextScheduledTaskTime)
  }

  @Test
  fun aRunningInternetRequestIsRejectedPromptlyWhenThePluginIsDestroyed() = destroyWhileARequestHangs("hanging")

  @Test
  fun aRunningInternetRequestWithoutAnIdIsRejectedPromptlyWhenThePluginIsDestroyed() = destroyWhileARequestHangs(null)

  private fun destroyWhileARequestHangs(requestId: String?) {
    val accepted = CountDownLatch(1)
    val server = java.net.ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
    val held = mutableListOf<java.net.Socket>()
    Thread {
        try {
          val socket = server.accept()
          held.add(socket)
          socket.getInputStream().read()
          accepted.countDown()
        } catch (_: java.io.IOException) {}
      }
      .apply { isDaemon = true }
      .start()
    plugin.load()
    val pool = Executors.newSingleThreadExecutor()
    plugin.requests = pool
    val call = requestCall("http://127.0.0.1:${server.localPort}/", requestId)
    `when`(call.getInt("readTimeoutMs")).thenReturn(60_000)

    plugin.internetRequest(call)
    assertTrue(accepted.await(5, TimeUnit.SECONDS))
    lifecycle("handleOnDestroy")

    verify(call, org.mockito.Mockito.timeout(5_000)).reject(startsWith("Internet request failed: "), any<Exception>())
    verify(call, never()).resolve(any<JSObject>())
    held.forEach { it.close() }
    server.close()
    pool.shutdownNow()
  }
}
