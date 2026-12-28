/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.content.res.Configuration
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.widget.FrameLayout
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeActivity
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import java.io.File
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.mockito.ArgumentMatchers.any
import org.mockito.ArgumentMatchers.anyLong
import org.mockito.Mockito.mock
import org.mockito.Mockito.times
import org.mockito.Mockito.verify
import org.mockito.Mockito.verifyNoInteractions
import org.mockito.Mockito.`when`
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog
import org.robolectric.shadows.ShadowLooper
import java.lang.reflect.Field

@RunWith(RobolectricTestRunner::class)
class MainActivityTest {
  @get:Rule
  val tempFolder = TemporaryFolder()

  private fun setBackgroundExecutionRunning(value: Boolean) {
    val field = BackgroundExecutionService::class.java.getDeclaredField("isRunning")
    field.isAccessible = true
    field.set(null, value)
  }

  @Test
  fun mainActivityIsBridgeActivity() {
    assertTrue(BridgeActivity::class.java.isAssignableFrom(MainActivity::class.java))
  }

  @Test
  fun `prewarmMimeMap runs the lookup via the provided launcher`() {
    val activity = MainActivity()
    var launched = false
    var lookedUpExtension: String? = null

    activity.prewarmMimeMap(
      launcher = { task ->
        launched = true
        task.run()
      },
      lookup = { extension ->
        lookedUpExtension = extension
        "text/html"
      },
    )

    assertTrue(launched)
    assertEquals("html", lookedUpExtension)
  }

  @Test
  fun `prewarmMimeMap logs and swallows lookup failures`() {
    val activity = MainActivity()
    ShadowLog.clear()

    activity.prewarmMimeMap(
      launcher = { task -> task.run() },
      lookup = { throw IllegalStateException("boom") },
    )

    assertTrue(
      ShadowLog.getLogsForTag("MainActivity").any {
        it.msg?.contains("MimeMap prewarm failed; continuing without prewarm") == true
      },
    )
  }

  @Test
  fun `ensureCapacitorPluginAssetPath is a no-op when already a valid file`() {
    val activity = MainActivity()
    val filesDirectory = tempFolder.newFolder("files1")
    val pluginsDir = File(filesDirectory, "public").apply { mkdirs() }
    val pluginsPath = File(pluginsDir, "plugins").apply { writeText("[]") }
    var cleanupLaunched = false

    activity.ensureCapacitorPluginAssetPath(filesDirectory, launchOrphanCleanup = { cleanupLaunched = true })

    assertTrue(pluginsPath.isFile)
    assertFalse("Happy path must not schedule any repair work", cleanupLaunched)
  }

  @Test
  fun `ensureCapacitorPluginAssetPath creates the file when entirely missing`() {
    val activity = MainActivity()
    val filesDirectory = tempFolder.newFolder("files2")
    val pluginsPath = File(File(filesDirectory, "public"), "plugins")

    activity.ensureCapacitorPluginAssetPath(filesDirectory)

    assertTrue(pluginsPath.isFile)
    assertEquals("[]", pluginsPath.readText())
  }

  @Test
  fun `ensureCapacitorPluginAssetPath repairs a stray directory synchronously via rename`() {
    // The path being a valid FILE must be true as soon as ensureCapacitorPluginAssetPath
    // returns (HARD9-077) - it must not depend on the background cleanup task ever
    // running. Deliberately never run the captured cleanup task here.
    val activity = MainActivity()
    val filesDirectory = tempFolder.newFolder("files3")
    val strayDir = File(File(filesDirectory, "public"), "plugins").apply { mkdirs() }
    File(strayDir, "leftover.txt").writeText("stray data")
    var capturedCleanupTask: Runnable? = null

    activity.ensureCapacitorPluginAssetPath(filesDirectory, launchOrphanCleanup = { task -> capturedCleanupTask = task })

    val pluginsPath = File(File(filesDirectory, "public"), "plugins")
    assertTrue(
            "Path must already be a valid file immediately after the call returns, " +
                    "without waiting for the background cleanup task",
            pluginsPath.isFile,
    )
    assertEquals("[]", pluginsPath.readText())
    assertTrue("Expected the orphaned directory's cleanup to be scheduled", capturedCleanupTask != null)
    assertTrue("The original stray directory must be gone from the path Bridge reads", !strayDir.isDirectory)
  }

  @Test
  fun `ensureCapacitorPluginAssetPath cleans up an orphaned directory when the cleanup task runs`() {
    val activity = MainActivity()
    val filesDirectory = tempFolder.newFolder("files4")
    val strayDir = File(File(filesDirectory, "public"), "plugins").apply { mkdirs() }
    File(strayDir, "leftover.txt").writeText("stray data")

    activity.ensureCapacitorPluginAssetPath(
            filesDirectory,
            launchOrphanCleanup = { task ->
              // Run inline (synchronously) so the test can assert the outcome directly,
              // instead of racing a real background thread.
              task.run()
            },
    )

    val publicDir = File(filesDirectory, "public")
    val remainingOrphans = publicDir.listFiles()?.filter { it.name.startsWith("plugins-orphan-") } ?: emptyList()
    assertTrue("Orphaned directory should be fully removed once its cleanup task runs", remainingOrphans.isEmpty())
  }

  @Test
  fun `ensureCapacitorPluginAssetPath logs and continues without throwing when the parent cannot be created`() {
    val activity = MainActivity()
    ShadowLog.clear()
    val filesDirectory = tempFolder.newFolder("files5")
    // Making filesDirectory read-only means "public" can never be mkdirs()'d
    // inside it (parent.exists() is false, so this actually exercises the
    // mkdirs() failure branch, not a downstream write failure) - this used to
    // throw IllegalStateException and crash the launch (HARD9-077).
    assertTrue("Test setup: could not make filesDirectory read-only", filesDirectory.setWritable(false))

    try {
      activity.ensureCapacitorPluginAssetPath(filesDirectory)

      assertTrue(
              ShadowLog.getLogsForTag("MainActivity").any {
                it.msg?.contains("Failed to create Capacitor plugin asset parent directory") == true
              },
      )
    } finally {
      filesDirectory.setWritable(true)
    }
  }

  @Test
  fun `clearUnpersistableShareActivityCall clears only Share plugin share calls`() {
    val activity = MainActivity()
    val shareCall = PluginCall(null, "Share", "callback-1", "share", JSObject())
    var cleared = false

    val didClear =
      activity.clearUnpersistableShareActivityCall(
        getPendingCall = { shareCall },
        clearPendingCall = { cleared = true },
      )

    assertTrue(didClear)
    assertTrue(cleared)
  }

  @Test
  fun `clearUnpersistableShareActivityCall leaves other activity calls intact`() {
    val activity = MainActivity()
    val browserCall = PluginCall(null, "Browser", "callback-2", "open", JSObject())
    var cleared = false

    val didClear =
      activity.clearUnpersistableShareActivityCall(
        getPendingCall = { browserCall },
        clearPendingCall = { cleared = true },
      )

    assertFalse(didClear)
    assertFalse(cleared)
  }

  @Test
  fun `clearUnpersistableShareActivityCall reflective wrapper returns false when the field is missing`() {
    ShadowLog.clear()
    val activity =
      object : MainActivity() {
        override fun resolvePendingActivityCallField(): Field {
          throw NoSuchFieldException("simulated missing Capacitor field")
        }
      }
    val bridge = mock(Bridge::class.java)

    val didClear = activity.clearUnpersistableShareActivityCall(bridge)

    assertFalse(didClear)
    assertTrue(
      ShadowLog.getLogsForTag("MainActivity").any {
        it.msg?.contains("Unable to inspect pending Capacitor activity call before state save") == true
      },
    )
  }

  @Test
  fun `clearUnpersistableShareActivityCall reflective wrapper returns false when the field is inaccessible`() {
    ShadowLog.clear()
    val inaccessibleField = mock(Field::class.java)
    `when`<Any>(inaccessibleField.get(org.mockito.ArgumentMatchers.any())).thenThrow(
      IllegalAccessException("simulated inaccessible Capacitor field"),
    )
    val activity =
      object : MainActivity() {
        override fun resolvePendingActivityCallField(): Field = inaccessibleField
      }
    val bridge = mock(Bridge::class.java)

    val didClear = activity.clearUnpersistableShareActivityCall(bridge)

    assertFalse(didClear)
    assertTrue(
      ShadowLog.getLogsForTag("MainActivity").any {
        it.msg?.contains("Unable to clear pending Capacitor activity call before state save") == true
      },
    )
  }

  @Test
  fun `clearUnpersistableShareActivityCall reflective wrapper clears share call through resolved field`() {
    val shareCall = PluginCall(null, "Share", "callback-3", "share", JSObject())
    val resolvedField = mock(Field::class.java)
    `when`<Any>(resolvedField.get(org.mockito.ArgumentMatchers.any())).thenReturn(shareCall)
    val bridge = mock(Bridge::class.java)
    val activity =
      object : MainActivity() {
        override fun resolvePendingActivityCallField(): Field = resolvedField
      }

    val didClear = activity.clearUnpersistableShareActivityCall(bridge)

    assertTrue(didClear)
    org.mockito.Mockito.verify(resolvedField).set(bridge, null)
  }

  @Test
  fun keepWebViewPlaybackAliveDuringBackgroundExecutionSkipsWhenServiceInactive() {
    val activity = MainActivity()
    var resumed = false
    setBackgroundExecutionRunning(false)

    activity.keepWebViewPlaybackAliveDuringBackgroundExecution {
      resumed = true
    }

    assertFalse(resumed)
  }

  @Test
  fun keepWebViewPlaybackAliveDuringBackgroundExecutionResumesWhenServiceRunning() {
    val activity = MainActivity()
    var resumed = false
    setBackgroundExecutionRunning(true)

    activity.keepWebViewPlaybackAliveDuringBackgroundExecution {
      resumed = true
    }

    assertTrue(resumed)
  }

  @Test
  fun `keepWebViewPlaybackAliveDuringBackgroundExecution logs and swallows resume failures`() {
    val activity = MainActivity()
    ShadowLog.clear()
    setBackgroundExecutionRunning(true)

    activity.keepWebViewPlaybackAliveDuringBackgroundExecution {
      throw IllegalStateException("resume failed")
    }

    assertTrue(
      ShadowLog.getLogsForTag("MainActivity").any {
        it.msg?.contains("Failed to keep WebView timers resumed for background playback") == true
      },
    )
  }

  @Test
  @Config(sdk = [Build.VERSION_CODES.TIRAMISU])
  fun `a density change shrinks the WebView by one pixel until the relayout delay expires`() {
    val activity = Robolectric.buildActivity(InjectedBridgeActivity::class.java).get()
    val config = Configuration(activity.resources.configuration)
    activity.onConfigurationChanged(config)
    val webView = mock(WebView::class.java)
    val params = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 480)
    val handler = Handler(Looper.getMainLooper())
    `when`(webView.width).thenReturn(320)
    `when`(webView.layoutParams).thenReturn(params)
    `when`(webView.post(any(Runnable::class.java))).thenAnswer {
      handler.post(it.getArgument(0))
    }
    `when`(webView.postDelayed(any(Runnable::class.java), anyLong())).thenAnswer {
      handler.postDelayed(it.getArgument(0), it.getArgument(1))
    }
    activity.attachWebView(webView)
    val looper = ShadowLooper.shadowMainLooper()

    config.densityDpi += 40
    activity.onConfigurationChanged(config)
    looper.idle()
    assertEquals(319, params.width)
    verify(webView).setLayoutParams(params)

    looper.idleFor(299, TimeUnit.MILLISECONDS)
    assertEquals(319, params.width)

    looper.idleFor(1, TimeUnit.MILLISECONDS)
    assertEquals(ViewGroup.LayoutParams.MATCH_PARENT, params.width)
    verify(webView, times(2)).setLayoutParams(params)
  }

  @Test
  @Config(sdk = [Build.VERSION_CODES.TIRAMISU])
  fun unchangedDensityPreservesLayoutParams() {
    val activity = Robolectric.buildActivity(InjectedBridgeActivity::class.java).get()
    val config = Configuration(activity.resources.configuration)
    activity.onConfigurationChanged(config)
    val webView = mock(WebView::class.java)
    activity.attachWebView(webView)

    activity.onConfigurationChanged(Configuration(config).apply { fontScale = 1.25f })
    ShadowLooper.shadowMainLooper().idleFor(300, TimeUnit.MILLISECONDS)

    verifyNoInteractions(webView)
  }

  private val rendererCrashed =
    object : RenderProcessGoneDetail() {
      override fun didCrash() = true

      override fun rendererPriorityAtExit() = WebView.RENDERER_PRIORITY_IMPORTANT
    }

  @Test
  @Config(sdk = [Build.VERSION_CODES.TIRAMISU])
  fun `onCreate hands render process gone recovery to the bridge builder before the bridge is built`() {
    val controller = Robolectric.buildActivity(BridgeBuilderProbeActivity::class.java)

    val stopped = runCatching { controller.create() }.exceptionOrNull()

    assertTrue(generateSequence(stopped) { it.cause }.any { it is BridgeBuilderProbeActivity.BridgeNotBuilt })
    val activity = controller.get()
    assertTrue(
      "Without the listener, Chromium aborts the app when the renderer dies",
      activity.listenersAtBridgeCreation.contains(activity.renderProcessGoneRecovery),
    )
  }

  @Test
  @Config(sdk = [Build.VERSION_CODES.TIRAMISU])
  fun `onCreate asks for theme task snapshots so closing the task needs no layer capture`() {
    val controller = Robolectric.buildActivity(BridgeBuilderProbeActivity::class.java)

    runCatching { controller.create() }

    assertEquals(listOf(false), controller.get().recentsScreenshotRequests)
  }

  @Test
  @Config(sdk = [Build.VERSION_CODES.TIRAMISU])
  fun `a dead renderer detaches the web view and stops background playback from resuming it`() {
    RenderProcessGoneRecovery.processHistory.lastRecreateAtMs = null
    val activity = Robolectric.buildActivity(MainActivity::class.java).get()
    val deadWebView = WebView(activity)
    FrameLayout(activity).addView(deadWebView)
    setBackgroundExecutionRunning(true)

    val handled = activity.renderProcessGoneRecovery.onRenderProcessGone(deadWebView, rendererCrashed)

    var resumed = false
    activity.keepWebViewPlaybackAliveDuringBackgroundExecution { resumed = true }
    assertTrue(handled)
    assertNull(deadWebView.parent)
    assertFalse("The dead WebView must not be used again", resumed)
  }
}

class InjectedBridgeActivity : MainActivity() {
  fun attachWebView(webView: WebView) {
    val mockBridge = mock(Bridge::class.java)
    `when`(mockBridge.webView).thenReturn(webView)
    bridge = mockBridge
  }
}

/** Robolectric cannot build a Capacitor bridge, so this stops onCreate where the bridge would be built. */
class BridgeBuilderProbeActivity : MainActivity() {
  class BridgeNotBuilt : RuntimeException()

  var listenersAtBridgeCreation: List<*> = emptyList<Any>()
  val recentsScreenshotRequests = mutableListOf<Boolean>()

  override fun setRecentsScreenshotEnabled(enabled: Boolean) {
    recentsScreenshotRequests += enabled
    super.setRecentsScreenshotEnabled(enabled)
  }

  override fun load() {
    val listenersField = Bridge.Builder::class.java.getDeclaredField("webViewListeners")
    listenersField.isAccessible = true
    listenersAtBridgeCreation = ArrayList(listenersField.get(bridgeBuilder) as List<*>)
    throw BridgeNotBuilt()
  }
}
