/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import androidx.test.core.app.ApplicationProvider
import com.getcapacitor.Bridge
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentMatchers.eq
import org.mockito.Mockito.*
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

/** Test-only subclass that captures notifyListeners calls for verification. */
private open class TestableBackgroundExecutionPlugin : BackgroundExecutionPlugin() {
    val notifyListenersCalls = mutableListOf<Pair<String?, JSObject?>>()
    val retainedEvents = mutableListOf<String?>()

    public override fun notifyListeners(eventName: String?, data: JSObject?) {
        notifyListenersCalls.add(Pair(eventName, data))
    }

    // HARD20-010: production now calls the retainUntilConsumed overload directly, which
    // bypasses the 2-arg override above (static overload resolution) unless also captured here.
    public override fun notifyListeners(eventName: String?, data: JSObject?, retainUntilConsumed: Boolean) {
        notifyListenersCalls.add(Pair(eventName, data))
        if (retainUntilConsumed) retainedEvents.add(eventName)
    }
}

@RunWith(RobolectricTestRunner::class)
class BackgroundExecutionPluginTest {
    private lateinit var plugin: TestableBackgroundExecutionPlugin
    private lateinit var context: Context

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        plugin = TestableBackgroundExecutionPlugin()
        injectBridge(plugin, context)
        // Ensure the service is stopped before each test
        BackgroundExecutionService.stop(context)
    }

    private fun injectBridge(target: Plugin, ctx: Context) {
        val bridge = mock(Bridge::class.java)
        `when`(bridge.context).thenReturn(ctx)
        val field = Plugin::class.java.getDeclaredField("bridge")
        field.isAccessible = true
        field.set(target, bridge)
    }

    @Test
    fun `a duration that fits in an integer still reaches the service`() {
        // Capacitor's PluginCall.getLong returns null unless the JSON parser already made the value
        // a Long, so every tune shorter than about 24 days arrives as an Integer and its length was
        // silently dropped — the lock screen showed a media control with no duration at all.
        val shadowApp = Shadows.shadowOf(context as android.app.Application)
        plugin.start(mock(PluginCall::class.java))
        shadowApp.nextStartedService

        val data = JSObject().apply {
            put("title", "Nightshift")
            put("artist", "Jeroen Tel")
            put("durationMs", 195_000)
        }
        val call = spy(PluginCall(null, "BackgroundExecution", "callback-1", "setNowPlaying", data))
        doNothing().`when`(call).resolve()

        plugin.setNowPlaying(call)

        assertEquals(195_000L, plugin.readDurationMs(call))
        val queued = shadowApp.nextStartedService
        assertNotNull("Expected the now-playing update to be queued behind the pending start", queued)
        assertEquals(
                BackgroundExecutionService.ACTION_SET_NOW_PLAYING,
                queued?.action,
        )
        assertEquals(
                195_000L,
                queued?.getLongExtra(BackgroundExecutionService.EXTRA_NOW_PLAYING_DURATION_MS, -1L),
        )
    }

    @Test
    fun startResolvesOnSuccess() {
        val call = mock(PluginCall::class.java)
        plugin.start(call)
        verify(call).resolve()
        verify(call, never()).reject(anyString(), any(Exception::class.java))
    }

    @Test
    fun stopResolvesOnSuccess() {
        val call = mock(PluginCall::class.java)
        plugin.stop(call)
        verify(call).resolve()
        verify(call, never()).reject(anyString(), any(Exception::class.java))
    }

    @Test
    fun setDueAtMsResolvesWithPositiveValue() {
        val call = mock(PluginCall::class.java)
        `when`(call.getLong("dueAtMs")).thenReturn(System.currentTimeMillis() + 60_000L)
        plugin.setDueAtMs(call)
        verify(call).resolve()
    }

    @Test
    fun setDueAtMsResolvesWithNullValue() {
        val call = mock(PluginCall::class.java)
        `when`(call.getLong("dueAtMs")).thenReturn(null)
        plugin.setDueAtMs(call)
        verify(call).resolve()
    }

    @Test
    fun `setDueAtMs null does not restart a stopped service`() {
        val call = mock(PluginCall::class.java)
        `when`(call.getLong("dueAtMs")).thenReturn(null)

        plugin.setDueAtMs(call)

        verify(call).resolve()
        assertFalse("Stopped service should remain stopped after clearing dueAt", BackgroundExecutionService.isRunning)
        val shadowApp = Shadows.shadowOf(context as android.app.Application)
        assertNull("Clearing dueAt must not start a foreground service", shadowApp.nextStartedService)
    }

    @Test
    fun `setPlaybackState paused resolves and does not start a stopped service`() {
        val call = mock(PluginCall::class.java)
        `when`(call.getBoolean("paused")).thenReturn(true)

        plugin.setPlaybackState(call)

        verify(call).resolve()
        assertFalse("A pause with no session must not start one", BackgroundExecutionService.isRunning)
        val shadowApp = Shadows.shadowOf(context as android.app.Application)
        assertNull("A pause with no session must not start a foreground service", shadowApp.nextStartedService)
    }

    @Test
    fun `setPlaybackState resume brings the service back after the paused grace period`() {
        val call = mock(PluginCall::class.java)
        `when`(call.getBoolean("paused")).thenReturn(false)

        plugin.setPlaybackState(call)

        verify(call).resolve()
        val shadowApp = Shadows.shadowOf(context as android.app.Application)
        assertNotNull("Resuming a session the service no longer backs must start one", shadowApp.nextStartedService)
    }

    @Test
    fun setDueAtMsResolvesWithZeroValue() {
        val call = mock(PluginCall::class.java)
        `when`(call.getLong("dueAtMs")).thenReturn(0L)
        plugin.setDueAtMs(call)
        verify(call).resolve()
    }

    @Test
    fun setDueAtMsResolvesWithNegativeValue() {
        val call = mock(PluginCall::class.java)
        `when`(call.getLong("dueAtMs")).thenReturn(-1L)
        plugin.setDueAtMs(call)
        verify(call).resolve()
    }

    @Test
    fun startThenStopIsIdempotent() {
        val startCall = mock(PluginCall::class.java)
        val stopCall = mock(PluginCall::class.java)
        plugin.start(startCall)
        plugin.stop(stopCall)
        plugin.stop(stopCall)
        verify(startCall, times(1)).resolve()
        verify(stopCall, times(2)).resolve()
    }

    @Test
    fun `the trace context is extracted from the call`() {
        val call = mock(PluginCall::class.java)
        val traceContext = JSObject()
        traceContext.put("correlationId", "test-123")
        traceContext.put("trackInstanceId", 42)
        traceContext.put("sourceKind", "hvsc")
        `when`(call.getObject("traceContext")).thenReturn(traceContext)
        // start should still resolve even with traceContext set
        plugin.start(call)
        verify(call).resolve()
    }

    @Test
    @Config(sdk = [Build.VERSION_CODES.TIRAMISU])
    fun `load registers the auto-skip receiver on Android 13 plus without receiver export errors`() {
        plugin.load()
        val shadowApp = Shadows.shadowOf(context as android.app.Application)
        val hasReceiver =
                shadowApp.registeredReceivers.any { wrapper ->
                    wrapper.intentFilter.hasAction(BackgroundExecutionService.ACTION_AUTO_SKIP_DUE)
                }
        assertTrue("Auto-skip receiver should be registered after load()", hasReceiver)
    }

    @Test
    @Config(sdk = [Build.VERSION_CODES.TIRAMISU])
    fun `load does not register the auto-skip receiver twice`() {
        plugin.load()
        plugin.load()

        val shadowApp = Shadows.shadowOf(context as android.app.Application)
        val receiverCount =
                shadowApp.registeredReceivers.count { wrapper ->
                    wrapper.intentFilter.hasAction(BackgroundExecutionService.ACTION_AUTO_SKIP_DUE)
                }

        assertEquals("Auto-skip receiver should only be registered once", 1, receiverCount)
    }

    @Test
    fun `the transport command receiver forwards the command`() {
        plugin.load()
        val receiverField =
                BackgroundExecutionPlugin::class.java.getDeclaredField("transportCommandReceiver")
        receiverField.isAccessible = true
        val receiver = receiverField.get(plugin) as BroadcastReceiver

        plugin.notifyListenersCalls.clear()
        receiver.onReceive(
                context,
                Intent(BackgroundExecutionService.ACTION_TRANSPORT_COMMAND).apply {
                    putExtra(
                            BackgroundExecutionService.EXTRA_TRANSPORT_COMMAND,
                            BackgroundExecutionService.TRANSPORT_COMMAND_PLAY_PAUSE,
                    )
                },
        )

        val calls = plugin.notifyListenersCalls.filter { it.first == "backgroundTransportCommand" }
        assertEquals("notifyListeners should be called once", 1, calls.size)
        assertEquals(
                BackgroundExecutionService.TRANSPORT_COMMAND_PLAY_PAUSE,
                calls[0].second!!.getString("command"),
        )
    }

    @Test
    fun `the transport command receiver ignores an empty command`() {
        plugin.load()
        val receiverField =
                BackgroundExecutionPlugin::class.java.getDeclaredField("transportCommandReceiver")
        receiverField.isAccessible = true
        val receiver = receiverField.get(plugin) as BroadcastReceiver

        plugin.notifyListenersCalls.clear()
        receiver.onReceive(context, Intent(BackgroundExecutionService.ACTION_TRANSPORT_COMMAND))

        assertTrue(
                "notifyListeners should not be called without a command",
                plugin.notifyListenersCalls.none { it.first == "backgroundTransportCommand" },
        )
    }

    @Test
    fun `the auto-skip receiver ignores a wrong action`() {
        plugin.load()
        val receiverField =
                BackgroundExecutionPlugin::class.java.getDeclaredField("autoSkipReceiver")
        receiverField.isAccessible = true
        val receiver = receiverField.get(plugin) as BroadcastReceiver

        plugin.notifyListenersCalls.clear()
        receiver.onReceive(context, Intent("uk.gleissner.c64commander.WRONG"))

        assertTrue(
                "notifyListeners should not be called for wrong action",
                plugin.notifyListenersCalls.none { it.first == "backgroundAutoSkipDue" }
        )
    }

    @Test
    fun `the auto-skip receiver ignores invalid due values`() {
        plugin.load()
        val receiverField =
                BackgroundExecutionPlugin::class.java.getDeclaredField("autoSkipReceiver")
        receiverField.isAccessible = true
        val receiver = receiverField.get(plugin) as BroadcastReceiver

        val invalidIntent =
                Intent(BackgroundExecutionService.ACTION_AUTO_SKIP_DUE).apply {
                    putExtra(BackgroundExecutionService.EXTRA_DUE_AT_MS, -1L)
                    putExtra(BackgroundExecutionService.EXTRA_FIRED_AT_MS, 0L)
                }
        plugin.notifyListenersCalls.clear()
        receiver.onReceive(context, invalidIntent)

        assertTrue(
                "notifyListeners should not be called for invalid due values",
                plugin.notifyListenersCalls.none { it.first == "backgroundAutoSkipDue" }
        )
    }

    @Test
    fun `the auto-skip receiver accepts a valid payload`() {
        plugin.load()
        val receiverField =
                BackgroundExecutionPlugin::class.java.getDeclaredField("autoSkipReceiver")
        receiverField.isAccessible = true
        val receiver = receiverField.get(plugin) as BroadcastReceiver

        val now = System.currentTimeMillis()
        val validIntent =
                Intent(BackgroundExecutionService.ACTION_AUTO_SKIP_DUE).apply {
                    putExtra(BackgroundExecutionService.EXTRA_DUE_AT_MS, now - 1_000L)
                    putExtra(BackgroundExecutionService.EXTRA_FIRED_AT_MS, now)
                }
        plugin.notifyListenersCalls.clear()
        receiver.onReceive(context, validIntent)

        val calls = plugin.notifyListenersCalls.filter { it.first == "backgroundAutoSkipDue" }
        assertEquals("notifyListeners should be called once", 1, calls.size)
        val payload = calls[0].second!!
        assertTrue(payload.getLong("dueAtMs") > 0L)
        assertTrue(payload.getLong("firedAtMs") > 0L)
        assertTrue(payload.getLong("firedAtMs") >= payload.getLong("dueAtMs"))
    }

    @Test
    fun `stop rejects when the plugin context is unavailable`() {
        val pluginWithoutBridge = BackgroundExecutionPlugin()
        val call = mock(PluginCall::class.java)

        pluginWithoutBridge.stop(call)

        verify(call).reject(eq("Failed to stop background execution"), any(Exception::class.java))
    }

    @Test
    fun `start rejects when the plugin context getter throws`() {
        val throwingBridge = mock(Bridge::class.java)
        `when`(throwingBridge.context).thenThrow(RuntimeException("bridge context unavailable"))
        val target = BackgroundExecutionPlugin()
        val field = Plugin::class.java.getDeclaredField("bridge")
        field.isAccessible = true
        field.set(target, throwingBridge)

        val call = mock(PluginCall::class.java)
        val traceContext = JSObject()
        traceContext.put("correlationId", "corr-start")
        traceContext.put("trackInstanceId", 17)
        traceContext.put("playlistItemId", "playlist-17")
        traceContext.put("sourceKind", "local")
        traceContext.put("localAccessMode", "filesystem")
        traceContext.put("lifecycleState", "queued")
        `when`(call.getObject("traceContext")).thenReturn(traceContext)

        target.start(call)

        verify(call).reject(eq("Failed to start background execution"), any(Exception::class.java))
    }

    @Test
    fun `setDueAtMs rejects when the plugin context getter throws`() {
        val throwingBridge = mock(Bridge::class.java)
        `when`(throwingBridge.context).thenThrow(RuntimeException("bridge context unavailable"))
        val target = BackgroundExecutionPlugin()
        val field = Plugin::class.java.getDeclaredField("bridge")
        field.isAccessible = true
        field.set(target, throwingBridge)

        val call = mock(PluginCall::class.java)
        `when`(call.getLong("dueAtMs")).thenReturn(System.currentTimeMillis() + 1_000L)
        val traceContext = JSObject()
        traceContext.put("correlationId", "corr-due")
        traceContext.put("trackInstanceId", 99)
        traceContext.put("playlistItemId", "playlist-99")
        traceContext.put("sourceKind", "local")
        traceContext.put("localAccessMode", "filesystem")
        traceContext.put("lifecycleState", "playing")
        `when`(call.getObject("traceContext")).thenReturn(traceContext)

        target.setDueAtMs(call)

        verify(call)
                .reject(
                        eq("Failed to update background auto-skip due time"),
                        any(Exception::class.java)
                )
    }

    @Test
    fun loadHandlesReceiverRegistrationFailure() {
        val bridge = mock(Bridge::class.java)
        `when`(bridge.context).thenReturn(context)
        val target =
                object : BackgroundExecutionPlugin() {
                    override fun registerPluginReceiver(
                            receiver: BroadcastReceiver,
                            filter: IntentFilter
                    ) {
                        throw RuntimeException("register failed")
                    }
                }
        val field = Plugin::class.java.getDeclaredField("bridge")
        field.isAccessible = true
        field.set(target, bridge)

        target.load()
    }

    @Test
    fun handleOnDestroyHandlesReceiverUnregisterFailure() {
        val brokenContext = mock(Context::class.java)
        doThrow(RuntimeException("unregister failed"))
                .`when`(brokenContext)
                .unregisterReceiver(any(BroadcastReceiver::class.java))

        val bridge = mock(Bridge::class.java)
        `when`(bridge.context).thenReturn(brokenContext)
        val target = BackgroundExecutionPlugin()
        val field = Plugin::class.java.getDeclaredField("bridge")
        field.isAccessible = true
        field.set(target, bridge)

        val method = Plugin::class.java.getDeclaredMethod("handleOnDestroy")
        method.isAccessible = true
        method.invoke(target)
    }

    private fun seekReceiver(): BroadcastReceiver {
        plugin.load()
        val receiverField = BackgroundExecutionPlugin::class.java.getDeclaredField("seekRequestReceiver")
        receiverField.isAccessible = true
        return receiverField.get(plugin) as BroadcastReceiver
    }

    @Test
    fun `the seek request receiver forwards the position without latching it`() {
        val receiver = seekReceiver()
        plugin.notifyListenersCalls.clear()

        receiver.onReceive(
                context,
                Intent(BackgroundExecutionService.ACTION_SEEK_REQUEST).apply {
                    putExtra(BackgroundExecutionService.EXTRA_SEEK_POSITION_MS, 93_000L)
                },
        )

        val calls = plugin.notifyListenersCalls.filter { it.first == "backgroundSeekRequest" }
        assertEquals(1, calls.size)
        assertEquals(93_000L, calls[0].second!!.getLong("positionMs"))
        assertFalse(
                "A seek names a position in one tune and must not be replayed to a later listener",
                plugin.retainedEvents.contains("backgroundSeekRequest"),
        )
    }

    @Test
    fun `the seek request receiver ignores an intent without a position`() {
        val receiver = seekReceiver()
        plugin.notifyListenersCalls.clear()

        receiver.onReceive(context, Intent(BackgroundExecutionService.ACTION_SEEK_REQUEST))
        receiver.onReceive(context, Intent("some.other.action"))

        assertTrue(plugin.notifyListenersCalls.none { it.first == "backgroundSeekRequest" })
    }

    @Test
    @Config(sdk = [Build.VERSION_CODES.TIRAMISU])
    fun `load registers the seek receiver once`() {
        plugin.load()
        plugin.load()

        val shadowApp = Shadows.shadowOf(context as android.app.Application)
        val count =
                shadowApp.registeredReceivers.count { it.intentFilter.hasAction(BackgroundExecutionService.ACTION_SEEK_REQUEST) }
        assertEquals(1, count)
    }

    @Test
    fun `a position that fits in an integer still reaches the service`() {
        val shadowApp = Shadows.shadowOf(context as android.app.Application)
        plugin.start(mock(PluginCall::class.java))
        shadowApp.nextStartedService
        val data = JSObject().apply {
            put("positionMs", 61_000)
            put("playing", true)
            put("seekable", true)
        }
        val call = spy(PluginCall(null, "BackgroundExecution", "callback-2", "setPlaybackPosition", data))
        doNothing().`when`(call).resolve()

        plugin.setPlaybackPosition(call)

        verify(call).resolve()
        val queued = shadowApp.nextStartedService
        assertEquals(BackgroundExecutionService.ACTION_SET_PLAYBACK_POSITION, queued?.action)
        assertEquals(61_000L, queued?.getLongExtra(BackgroundExecutionService.EXTRA_POSITION_MS, -1L))
        assertTrue(queued?.getBooleanExtra(BackgroundExecutionService.EXTRA_POSITION_PLAYING, false) == true)
        assertTrue(queued?.getBooleanExtra(BackgroundExecutionService.EXTRA_POSITION_SEEKABLE, false) == true)
    }

    @Test
    fun `a position call without a position is rejected`() {
        val call = spy(PluginCall(null, "BackgroundExecution", "callback-4", "setPlaybackPosition", JSObject()))
        doNothing().`when`(call).reject(anyString())

        plugin.setPlaybackPosition(call)

        verify(call).reject(eq("Missing positionMs"))
        verify(call, never()).resolve()
    }

    @Test
    fun anAlbumReachesTheService() {
        val shadowApp = Shadows.shadowOf(context as android.app.Application)
        plugin.start(mock(PluginCall::class.java))
        shadowApp.nextStartedService
        val data = JSObject().apply {
            put("title", "Nightshift")
            put("album", "Tune 3 of 19")
        }
        val call = spy(PluginCall(null, "BackgroundExecution", "callback-3", "setNowPlaying", data))
        doNothing().`when`(call).resolve()

        plugin.setNowPlaying(call)

        assertEquals(
                "Tune 3 of 19",
                shadowApp.nextStartedService?.getStringExtra(BackgroundExecutionService.EXTRA_NOW_PLAYING_ALBUM),
        )
    }
}
