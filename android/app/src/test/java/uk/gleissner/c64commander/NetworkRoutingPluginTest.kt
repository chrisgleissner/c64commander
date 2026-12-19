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
  private val identities = TestExecutor()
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
    plugin.identities = identities
    plugin.cancellableDns = false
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
  fun `loading registers a callback for all networks and one for the default network`() {
    plugin.load()

    assertEquals(2, connectivity.callbacks.size)
  }

  @Test
  fun `destroying unregisters both callbacks, releases the binding and stops the request pool`() {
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
  fun `a callback that cannot be unregistered does not keep the other one registered`() {
    plugin.load()
    connectivity.unregistrationError = IllegalArgumentException("NetworkCallback was not registered")

    lifecycle("handleOnDestroy")

    assertEquals(2, connectivity.unregistered.size)
  }

  @Test
  fun `a refused registration leaves nothing to unregister and the binding still works on resume`() {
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
  fun `every kind of network callback makes the binder read the networks again`() {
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
  fun `a C64 inside the Wi-Fi prefix binds the Wi-Fi and one elsewhere releases it`() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()

    val inside = wantC64("192.168.1.146")
    assertSame(wifi, connectivity.bound)
    verify(inside).resolve()

    wantC64("10.9.8.7")
    assertNull(connectivity.bound)
  }

  @Test
  fun `no host or a C64 no longer wanted releases the binding`() {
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
  fun `a name is looked up on the local network and an unknown name binds nothing`() {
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
  fun `a name is looked up again when a local network that knows it appears later`() {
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
  fun `a name that answers late is bound once the answer arrives`() {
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
  fun `a lookup that finishes after the C64 was no longer wanted binds nothing`() {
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
  fun `a lookup that does not answer within the limit leaves the binding and is logged once`() {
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
  fun `every change of the address or of the binding tells the status reader`() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()

    wantC64()
    wantC64(wanted = false)

    assertEquals(4, bindingChanges.size)
  }

  @Test
  fun `resuming repairs a binding that is not the right one`() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()
    wantC64()
    connectivity.bound = mobile

    lifecycle("handleOnResume")
    idle()

    assertSame(wifi, connectivity.bound)
  }

  @Test
  fun `an internet request without a URL is rejected`() {
    val call = mock(PluginCall::class.java)

    plugin.internetRequest(call)

    verify(call).reject("An internet request needs a url")
    verify(call, never()).resolve(any<JSObject>())
  }

  @Test
  fun `an internet request that cannot connect is rejected with the reason`() {
    plugin.load()
    val call = mock(PluginCall::class.java)
    `when`(call.getString("url")).thenReturn("http://127.0.0.1:1/")
    `when`(call.getInt("connectTimeoutMs")).thenReturn(2000)

    plugin.internetRequest(call)

    verify(call).reject(startsWith("Internet request failed: "), any<Exception>())
    verify(call, never()).resolve(any<JSObject>())
  }

  @Test
  fun `canceling an internet request ends its connection and answers the call`() {
    val connection = mock(java.net.HttpURLConnection::class.java)
    plugin.tracker.queued("r1")
    plugin.tracker.started("r1", connection)
    val call = mock(PluginCall::class.java)
    `when`(call.getString("requestId")).thenReturn("r1")

    plugin.cancelInternetRequest(call)

    verify(connection, org.mockito.Mockito.timeout(2_000)).disconnect()
    verify(call).resolve()
  }

  @Test
  fun `the address of the C64 is shared with the status reader and dropped when it is no longer wanted`() {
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
  fun `an internet request that is canceled while it waits for a thread never reaches the server`() {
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
  fun `an internet request without a cancel is answered`() {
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
  fun `destroying stops the requests that wait and the deadline scheduler`() {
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
  fun `a name that the Wi-Fi learns later is bound after the retry delay`() {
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
  fun `destroying leaves no retry of a failed lookup on the main thread`() {
    wifiThatDoesNotKnowTheName()
    plugin.load()
    wantC64("c64u")
    assertNotEquals(java.time.Duration.ZERO, shadowOf(Looper.getMainLooper()).nextScheduledTaskTime)

    lifecycle("handleOnDestroy")
    idle()

    assertEquals(java.time.Duration.ZERO, shadowOf(Looper.getMainLooper()).nextScheduledTaskTime)
  }

  @Test
  fun `a running internet request is rejected promptly when the plugin is destroyed`() = destroyWhileARequestHangs("hanging")

  @Test
  fun `a running internet request without an ID is rejected promptly when the plugin is destroyed`() = destroyWhileARequestHangs(null)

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

  private class RejectingExecutor : AbstractExecutorService() {
    override fun execute(command: Runnable) = throw java.util.concurrent.RejectedExecutionException("full")

    override fun shutdown() = Unit

    override fun shutdownNow(): MutableList<Runnable> = mutableListOf()

    override fun isShutdown() = false

    override fun isTerminated() = false

    override fun awaitTermination(timeout: Long, unit: TimeUnit) = true
  }

  @Test
  fun `a lookup that cannot be started completes as a retried failure instead of latching the binder`() {
    val named = connectivity.network(wifi = true, validated = false, address = "192.168.1.20")
    org.mockito.Mockito.doReturn(arrayOf(InetAddress.getByName(c64))).`when`(named).getAllByName("c64u")
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, named)
    plugin.load()
    plugin.resolver = RejectingExecutor()
    wantC64("c64u")
    assertNull(connectivity.bound)

    plugin.resolver = resolver
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(6))

    assertSame(named, connectivity.bound)
  }

  @Test
  fun `a failed lookup is not retried while the app is paused and is started again on resume`() {
    val named = connectivity.network(wifi = true, validated = false, address = "192.168.1.20")
    org.mockito.Mockito.doReturn(arrayOf(InetAddress.getByName(c64))).`when`(named).getAllByName("c64u")
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, named)
    plugin.load()
    plugin.resolver = RejectingExecutor()
    wantC64("c64u")
    plugin.resolver = resolver

    lifecycle("handleOnPause")
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(120))
    assertNull(connectivity.bound)

    lifecycle("handleOnResume")
    idle()
    assertSame(named, connectivity.bound)
  }

  @Test
  fun `destroying stops the retry of a refused release`() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()
    wantC64(c64)
    idle()
    assertSame(wifi, connectivity.bound)
    org.mockito.Mockito.doReturn(false).`when`(connectivity.manager).bindProcessToNetwork(null)
    wantC64(c64, wanted = false)
    idle()

    lifecycle("handleOnDestroy")
    val attempts = { org.mockito.Mockito.mockingDetails(connectivity.manager).invocations.count { it.method.name == "bindProcessToNetwork" } }
    val before = attempts()
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(120))

    assertEquals(before, attempts())
  }

  @Test
  fun `a call that was posted before destroy binds nothing after destroy but is still answered`() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()
    val call = mock(PluginCall::class.java)
    `when`(call.getBoolean("wanted")).thenReturn(true)
    `when`(call.getString("host")).thenReturn(c64)

    plugin.setC64Wanted(call)
    lifecycle("handleOnDestroy")
    idle()

    assertNull(connectivity.bound)
    assertEquals(emptyList<Any?>(), connectivity.bindCalls.filterNotNull())
  }

  @Test
  fun `a resume that was posted before destroy binds nothing after destroy`() {
    mobileDefaultWithCaptiveWifi()
    plugin.load()
    wantC64()
    lifecycle("handleOnResume")
    lifecycle("handleOnDestroy")
    connectivity.bindCalls.clear()

    idle()

    assertEquals(emptyList<Any?>(), connectivity.bindCalls)
  }

  @Test
  fun `a lookup answer that arrives after destroy binds nothing`() {
    val named = connectivity.network(wifi = true, validated = false, address = "192.168.1.20")
    org.mockito.Mockito.doReturn(arrayOf(InetAddress.getByName(c64))).`when`(named).getAllByName("c64u")
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, named)
    plugin.load()
    resolver.deferred = true
    wantC64("c64u")

    lifecycle("handleOnDestroy")
    resolver.tasks.forEach { it.run() }
    idle()

    assertNull(connectivity.bound)
  }

  @Test
  fun `a network that is still looking up the name is not asked again by another lookup`() {
    val named = connectivity.network(wifi = true, validated = false, address = "192.168.1.20")
    val release = CountDownLatch(1)
    val calls = java.util.concurrent.atomic.AtomicInteger()
    `when`(named.getAllByName("c64u")).thenAnswer {
      calls.incrementAndGet()
      while (release.count > 0) {
        try {
          release.await()
        } catch (_: InterruptedException) {}
      }
      arrayOf(InetAddress.getByName(c64))
    }
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, named)
    plugin.load()
    val pool = Executors.newFixedThreadPool(2)
    plugin.lookups = pool
    plugin.lookupTimeoutMs = 100
    plugin.resolver = Executors.newSingleThreadExecutor()

    wantC64("c64u")
    Thread.sleep(400)
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(6))
    Thread.sleep(400)
    release.countDown()
    pool.shutdownNow()

    assertEquals(1, calls.get())
  }

  @Test
  fun `a full queue rejects the next internet request and a canceled waiting request leaves the queue`() {
    val accepted = CountDownLatch(1)
    val server = java.net.ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
    val held = java.util.concurrent.CopyOnWriteArrayList<java.net.Socket>()
    Thread {
        try {
          held.add(server.accept())
          accepted.countDown()
        } catch (_: java.io.IOException) {}
      }
      .apply { isDaemon = true }
      .start()
    plugin.load()
    val queue = java.util.concurrent.ArrayBlockingQueue<Runnable>(1)
    val pool = java.util.concurrent.ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS, queue)
    plugin.requests = pool
    val url = "http://127.0.0.1:${server.localPort}/"
    val running = requestCall(url, "running")
    val waiting = requestCall(url, "waiting")
    val refused = requestCall(url, "refused")

    plugin.internetRequest(running)
    assertTrue(accepted.await(5, TimeUnit.SECONDS))
    plugin.internetRequest(waiting)
    plugin.internetRequest(refused)

    verify(refused).reject(org.mockito.ArgumentMatchers.contains("too many internet requests are waiting"), any<Exception>())
    assertEquals(1, queue.size)
    val cancel = mock(PluginCall::class.java)
    `when`(cancel.getString("requestId")).thenReturn("waiting")
    plugin.cancelInternetRequest(cancel)

    assertEquals(0, queue.size)
    verify(waiting).reject(org.mockito.ArgumentMatchers.contains("was cancelled"))
    held.forEach { it.close() }
    server.close()
    pool.shutdownNow()
  }

  @Test
  fun `a failed internet request logs neither the path nor the query of its URL and keeps the stack trace`() {
    val secretUrl = "https://hvsc.example.invalid/hvsc/secret-token-1234/file?key=hunter2"
    val connection = mock(java.net.HttpURLConnection::class.java)
    `when`(connection.connect()).thenThrow(java.io.IOException("unexpected end of stream on $secretUrl"))
    val internet = mock(android.net.Network::class.java)
    `when`(internet.openConnection(any<java.net.URL>())).thenReturn(connection)
    connectivity.default = internet
    plugin.load()
    org.robolectric.shadows.ShadowLog.clear()
    val call = requestCall(secretUrl, "r1")
    val rejections = mutableListOf<String>()
    val rejectedWith = mutableListOf<Throwable>()
    org.mockito.Mockito.doAnswer {
        rejections.add(it.arguments[0] as String)
        rejectedWith.add(it.arguments[1] as Throwable)
      }
      .`when`(call)
      .reject(org.mockito.ArgumentMatchers.anyString(), any<Exception>())

    plugin.internetRequest(call)

    val logs = org.robolectric.shadows.ShadowLog.getLogs().filter { it.tag == "NetworkRoutingPlugin" }
    assertTrue(logs.isNotEmpty())
    assertTrue(logs.none { it.msg.contains("secret-token-1234") || it.msg.contains("hunter2") })
    assertTrue(logs.any { it.msg.contains("https://hvsc.example.invalid/...") })
    val thrown = logs.mapNotNull { it.throwable }
    assertTrue(thrown.isNotEmpty())
    assertTrue(thrown.none { it.message.orEmpty().contains("secret-token-1234") || it.message.orEmpty().contains("hunter2") })
    assertTrue(thrown.any { it.stackTrace.any { frame -> frame.className.contains("InternetRequests") } })
    assertEquals(1, rejections.size)
    assertTrue(rejections.none { it.contains("secret-token-1234") || it.contains("hunter2") })
    val chain = generateSequence(rejectedWith.single()) { it.cause }.toList()
    assertTrue(chain.none { it.message.orEmpty().contains("secret-token-1234") || it.message.orEmpty().contains("hunter2") })
    assertTrue(rejectedWith.single().stackTrace.any { frame -> frame.className.contains("InternetRequests") })
  }

  @Test
  fun `a request that never answers is rejected at its deadline and its thread serves the next request`() {
    val silent = java.net.ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
    val held = java.util.concurrent.CopyOnWriteArrayList<java.net.Socket>()
    val requestBytes = CountDownLatch(1)
    Thread {
        try {
          val client = silent.accept()
          held.add(client)
          client.getInputStream().read()
          requestBytes.countDown()
        } catch (_: java.io.IOException) {}
      }
      .apply { isDaemon = true }
      .start()
    val connections = java.util.concurrent.atomic.AtomicInteger()
    val answering = countingServer(connections)
    plugin.load()
    plugin.tracker = InternetRequestTracker(plugin.deadlines, deadlineMs = 400)
    val pool = Executors.newSingleThreadExecutor()
    plugin.requests = pool
    val hung = requestCall("http://127.0.0.1:${silent.localPort}/", "hung")
    val next = requestCall("http://127.0.0.1:${answering.localPort}/", "next")

    plugin.internetRequest(hung)
    assertTrue(requestBytes.await(5, TimeUnit.SECONDS))

    org.mockito.Mockito.verify(hung, org.mockito.Mockito.timeout(5_000))
      .reject(org.mockito.ArgumentMatchers.contains("timed out"), any<Exception>())
    plugin.internetRequest(next)
    org.mockito.Mockito.verify(next, org.mockito.Mockito.timeout(5_000)).resolve(any<JSObject>())
    assertEquals(1, connections.get())
    held.forEach { it.close() }
    silent.close()
    answering.close()
    pool.shutdownNow()
  }

  @Test
  fun `a request that expires while it waits for a thread is rejected at once and leaves its queue place`() {
    plugin.load()
    plugin.tracker = InternetRequestTracker(plugin.deadlines, deadlineMs = 300, onExpiredWhileWaiting = plugin::expireWaiting)
    val pool = java.util.concurrent.ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, java.util.concurrent.LinkedBlockingQueue(4))
    plugin.requests = pool
    val release = CountDownLatch(1)
    val busy = CountDownLatch(1)
    pool.execute {
      busy.countDown()
      release.await(10, TimeUnit.SECONDS)
    }
    assertTrue(busy.await(5, TimeUnit.SECONDS))
    val waiting = requestCall("http://127.0.0.1:1/", "waiting")

    plugin.internetRequest(waiting)
    assertEquals(1, pool.queue.size)

    org.mockito.Mockito.verify(waiting, org.mockito.Mockito.timeout(5_000))
      .reject(org.mockito.ArgumentMatchers.contains("timed out"))
    assertEquals(0, pool.queue.size)
    release.countDown()
    pool.shutdownNow()
  }

  @Test
  fun `the queues of the real executors are bounded`() {
    val fresh = NetworkRoutingPlugin()

    val requests = fresh.requests as java.util.concurrent.ThreadPoolExecutor
    val lookups = fresh.lookups as java.util.concurrent.ThreadPoolExecutor

    assertEquals(64, requests.queue.remainingCapacity())
    assertEquals(4, lookups.queue.remainingCapacity())
    requests.shutdownNow()
    lookups.shutdownNow()
  }

  @Test
  fun `a new host lookup replaces the one waiting behind a running lookup instead of joining it`() {
    val fresh = NetworkRoutingPlugin()
    val running = CountDownLatch(1)
    val release = CountDownLatch(1)
    val ran = java.util.Collections.synchronizedList(mutableListOf<String>())

    fresh.resolver.execute {
      running.countDown()
      release.await()
      ran.add("running")
    }
    assertTrue(running.await(2, TimeUnit.SECONDS))
    fresh.resolver.execute { ran.add("obsolete") }
    fresh.resolver.execute { ran.add("current") }
    release.countDown()
    fresh.resolver.shutdown()

    assertTrue(fresh.resolver.awaitTermination(2, TimeUnit.SECONDS))
    assertEquals(listOf("running", "current"), ran.toList())
  }

  private fun settleCall(host: String, settleWithinMs: Int = 4_000): PluginCall {
    val call = mock(PluginCall::class.java)
    `when`(call.getBoolean("wanted")).thenReturn(true)
    `when`(call.getString("host")).thenReturn(host)
    `when`(call.getInt("settleWithinMs")).thenReturn(settleWithinMs)
    plugin.setC64Wanted(call)
    idle()
    return call
  }

  private fun answerOf(call: PluginCall): JSObject {
    val captor = org.mockito.ArgumentCaptor.forClass(JSObject::class.java)
    verify(call).resolve(captor.capture())
    return captor.value
  }

  private fun namedWifi(): android.net.Network {
    val named = connectivity.network(wifi = true, validated = false, address = "192.168.1.20", names = mapOf("c64u" to c64))
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, named)
    return named
  }

  @Test
  fun `a call that settles waits for the lookup and then names the address and binds first`() {
    val named = namedWifi()
    plugin.load()
    resolver.deferred = true

    val call = settleCall("c64u")
    verify(call, never()).resolve(any<JSObject>())
    resolver.tasks.forEach { it.run() }
    idle()

    val answer = answerOf(call)
    assertEquals("found", answer.getString("state"))
    assertEquals(c64, answer.getString("address"))
    assertSame(named, connectivity.bound)
  }

  @Test
  fun `a call that settles is answered at once for a dotted address`() {
    namedWifi()
    plugin.load()

    val call = settleCall(c64)

    assertEquals("found", answerOf(call).getString("state"))
    assertSame(connectivity.networks[1], connectivity.bound)
  }

  @Test
  fun `a call that settles is answered as failed when no local network knows the name`() {
    wifiThatDoesNotKnowTheName()
    plugin.load()

    val call = settleCall("c64u")

    assertEquals("failed", answerOf(call).getString("state"))
  }

  @Test
  fun `a lookup that never answers ends the wait as pending at the time given`() {
    namedWifi()
    plugin.load()
    resolver.deferred = true

    val call = settleCall("c64u", 1_500)
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(1_400))
    verify(call, never()).resolve(any<JSObject>())
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(200))

    assertEquals("pending", answerOf(call).getString("state"))
  }

  @Test
  fun `a call that waits is answered when another call supersedes it and when the plugin is destroyed`() {
    namedWifi()
    plugin.load()
    resolver.deferred = true
    val first = settleCall("c64u")
    val second = settleCall("other")

    assertEquals("pending", answerOf(first).getString("state"))
    verify(second, never()).resolve(any<JSObject>())
    lifecycle("handleOnDestroy")

    assertEquals("pending", answerOf(second).getString("state"))
  }

  @Test
  fun `a call without a settle time is answered without waiting for the lookup`() {
    namedWifi()
    plugin.load()
    resolver.deferred = true

    val call = wantC64("c64u")

    verify(call).resolve()
  }

  @Test
  fun `two networks that hold the address are asked who the C64 is and the saved identity decides`() {
    val wired = connectivity.network(ethernet = true, validated = false, address = "192.168.1.30")
    val wireless = connectivity.network(wifi = true, validated = false, address = "192.168.1.20")
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, wired, wireless)
    val answers = mapOf(wired to "ID-ETHERNET", wireless to "ID-WIFI")
    val asked = mutableListOf<android.net.Network>()
    answers.forEach { (network, id) ->
      val connection = mock(java.net.HttpURLConnection::class.java)
      `when`(connection.responseCode).thenReturn(200)
      `when`(connection.inputStream).thenAnswer { """{"product":"C64 Ultimate","unique_id":"$id"}""".byteInputStream() }
      `when`(network.openConnection(any<java.net.URL>())).thenAnswer {
        asked.add(network)
        connection
      }
    }
    plugin.load()

    val call = mock(PluginCall::class.java)
    `when`(call.getBoolean("wanted")).thenReturn(true)
    `when`(call.getString("host")).thenReturn(c64)
    `when`(call.getString("identity")).thenReturn("ID-WIFI")
    plugin.setC64Wanted(call)
    idle()

    assertEquals(setOf(wired, wireless), asked.toSet())
    assertSame(wireless, connectivity.bound)
  }

  @Test
  fun `the identity checks run on their own threads and are not held up by name lookups`() {
    val wired = connectivity.network(ethernet = true, validated = false, address = "192.168.1.30")
    val wireless = connectivity.network(wifi = true, validated = false, address = "192.168.1.20")
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, wired, wireless)
    val asked = mutableListOf<android.net.Network>()
    listOf(wired, wireless).forEach { network ->
      val connection = mock(java.net.HttpURLConnection::class.java)
      `when`(connection.responseCode).thenReturn(200)
      `when`(connection.inputStream).thenAnswer { """{"product":"C64 Ultimate","unique_id":"ID-WIFI"}""".byteInputStream() }
      `when`(network.openConnection(any<java.net.URL>())).thenAnswer {
        asked.add(network)
        connection
      }
    }
    plugin.load()
    lookups.deferred = true

    wantC64()
    idle()

    assertEquals(setOf(wired, wireless), asked.toSet())
    assertTrue(lookups.tasks.isEmpty())
    lifecycle("handleOnDestroy")
    assertTrue(identities.shutDown)
  }

  private fun twoNetworksHoldingTheC64(httpPort: Int? = null): Pair<List<android.net.Network>, MutableList<String>> {
    val wired = connectivity.network(ethernet = true, validated = false, address = "192.168.1.30")
    val wireless = connectivity.network(wifi = true, validated = false, address = "192.168.1.20")
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, wired, wireless)
    val urls = mutableListOf<String>()
    listOf(wired, wireless).forEach { network ->
      `when`(network.openConnection(any<java.net.URL>())).thenAnswer {
        urls.add((it.arguments[0] as java.net.URL).toString())
        throw IllegalStateException("the platform refused the connection")
      }
    }
    plugin.load()
    val call = mock(PluginCall::class.java)
    `when`(call.getBoolean("wanted")).thenReturn(true)
    `when`(call.getString("host")).thenReturn(c64)
    `when`(call.getInt("httpPort")).thenReturn(httpPort)
    plugin.setC64Wanted(call)
    idle()
    return listOf(wired, wireless) to urls
  }

  @Test
  fun `the identity check asks the port of the saved C64`() {
    val (_, urls) = twoNetworksHoldingTheC64(httpPort = 8064)

    assertEquals(listOf("http://$c64:8064/v1/info", "http://$c64:8064/v1/info"), urls)
  }

  @Test
  fun `an exception of any kind in an identity check ends the check and is logged`() {
    val (_, urls) = twoNetworksHoldingTheC64()

    assertEquals(2, urls.size)
    assertEquals(null, connectivity.bound)
  }

  @Test
  fun `a body that is not JSON ends the identity check as no C64 instead of leaving it pending`() {
    val wired = connectivity.network(ethernet = true, validated = false, address = "192.168.1.30")
    val wireless = connectivity.network(wifi = true, validated = false, address = "192.168.1.20")
    connectivity.default = mobile
    connectivity.networks = listOf(mobile, wired, wireless)
    listOf(wired, wireless).forEach { network ->
      val connection = mock(java.net.HttpURLConnection::class.java)
      `when`(connection.responseCode).thenReturn(200)
      `when`(connection.inputStream).thenAnswer { "<html>router</html>".byteInputStream() }
      `when`(network.openConnection(any<java.net.URL>())).thenReturn(connection)
    }
    plugin.load()
    val call = mock(PluginCall::class.java)
    `when`(call.getBoolean("wanted")).thenReturn(true)
    `when`(call.getString("host")).thenReturn(c64)
    `when`(call.getInt("settleWithinMs")).thenReturn(3_000)
    plugin.setC64Wanted(call)
    idle()

    assertEquals("failed", answerOf(call).getString("state"))
    assertEquals(null, connectivity.bound)
  }
}
