/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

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
