/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.view.InputDevice
import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class SoftKeyRoutingTest {
  private val router = SoftKeyRouter()
  private val dispatched = mutableListOf<KeyEvent>()
  private val scripts = mutableListOf<String>()

  private fun route(event: KeyEvent, editingText: Boolean): Boolean =
    router.route(
      event,
      editingText = { editingText },
      dispatch = { dispatched += it; true },
      runScript = { scripts += it },
    )

  @Test
  fun `sends OK on as a real enter while a text field is being edited`() {
    route(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_CENTER), editingText = true)
    route(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DPAD_CENTER), editingText = true)

    assertEquals(listOf(KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_ENTER), dispatched.map { it.keyCode })
    assertEquals(listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP), dispatched.map { it.action })
    assertTrue(scripts.isEmpty())
  }

  @Test
  fun `keeps one press the same key when the field loses focus before the key is released`() {
    route(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_CENTER), editingText = true)
    route(KeyEvent(0, 0, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_CENTER, 1), editingText = false)
    route(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DPAD_CENTER), editingText = false)

    assertEquals(List(3) { KeyEvent.KEYCODE_ENTER }, dispatched.map { it.keyCode })
  }

  @Test
  fun `keeps one press the same key when a field takes focus before the key is released`() {
    route(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_CENTER), editingText = false)
    route(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DPAD_CENTER), editingText = true)

    assertEquals(List(2) { KeyEvent.KEYCODE_DPAD_CENTER }, dispatched.map { it.keyCode })
  }

  @Test
  fun `decides afresh for a repeat that arrives after the press was forgotten`() {
    route(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_CENTER), editingText = true)
    router.reset()
    route(KeyEvent(0, 0, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_CENTER, 3), editingText = false)

    assertEquals(listOf(KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_DPAD_CENTER), dispatched.map { it.keyCode })
  }

  @Test
  fun `decides for a repeat whose first down event never arrived`() {
    route(KeyEvent(0, 0, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_CENTER, 2), editingText = true)

    assertEquals(KeyEvent.KEYCODE_ENTER, dispatched.single().keyCode)
  }

  @Test
  fun `leaves OK alone outside text fields`() {
    val ok = KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_CENTER)

    route(ok, editingText = false)

    assertSame(ok, dispatched.single())
  }

  @Test
  fun `forwards a soft key to the page once on key down and consumes both halves`() {
    assertTrue(route(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_SOFT_RIGHT), editingText = true))
    assertTrue(route(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_SOFT_RIGHT), editingText = true))

    assertEquals(1, scripts.size)
    assertTrue(scripts.single().contains("code:'SoftRight'"))
    assertTrue(dispatched.isEmpty())
  }

  private fun keypadKey(action: Int, keyCode: Int, scanCode: Int) =
    KeyEvent(0, 0, action, keyCode, 0, 0, 1, scanCode, 0, InputDevice.SOURCE_KEYBOARD)

  private fun routeFrom(keypad: Boolean, event: KeyEvent): Boolean =
    SoftKeyRouter(fromHardwareKeypad = { keypad }).route(
      event,
      editingText = { false },
      dispatch = { dispatched += it; true },
      runScript = { scripts += it },
    )

  // Measured on the keypad phone on 2026-12-14: its top-left soft key reports Back (scan code 158) and
  // its top-right soft key reports Menu (scan code 139), the same keys the bar shows on those sides.
  @Test
  fun `sends the keypad top left soft key on as back`() {
    val down = keypadKey(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_BACK, 158)
    val up = keypadKey(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_BACK, 158)
    routeFrom(keypad = true, down)
    routeFrom(keypad = true, up)

    assertEquals(listOf(down, up), dispatched)
    assertTrue(scripts.isEmpty())
  }

  @Test
  fun `forwards the keypad top right soft key to the page as the right soft key`() {
    assertTrue(routeFrom(keypad = true, keypadKey(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MENU, 139)))
    assertTrue(routeFrom(keypad = true, keypadKey(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_MENU, 139)))

    assertTrue(scripts.single().contains("code:'SoftRight'"))
    assertTrue(dispatched.isEmpty())
  }

  @Test
  fun `leaves back and menu alone when they do not come from a keypad`() {
    val gestureBack = keypadKey(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_BACK, 158)
    routeFrom(keypad = false, gestureBack)
    routeFrom(keypad = false, keypadKey(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MENU, 139))

    assertSame(gestureBack, dispatched.single())
    assertTrue(scripts.single().contains("code:'ContextMenu'"))
  }

  @Test
  fun `leaves a keypad menu key with another scan code as the menu key`() {
    routeFrom(keypad = true, keypadKey(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MENU, 127))

    assertTrue(dispatched.isEmpty())
    assertTrue(scripts.single().contains("code:'ContextMenu'"))
  }

  @Test
  fun `treats only a built-in device with a D-pad as the keypad`() {
    assertTrue(isBuiltInKeypad(isVirtual = false, isExternal = false, hasDpad = true))
    // A Bluetooth keyboard or air-mouse remote with Menu and Back keys and arrow keys.
    assertEquals(false, isBuiltInKeypad(isVirtual = false, isExternal = true, hasDpad = true))
    // The navigation-bar Back gesture.
    assertEquals(false, isBuiltInKeypad(isVirtual = true, isExternal = false, hasDpad = false))
    // Capacitive hardware Back and Menu keys, with no D-pad.
    assertEquals(false, isBuiltInKeypad(isVirtual = false, isExternal = false, hasDpad = false))
  }

  @Test
  fun `reports a built-in keypad once on its first key down`() {
    var reports = 0
    val router = SoftKeyRouter(fromHardwareKeypad = { true }, onBuiltInKeypad = { reports++ })
    val route = { event: KeyEvent -> router.route(event, { false }, { true }, {}) }

    route(keypadKey(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_DOWN, 108))
    route(keypadKey(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DPAD_DOWN, 108))
    route(keypadKey(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_2, 3))

    assertEquals(1, reports)
  }

  @Test
  fun `never reports a keypad for keys from other devices`() {
    var reports = 0
    val router = SoftKeyRouter(fromHardwareKeypad = { false }, onBuiltInKeypad = { reports++ })

    router.route(keypadKey(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_DOWN, 108), { false }, { true }, {})

    assertEquals(0, reports)
  }
}

