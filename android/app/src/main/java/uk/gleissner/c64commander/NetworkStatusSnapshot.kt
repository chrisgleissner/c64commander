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
import android.os.UserManager
import com.getcapacitor.JSObject

internal data class NetworkStatusSnapshot(
  val online: Boolean,
  val transport: String,
  val wifiWithoutInternet: Boolean,
  val wifiSettingsAllowed: Boolean,
  val linkWithoutInternet: String = "",
) {
  fun writeTo(payload: JSObject) {
    payload
      .put("online", online)
      .put("transport", transport)
      .put("wifiWithoutInternet", wifiWithoutInternet)
      .put("wifiSettingsAllowed", wifiSettingsAllowed)
    if (wifiWithoutInternet && linkWithoutInternet.isNotEmpty()) payload.put("linkWithoutInternet", linkWithoutInternet)
  }
}

/** Reads what the phone says about its networks beyond the transport in use. */
internal class NetworkStatusReader(private val context: Context?, private val warn: (String, Throwable?) -> Unit) {
  // Reported false on failure: the flag only words a hint and chooses no route.
  fun wifiWithoutInternet(): Boolean =
    try {
      val manager = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      manager != null && LocalNetworks.wifiWithoutInternet(LocalNetworks.readDefault(manager), LocalNetworks.readAll(manager), C64Target.address)
    } catch (error: Exception) {
      warn("Failed to read whether the Wi-Fi has no internet; reporting that it has", error)
      false
    }

  // Empty on failure and when no network lacks internet; the text then says Wi-Fi.
  fun linkWithoutInternet(): String =
    try {
      val manager = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      manager?.let { LocalNetworks.linkWithoutInternet(LocalNetworks.readDefault(it), LocalNetworks.readAll(it), C64Target.address) }.orEmpty()
    } catch (error: Exception) {
      warn("Failed to read which network has no internet; reporting none", error)
      ""
    }

  // A device policy can forbid changing Wi-Fi; its settings screen then only says so. Reported allowed on
  // failure, because the screen failing to open is handled where it is opened.
  fun wifiSettingsAllowed(): Boolean =
    try {
      val users = context?.getSystemService(Context.USER_SERVICE) as? UserManager
      users == null || !users.hasUserRestriction(UserManager.DISALLOW_CONFIG_WIFI)
    } catch (error: Exception) {
      warn("Failed to read whether changing Wi-Fi is restricted; reporting that it is allowed", error)
      true
    }
}
