/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.os.Build
import android.view.KeyEvent

/**
 * Keypad keys the WebView cannot deliver to the page itself.
 *
 * Chromium hands the soft keys to the page as `key: "Unidentified"` with no key code, so no
 * keymap binding can tell them apart, and it does not deliver the Menu key at all. The green
 * Call key never reaches the page either: left unconsumed, Android opens the dialer and the app
 * goes to the background. They are forwarded as keydown events carrying the DOM `code` the
 * keypad keymap binds.
 */
object SoftKeyForwarder {
  private val DOM_CODES =
    mapOf(
      KeyEvent.KEYCODE_SOFT_LEFT to "SoftLeft",
      KeyEvent.KEYCODE_SOFT_RIGHT to "SoftRight",
      KeyEvent.KEYCODE_MENU to "ContextMenu",
      KeyEvent.KEYCODE_CALL to "Call",
    )

  fun domCodeFor(keyCode: Int): String? = DOM_CODES[keyCode]

  /** Tells the page a built-in keypad is in use; it survives a reload of the page within the session. */
  const val BUILT_IN_KEYPAD_SCRIPT = "sessionStorage.setItem('c64.builtInKeypad','1')"

  fun keydownScript(domCode: String, repeat: Boolean): String =
    "(function(){var t=document.activeElement||document;" +
      "t.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true," +
      "key:'$domCode',code:'$domCode',repeat:$repeat}));})()"
}

/**
 * Routes key events from the activity. [dispatch] is the normal view dispatch, [runScript]
 * evaluates JavaScript in the page, and [editingText] says whether a text field in the WebView has
 * the input method.
 *
 * OK arrives as D-pad Center, which the WebView keeps for itself while a text field has focus: the
 * page never learned that OK was pressed. It goes on as a real Enter instead, so the page gets a
 * trusted keydown and a form still submits on it. The choice is made once per press, on its first
 * down event, so the press's repeats and its up event are the same key as its down event.
 */
class SoftKeyRouter(
  private val fromHardwareKeypad: (KeyEvent) -> Boolean = ::isFromHardwareKeypad,
  private val onBuiltInKeypad: () -> Unit = {},
) {
  private var builtInKeypadReported = false
  private val keypadByDevice = HashMap<Int, Boolean>()
  private var okPressInProgress = false
  private var okPressGoesOnAsEnter = false

  /**
   * Forgets the press in progress, for when the window loses focus and its down events may stop
   * arriving. The next down event decides afresh; an up event that still arrives keeps its pair.
   */
  fun reset() {
    okPressInProgress = false
  }

  fun route(
    event: KeyEvent,
    editingText: () -> Boolean,
    dispatch: (KeyEvent) -> Boolean,
    runScript: (String) -> Unit,
  ): Boolean {
    if (!builtInKeypadReported && event.action == KeyEvent.ACTION_DOWN && isKeypad(event)) {
      builtInKeypadReported = true
      onBuiltInKeypad()
    }
    if (event.keyCode == KeyEvent.KEYCODE_DPAD_CENTER) {
      if (event.action == KeyEvent.ACTION_DOWN && (event.repeatCount == 0 || !okPressInProgress)) {
        okPressInProgress = true
        okPressGoesOnAsEnter = editingText()
      }
      val sendAsEnter = okPressGoesOnAsEnter
      if (event.action == KeyEvent.ACTION_UP) reset()
      return dispatch(if (sendAsEnter) withKeyCode(event, KeyEvent.KEYCODE_ENTER) else event)
    }
    val domCode = (if (isKeypadMenuSoftKey(event)) SOFT_RIGHT else SoftKeyForwarder.domCodeFor(event.keyCode))
      ?: return dispatch(event)
    if (event.action == KeyEvent.ACTION_DOWN) {
      runScript(SoftKeyForwarder.keydownScript(domCode, event.repeatCount > 0))
    }
    return true
  }

  /**
   * The keypad phone reports its top-right soft key as the Linux Menu key and its top-left one as
   * Back. Back stays Android Back; Menu becomes the page's right soft key, which also deletes in a
   * text field. A keyboard's Menu key, or one with another scan code, stays the menu key.
   */
  private fun isKeypadMenuSoftKey(event: KeyEvent): Boolean =
    event.keyCode == KeyEvent.KEYCODE_MENU && event.scanCode == LINUX_KEY_MENU && isKeypad(event)

  /** Looked up once per input device: the check asks the system which keys the device has. */
  private fun isKeypad(event: KeyEvent): Boolean = keypadByDevice.getOrPut(event.deviceId) { fromHardwareKeypad(event) }

  private fun withKeyCode(event: KeyEvent, keyCode: Int): KeyEvent =
    KeyEvent(
      event.downTime,
      event.eventTime,
      event.action,
      keyCode,
      event.repeatCount,
      event.metaState,
      event.deviceId,
      event.scanCode,
      event.flags,
      event.source,
    )
}

/**
 * A built-in keypad with a D-pad, as a keypad handset's keys are. A Bluetooth keyboard or remote is
 * external.
 */
internal fun isBuiltInKeypad(isVirtual: Boolean, isExternal: Boolean, hasDpad: Boolean): Boolean =
  !isVirtual && !isExternal && hasDpad

internal fun isFromHardwareKeypad(event: KeyEvent): Boolean {
  val device = event.device ?: return false
  val external = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && device.isExternal
  return isBuiltInKeypad(device.isVirtual, external, device.hasKeys(KeyEvent.KEYCODE_DPAD_UP).firstOrNull() == true)
}

private const val LINUX_KEY_MENU = 139
private const val SOFT_RIGHT = "SoftRight"
