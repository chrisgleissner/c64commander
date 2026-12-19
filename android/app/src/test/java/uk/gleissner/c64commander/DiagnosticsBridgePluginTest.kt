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
import org.mockito.Mockito.*
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog

/** Test-only subclass that captures notifyListeners calls for verification. */
private open class TestableDiagnosticsBridgePlugin : DiagnosticsBridgePlugin() {
    val notifyListenersCalls = mutableListOf<Triple<String?, JSObject?, Boolean>>()

    public override fun notifyListeners(
            eventName: String?,
            data: JSObject?,
            retainUntilConsumed: Boolean
    ) {
        notifyListenersCalls.add(Triple(eventName, data, retainUntilConsumed))
    }
}

@RunWith(RobolectricTestRunner::class)
class DiagnosticsBridgePluginTest {
    private lateinit var plugin: TestableDiagnosticsBridgePlugin
    private lateinit var context: Context

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        plugin = TestableDiagnosticsBridgePlugin()
        injectBridge(plugin, context)
    }

    private fun injectBridge(target: Plugin, ctx: Context) {
        val bridge = mock(Bridge::class.java)
        `when`(bridge.context).thenReturn(ctx)
        val field = Plugin::class.java.getDeclaredField("bridge")
        field.isAccessible = true
        field.set(target, bridge)
    }

    @Test
    @Config(sdk = [Build.VERSION_CODES.TIRAMISU])
    fun `load registers the receiver on Android 13 plus without receiver export errors`() {
        plugin.load()
        val shadowApp = Shadows.shadowOf(context as android.app.Application)
        val receivers = shadowApp.registeredReceivers
        val hasReceiver =
                receivers.any { wrapper ->
                    wrapper.broadcastReceiver.javaClass.name.contains("DiagnosticsBridgePlugin") ||
                            wrapper.intentFilter.hasAction(AppLogger.ACTION_DIAGNOSTICS_LOG)
                }
        assertTrue("Diagnostics receiver should be registered after load()", hasReceiver)
    }

    @Test
    fun handleOnDestroyUnregistersReceiver() {
        plugin.load()
        // handleOnDestroy is protected — invoke via reflection
        val method = Plugin::class.java.getDeclaredMethod("handleOnDestroy")
        method.isAccessible = true
        method.invoke(plugin)
        // Verify no crash — the receiver should be unregistered
    }

    @Test
    fun receiverIgnoresWrongAction() {
        plugin.load()
        // Sending a broadcast with a different action should not crash
        val intent = Intent("uk.gleissner.c64commander.WRONG_ACTION")
        context.sendBroadcast(intent)
        Shadows.shadowOf(context as android.app.Application).run {
            // Just verify no exception
        }
    }

    @Test
    fun receiverProcessesDiagnosticsIntent() {
        plugin.load()
        val intent =
                Intent(AppLogger.ACTION_DIAGNOSTICS_LOG).apply {
                    putExtra(AppLogger.EXTRA_LEVEL, "error")
                    putExtra(AppLogger.EXTRA_MESSAGE, "Test error message")
                    putExtra(AppLogger.EXTRA_COMPONENT, "TestComponent")
                }
        // This exercises the receiver's onReceive — it will call notifyListeners
        // which may be a no-op without real webview. Main goal: no crash.
        context.sendBroadcast(intent)
    }

    @Test
    fun receiverHandlesErrorExtras() {
        plugin.load()
        val intent =
                Intent(AppLogger.ACTION_DIAGNOSTICS_LOG).apply {
                    putExtra(AppLogger.EXTRA_LEVEL, "error")
                    putExtra(AppLogger.EXTRA_MESSAGE, "Crash detected")
                    putExtra(AppLogger.EXTRA_ERROR_NAME, "RuntimeError")
                    putExtra(AppLogger.EXTRA_ERROR_MESSAGE, "null pointer")
                    putExtra(AppLogger.EXTRA_ERROR_STACK, "at com.example.Foo.bar()")
                }
        context.sendBroadcast(intent)
    }

    @Test
    fun receiverHandlesMinimalIntent() {
        plugin.load()
        val intent = Intent(AppLogger.ACTION_DIAGNOSTICS_LOG)
        // No extras at all — receiver should handle gracefully
        context.sendBroadcast(intent)
    }

    @Test
    fun `the receiver processes a detailed payload via direct invocation`() {
        val receiverField =
                DiagnosticsBridgePlugin::class.java.getDeclaredField("diagnosticsReceiver")
        receiverField.isAccessible = true
        val receiver = receiverField.get(plugin) as BroadcastReceiver

        val intent =
                Intent(AppLogger.ACTION_DIAGNOSTICS_LOG).apply {
                    putExtra(AppLogger.EXTRA_LEVEL, "warn")
                    putExtra(AppLogger.EXTRA_MESSAGE, "native warning")
                    putExtra(AppLogger.EXTRA_COMPONENT, "Bridge")
                    putExtra(AppLogger.EXTRA_CORRELATION_ID, "corr-123")
                    putExtra(AppLogger.EXTRA_TRACK_INSTANCE_ID, "7")
                    putExtra(AppLogger.EXTRA_PLAYLIST_ITEM_ID, "p-11")
                    putExtra(AppLogger.EXTRA_SOURCE_KIND, "hvsc")
                    putExtra(AppLogger.EXTRA_LOCAL_ACCESS_MODE, "ftp")
                    putExtra(AppLogger.EXTRA_LIFECYCLE_STATE, "playing")
                    putExtra(AppLogger.EXTRA_ERROR_NAME, "IllegalStateException")
                    putExtra(AppLogger.EXTRA_ERROR_MESSAGE, "boom")
                    putExtra(AppLogger.EXTRA_ERROR_STACK, "stack")
                }

        plugin.notifyListenersCalls.clear()
        receiver.onReceive(context, intent)

        val calls = plugin.notifyListenersCalls.filter { it.first == "diagnosticsLog" }
        assertEquals("notifyListeners should be called once", 1, calls.size)
        val payload = calls[0].second!!
        assertEquals("warn", payload.getString("level"))
        assertEquals("native warning", payload.getString("message"))
        assertTrue("diagnostics logs should be retained until consumed", calls[0].third)
        val details = payload.getJSObject("details")
        assertNotNull(details)
        assertEquals("Bridge", details?.getString("component"))
        assertEquals("native", details?.getString("origin"))
        assertEquals("corr-123", details?.getString("correlationId"))
        val error = details?.getJSObject("error")
        assertNotNull(error)
        assertEquals("IllegalStateException", error?.getString("name"))
        assertEquals("boom", error?.getString("message"))
    }

    @Test
    fun `the receiver ignores a null intent via direct invocation`() {
        val receiverField =
                DiagnosticsBridgePlugin::class.java.getDeclaredField("diagnosticsReceiver")
        receiverField.isAccessible = true
        val receiver = receiverField.get(plugin) as BroadcastReceiver

        plugin.notifyListenersCalls.clear()
        receiver.onReceive(context, null)

        assertTrue(
                "notifyListeners should not be called for null intent",
                plugin.notifyListenersCalls.none { it.first == "diagnosticsLog" }
        )
    }

    @Test
    fun loadHandlesReceiverRegistrationFailure() {
        val bridge = mock(Bridge::class.java)
        `when`(bridge.context).thenReturn(context)
        val target =
                object : DiagnosticsBridgePlugin() {
                    override fun registerPluginReceiver(
                            receiver: BroadcastReceiver,
                            filter: android.content.IntentFilter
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
        val target = DiagnosticsBridgePlugin()
        val field = Plugin::class.java.getDeclaredField("bridge")
        field.isAccessible = true
        field.set(target, bridge)

        val method = Plugin::class.java.getDeclaredMethod("handleOnDestroy")
        method.isAccessible = true
        method.invoke(target)
    }

    @Test
    fun `getDeviceIdentity resolves build manufacturer, model and device`() {
        val call = mock(PluginCall::class.java)
        val captor = org.mockito.ArgumentCaptor.forClass(JSObject::class.java)

        plugin.getDeviceIdentity(call)

        verify(call).resolve(captor.capture())
        assertEquals(Build.MANUFACTURER, captor.value.getString("manufacturer"))
        assertEquals(Build.MODEL, captor.value.getString("model"))
        assertEquals(Build.DEVICE, captor.value.getString("device"))
    }

    @Test
    fun `emitLog writes the switch result to logcat and broadcasts the diagnostics intent`() {
        ShadowLog.clear()
        val call = mock(PluginCall::class.java)
        `when`(call.getString("level")).thenReturn("info")
        `when`(call.getString("message"))
                .thenReturn("C64_SWITCH_LAB_RESULT {\"status\":\"completed\"}")
        `when`(call.getString("component")).thenReturn("switch-lab")

        plugin.emitLog(call)

        verify(call).resolve()
        val logs = ShadowLog.getLogsForTag("DiagnosticsBridgePlugin")
        assertTrue(logs.any { it.msg.contains("C64_SWITCH_LAB_RESULT") })

        val broadcasts = Shadows.shadowOf(context as android.app.Application).broadcastIntents
        val diagnostics = broadcasts.filter { it.action == AppLogger.ACTION_DIAGNOSTICS_LOG }
        assertTrue(diagnostics.isNotEmpty())
        assertEquals(
                "C64_SWITCH_LAB_RESULT {\"status\":\"completed\"}",
                diagnostics.last().getStringExtra(AppLogger.EXTRA_MESSAGE),
        )
        assertEquals("switch-lab", diagnostics.last().getStringExtra(AppLogger.EXTRA_COMPONENT))
    }
}
