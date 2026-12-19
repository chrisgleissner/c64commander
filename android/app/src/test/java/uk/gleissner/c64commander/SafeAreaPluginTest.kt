/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.view.View
import android.view.Window
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.Bridge
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Before
import org.junit.Test
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.doReturn
import org.mockito.Mockito.mock
import org.mockito.Mockito.mockStatic
import org.mockito.Mockito.verify

class SafeAreaPluginTest {
  private lateinit var plugin: SafeAreaPlugin

  @Before
  fun setUp() {
    plugin = SafeAreaPlugin()
  }

  private fun setPluginBridge(target: SafeAreaPlugin, activity: AppCompatActivity?) {
    val bridge = mock(Bridge::class.java)
    doReturn(activity).`when`(bridge).activity
    val field = Plugin::class.java.getDeclaredField("bridge")
    field.isAccessible = true
    field.set(target, bridge)
  }

  @Test
  fun `safeAreaLayout converts bar insets to CSS pixels rounded up`() {
    // A 63 px status bar at density 2.625 is exactly 24 CSS px; a 64 px one must not round down to 24.
    assertEquals(SafeAreaLayout(24, 0, 48, 0, 0), safeAreaLayout(63, 0, 126, 0, 0, false, 2.625f))
    assertEquals(25, safeAreaLayout(64, 0, 0, 0, 0, false, 2.625f).top)
  }

  @Test
  fun `safeAreaLayout moves the bottom inset to host padding while the keyboard is up`() {
    assertEquals(SafeAreaLayout(24, 0, 0, 0, 840), safeAreaLayout(63, 0, 126, 0, 840, true, 2.625f))
  }

  @Test
  fun `safeAreaScript writes all four inset properties and tolerates a page without a document yet`() {
    assertEquals(
            "document.documentElement?.style.setProperty(\"--safe-area-inset-top\", \"24px\");" +
                    "document.documentElement?.style.setProperty(\"--safe-area-inset-right\", \"1px\");" +
                    "document.documentElement?.style.setProperty(\"--safe-area-inset-bottom\", \"48px\");" +
                    "document.documentElement?.style.setProperty(\"--safe-area-inset-left\", \"2px\");",
            safeAreaScript(SafeAreaLayout(24, 1, 48, 2, 0)),
    )
  }

  @Test
  fun `getInsets rejects when the activity is unavailable`() {
    setPluginBridge(plugin, null)
    val call = mock(PluginCall::class.java)

    plugin.getInsets(call)

    verify(call).reject("Activity unavailable")
  }

  @Test
  fun `getInsets rejects when the decor view is unavailable`() {
    val activity = mock(AppCompatActivity::class.java)
    val window = mock(Window::class.java)
    doReturn(window).`when`(activity).window
    doReturn(null as View?).`when`(window).decorView
    setPluginBridge(plugin, activity)
    val call = mock(PluginCall::class.java)

    plugin.getInsets(call)

    verify(call).reject("Window decor view unavailable")
  }

  @Test
  fun `getInsets resolves zero insets when the root insets are unavailable`() {
    val activity = mock(AppCompatActivity::class.java)
    val window = mock(Window::class.java)
    val decorView = mock(View::class.java)
    doReturn(window).`when`(activity).window
    doReturn(decorView).`when`(window).decorView
    setPluginBridge(plugin, activity)
    val call = mock(PluginCall::class.java)
    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(org.mockito.Mockito.any())

    plugin.getInsets(call)

    assertNotNull(resolved)
    assertEquals(0, resolved?.getInteger("top"))
    assertEquals(0, resolved?.getInteger("right"))
    assertEquals(0, resolved?.getInteger("bottom"))
    assertEquals(0, resolved?.getInteger("left"))
  }

  @Test
  fun `setSystemBarsVisibility rejects when the activity is unavailable`() {
    setPluginBridge(plugin, null)
    val call = mock(PluginCall::class.java)

    plugin.setSystemBarsVisibility(call)

    verify(call).reject("Activity unavailable")
  }

  @Test
  fun `setSystemBarsVisibility rejects when the window is unavailable`() {
    val activity = mock(AppCompatActivity::class.java)
    doReturn(null as Window?).`when`(activity).window
    setPluginBridge(plugin, activity)
    val call = mock(PluginCall::class.java)

    plugin.setSystemBarsVisibility(call)

    verify(call).reject("Window unavailable")
  }

  @Test
  fun `setSystemBarsVisibility hides status, shows navigation and resolves`() {
    val activity = mock(AppCompatActivity::class.java)
    val window = mock(Window::class.java)
    val decorView = mock(View::class.java)
    val controller = mock(WindowInsetsControllerCompat::class.java)
    doReturn(window).`when`(activity).window
    doReturn(decorView).`when`(window).decorView
    // Run the queued UI work synchronously so the show/hide + resolve body executes.
    doAnswer { invocation ->
              (invocation.getArgument(0) as Runnable).run()
              null
            }
            .`when`(activity)
            .runOnUiThread(org.mockito.Mockito.any())
    setPluginBridge(plugin, activity)
    val call = mock(PluginCall::class.java)
    doReturn(false).`when`(call).getBoolean("statusBar", true)
    doReturn(true).`when`(call).getBoolean("navigationBar", true)

    mockStatic(WindowCompat::class.java).use { staticMock ->
      staticMock
              .`when`<WindowInsetsControllerCompat> { WindowCompat.getInsetsController(window, decorView) }
              .thenReturn(controller)

      plugin.setSystemBarsVisibility(call)
    }

    // statusBar=false hides the status bars; navigationBar=true shows the nav bars.
    verify(controller).hide(WindowInsetsCompat.Type.statusBars())
    verify(controller).show(WindowInsetsCompat.Type.navigationBars())
    verify(call).resolve()
  }

  @Test
  fun `setSystemBarsAppearance rejects when the activity is unavailable`() {
    setPluginBridge(plugin, null)
    val call = mock(PluginCall::class.java)

    plugin.setSystemBarsAppearance(call)

    verify(call).reject("Activity unavailable")
  }

  @Test
  fun `setSystemBarsAppearance rejects when the window is unavailable`() {
    val activity = mock(AppCompatActivity::class.java)
    doReturn(null as Window?).`when`(activity).window
    setPluginBridge(plugin, activity)
    val call = mock(PluginCall::class.java)

    plugin.setSystemBarsAppearance(call)

    verify(call).reject("Window unavailable")
  }

  @Test
  fun `setSystemBarsAppearance requests dark icons for the light theme and resolves`() {
    val activity = mock(AppCompatActivity::class.java)
    val window = mock(Window::class.java)
    val decorView = mock(View::class.java)
    val controller = mock(WindowInsetsControllerCompat::class.java)
    doReturn(window).`when`(activity).window
    doReturn(decorView).`when`(window).decorView
    doAnswer { invocation ->
              (invocation.getArgument(0) as Runnable).run()
              null
            }
            .`when`(activity)
            .runOnUiThread(org.mockito.Mockito.any())
    setPluginBridge(plugin, activity)
    val call = mock(PluginCall::class.java)
    doReturn(true).`when`(call).getBoolean("light", false)

    mockStatic(WindowCompat::class.java).use { staticMock ->
      staticMock
              .`when`<WindowInsetsControllerCompat> { WindowCompat.getInsetsController(window, decorView) }
              .thenReturn(controller)

      plugin.setSystemBarsAppearance(call)
    }

    // light=true -> light bars -> dark icons on both bars.
    verify(controller).isAppearanceLightStatusBars = true
    verify(controller).isAppearanceLightNavigationBars = true
    verify(call).resolve()
  }
}
