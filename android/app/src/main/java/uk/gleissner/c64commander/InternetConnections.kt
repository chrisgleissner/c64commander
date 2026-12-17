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
import java.net.HttpURLConnection
import java.net.URL

/**
 * Connections to the internet. While the app is bound to a local network (see [LocalNetworkBinder]) a plain
 * `URL.openConnection` goes there and finds no internet, so the connection is opened on the network Android
 * uses by default. Without a binding it is the plain call.
 */
internal object InternetConnections {
  fun open(manager: ConnectivityManager?, url: URL): HttpURLConnection {
    val defaultNetwork = if (manager?.boundNetworkForProcess != null) manager.activeNetwork else null
    return (defaultNetwork?.openConnection(url) ?: url.openConnection()) as HttpURLConnection
  }

  fun open(context: Context?, url: URL): HttpURLConnection =
    open(context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager, url)
}
