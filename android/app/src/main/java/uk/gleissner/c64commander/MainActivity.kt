/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.content.res.Configuration
import android.app.ActivityManager
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.KeyEvent
import android.view.inputmethod.InputMethodManager
import android.webkit.MimeTypeMap
import androidx.core.view.WindowCompat
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeActivity
import com.getcapacitor.PluginCall
import java.io.File
import java.lang.reflect.Field
import java.net.CookieHandler

open class MainActivity : BridgeActivity() {
  private var webViewDiscarded = false

  internal val renderProcessGoneRecovery =
    RenderProcessGoneRecovery(
      context = this,
      recreate = ::recreate,
      finish = ::finish,
      discardWebView = { webView ->
        webViewDiscarded = true
        discardDeadWebView(webView)
      },
    )

  internal fun ensureCapacitorPluginAssetPath(
    filesDirectory: File = filesDir,
    launchOrphanCleanup: (Runnable) -> Unit = { task -> Thread(task, "PluginAssetOrphanCleanup").start() },
  ) {
    val pluginsPath = File(filesDirectory, "public/plugins")
    // Fast, cheap happy path (a single stat call) stays synchronous on this
    // thread — this is the case on every normal launch, so it must add no
    // measurable overhead. Bridge will read this file once it starts.
    if (pluginsPath.isFile) return
    try {
      if (pluginsPath.isDirectory) {
        // A stray directory here can be arbitrarily large (HARD9-077); a
        // synchronous deleteRecursively() of it can stall this (main) thread
        // toward the ANR threshold. Renaming it out of the way is an O(1)
        // filesystem metadata operation regardless of the directory's size,
        // freeing the required path immediately; the actual bulk delete of
        // the orphaned directory then runs on a background thread with
        // nothing downstream needing to wait for it to finish.
        val orphan = File(filesDirectory, "public/plugins-orphan-${System.currentTimeMillis()}")
        if (pluginsPath.renameTo(orphan)) {
          launchOrphanCleanup(
                  Runnable {
                    try {
                      orphan.deleteRecursively()
                    } catch (error: Exception) {
                      AppLogger.warn(
                              null,
                              "MainActivity",
                              "Failed to clean up orphaned Capacitor plugin asset directory",
                              "MainActivity",
                              error,
                      )
                    }
                  },
          )
        } else if (!pluginsPath.deleteRecursively()) {
          // Rename failed (e.g. cross-filesystem) and the direct delete also
          // failed. Repairable disk hiccup: log and best-effort continue —
          // Capacitor will recreate the file on first plugin call — instead
          // of throwing and turning this into a startup crash loop.
          AppLogger.warn(
                  null,
                  "MainActivity",
                  "Unable to remove stray Capacitor plugin asset directory; continuing without repair",
                  "MainActivity",
          )
          return
        }
      }

      val parent = pluginsPath.parentFile
      if (parent != null && !parent.exists() && !parent.mkdirs()) {
        AppLogger.warn(
                null,
                "MainActivity",
                "Failed to create Capacitor plugin asset parent directory; continuing without repair",
                "MainActivity",
        )
        return
      }

      if (!pluginsPath.exists()) {
        pluginsPath.writeText("[]")
      }
    } catch (error: Exception) {
      // Recoverable I/O hiccup (e.g. transient permission denial during a
      // backup restore). Log with context and let onCreate continue —
      // Capacitor will recreate the file on first plugin call.
      AppLogger.warn(
              this,
              "MainActivity",
              "Recoverable Capacitor plugin asset path warning",
              "MainActivity",
              error,
      )
    }
  }

  internal fun prewarmMimeMap(
    launcher: (Runnable) -> Unit = { task -> Thread(task, "MimeMapPrewarm").start() },
    lookup: (String) -> String? = { extension ->
      MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
    },
  ) {
    launcher(
      Runnable {
        try {
          lookup("html")
          AppLogger.debug(null, "MainActivity", "MimeMap prewarm completed off-UI thread", "MainActivity")
        } catch (error: Exception) {
          AppLogger.warn(
            null,
            "MainActivity",
            "MimeMap prewarm failed; continuing without prewarm",
            "MainActivity",
            error,
          )
        }
      },
    )
  }

  private var lastDensityDpi = 0

  override fun onCreate(savedInstanceState: Bundle?) {
    useThemeTaskSnapshots()
    ensureCapacitorPluginAssetPath()
    prewarmMimeMap()
    registerPlugin(BackgroundExecutionPlugin::class.java)
    registerPlugin(DeviceDiscoveryPlugin::class.java)
    registerPlugin(DeviceRotationPlugin::class.java)
    registerPlugin(DiagnosticsBridgePlugin::class.java)
    registerPlugin(FolderPickerPlugin::class.java)
    registerPlugin(MockC64UPlugin::class.java)
    registerPlugin(NetworkRoutingPlugin::class.java)
    registerPlugin(FeatureFlagsPlugin::class.java)
    registerPlugin(FtpClientPlugin::class.java)
    registerPlugin(GalleryPlugin::class.java)
    registerPlugin(HvscIngestionPlugin::class.java)
    registerPlugin(LibraryInstallPlugin::class.java)
    registerPlugin(SafeAreaPlugin::class.java)
    registerPlugin(SecureStoragePlugin::class.java)
    registerPlugin(StreamUdpPlugin::class.java)
    registerPlugin(uk.gleissner.c64commander.sidaudio.SidAudioPlugin::class.java)
    registerPlugin(TelnetSocketPlugin::class.java)
    bridgeBuilder.addWebViewListener(renderProcessGoneRecovery)
    super.onCreate(savedInstanceState)
    lastDensityDpi = resources.configuration.densityDpi
    acceptResumeRequest(intent, redeliverToWebView = false)
    applySystemFontScale()
    installLanCookieBypassIfNeeded()
    WindowCompat.setDecorFitsSystemWindows(window, false)
    makeSystemBarsTransparent()

    val manager = getSystemService(ACTIVITY_SERVICE) as? ActivityManager
    val memoryClass = manager?.memoryClass
    val largeMemoryClass = manager?.largeMemoryClass
    AppLogger.info(
            this,
            "MainActivity",
            "Android memory class detected: memoryClass=$memoryClass, largeMemoryClass=$largeMemoryClass",
            "MainActivity",
    )
  }

  // Deprecated since Android 15, which draws apps edge to edge by itself; older versions still
  // need both setters for the same look.
  @Suppress("DEPRECATION")
  private fun makeSystemBarsTransparent() {
    window.statusBarColor = Color.TRANSPARENT
    window.navigationBarColor = Color.TRANSPARENT
  }

  /**
   * A cold start has no web layer to tell yet, so the request waits for it to ask; a running one is
   * told through the same broadcast a media button uses.
   */
  internal fun acceptResumeRequest(
    launchIntent: Intent?,
    redeliverToWebView: Boolean,
    gate: ResumeRequestGate = ResumeRequestGate(SharedPreferencesResumeNonceStore(this)),
  ) {
    val command = gate.accept(launchIntent) ?: return
    AppLogger.info(null, "MainActivity", "Resume request accepted (command=$command)", "MainActivity")
    if (!redeliverToWebView) {
      PendingResumeCommand.offer(command)
      return
    }
    sendBroadcast(
      Intent(BackgroundExecutionService.ACTION_TRANSPORT_COMMAND)
        .setPackage(packageName)
        .putExtra(BackgroundExecutionService.EXTRA_TRANSPORT_COMMAND, command)
    )
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    acceptResumeRequest(intent, redeliverToWebView = true)
  }

  internal fun isUnpersistableShareActivityCall(call: PluginCall?): Boolean {
    return call?.pluginId == "Share" && call.methodName == "share"
  }

  internal fun clearUnpersistableShareActivityCall(
    getPendingCall: () -> PluginCall?,
    clearPendingCall: () -> Unit,
  ): Boolean {
    val pendingCall = getPendingCall() ?: return false

    if (!isUnpersistableShareActivityCall(pendingCall)) {
      return false
    }

    clearPendingCall()
    AppLogger.debug(
      null,
      "MainActivity",
      "Cleared unpersistable Share activity call before state save",
      "MainActivity",
    )
    return true
  }

  internal fun clearUnpersistableShareActivityCall(capacitorBridge: Bridge = bridge): Boolean {
    return try {
      val pendingCallField = resolvePendingActivityCallField()
      pendingCallField.isAccessible = true
      clearUnpersistableShareActivityCall(
        getPendingCall = { pendingCallField.get(capacitorBridge) as? PluginCall },
        clearPendingCall = { pendingCallField.set(capacitorBridge, null) },
      )
    } catch (error: NoSuchFieldException) {
      AppLogger.warn(
        null,
        "MainActivity",
        "Unable to inspect pending Capacitor activity call before state save",
        "MainActivity",
        error,
      )
      false
    } catch (error: IllegalAccessException) {
      AppLogger.warn(
        null,
        "MainActivity",
        "Unable to clear pending Capacitor activity call before state save",
        "MainActivity",
        error,
      )
      false
    }
  }

  internal open fun resolvePendingActivityCallField(): Field {
    return Bridge::class.java.getDeclaredField("pluginCallForLastActivity")
  }

  override fun onSaveInstanceState(outState: Bundle) {
    clearUnpersistableShareActivityCall()
    super.onSaveInstanceState(outState)
  }

  internal fun keepWebViewPlaybackAliveDuringBackgroundExecution(
    resumeWebView: () -> Unit = {
      bridge.webView.onResume()
      bridge.webView.resumeTimers()
    },
  ) {
    if (!BackgroundExecutionService.isRunning || webViewDiscarded) return
    try {
      resumeWebView()
      AppLogger.debug(
        null,
        "MainActivity",
        "Kept WebView timers resumed for background playback",
        "MainActivity",
      )
    } catch (error: Exception) {
      AppLogger.warn(
        null,
        "MainActivity",
        "Failed to keep WebView timers resumed for background playback",
        "MainActivity",
        error,
      )
    }
  }

  private val softKeyRouter =
    SoftKeyRouter(
      onBuiltInKeypad = { bridge?.webView?.evaluateJavascript(SoftKeyForwarder.BUILT_IN_KEYPAD_SCRIPT, null) }
    )

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (!hasFocus) softKeyRouter.reset()
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean =
    softKeyRouter.route(
      event,
      editingText = ::isEditingTextInWebView,
      dispatch = { super.dispatchKeyEvent(it) },
      runScript = { bridge?.webView?.evaluateJavascript(it, null) },
    )

  /** The WebView holds the input method only while a text field in it has focus. */
  private fun isEditingTextInWebView(): Boolean {
    val webView = bridge?.webView ?: return false
    val inputMethods = getSystemService(InputMethodManager::class.java) ?: return false
    return webView.hasFocus() && inputMethods.isActive(webView)
  }

  override fun onResume() {
    super.onResume()
    ForegroundPresence.onResumed()
  }

  override fun onPause() {
    super.onPause()
    ForegroundPresence.onPaused()
    keepWebViewPlaybackAliveDuringBackgroundExecution()
  }

  override fun onStop() {
    super.onStop()
    keepWebViewPlaybackAliveDuringBackgroundExecution()
  }

  internal fun installLanCookieBypassIfNeeded() {
    val cookiesEnabled = bridge.config.getPluginConfiguration("CapacitorCookies").getBoolean("enabled", false)
    if (cookiesEnabled) {
      return
    }

    val currentHandler = CookieHandler.getDefault() ?: return
    if (currentHandler is C64LanCookieBypassHandler) {
      return
    }

    CookieHandler.setDefault(C64LanCookieBypassHandler(currentHandler))
  }

  /**
   * Honours the device's own font size setting.
   *
   * A WebView does not follow the system font scale on its own, so an app that ignores
   * it renders at one fixed size no matter what the user has chosen for every other app
   * on the device. `textZoom` is a percentage, so a 1.3x system setting becomes 130 and
   * every rendered size scales with it, including sizes written in px.
   *
   * The app's own text size setting is applied separately, inside the page, by scaling
   * the root font size. The two multiply, which is intended: a user who has enlarged
   * text system-wide and again in the app gets both.
   *
   * Clamped because the platform allows very large accessibility scales, and beyond
   * about 2x the layout stops being usable on a small screen; the floor keeps a
   * shrunken system setting from making this app smaller than it was designed to be.
   */
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    if (newConfig.densityDpi != lastDensityDpi) {
      lastDensityDpi = newConfig.densityDpi
      applyDisplayDensity()
    }
  }

  /*
   * The activity keeps running across a display size change, but an older WebView keeps the old layout
   * width, which leaves the page wider than the screen. A one-pixel resize makes it lay out again.
   */
  private fun applyDisplayDensity() {
    val webView = bridge?.webView ?: return
    webView.post {
      val params = webView.layoutParams
      val width = params.width
      params.width = webView.width - 1
      webView.layoutParams = params
      webView.postDelayed({
        params.width = width
        webView.layoutParams = params
      }, DENSITY_RELAYOUT_DELAY_MS)
    }
  }

  private fun applySystemFontScale() {
    try {
      val scale = resources.configuration.fontScale
      if (!scale.isFinite() || scale <= 0f) return
      val clamped = scale.coerceIn(1.0f, 2.0f)
      bridge?.webView?.settings?.textZoom = Math.round(clamped * 100)
    } catch (error: Throwable) {
      // Never let a display preference stop the app starting.
      AppLogger.warn(this, "MainActivity", "Could not apply the system font scale", "display", error)
    }
  }

  private companion object {
    const val DENSITY_RELAYOUT_DELAY_MS = 300L
  }
}
