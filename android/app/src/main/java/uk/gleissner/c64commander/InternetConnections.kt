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
 * `URL.openConnection` goes there and finds no internet, so a connection is opened on the network Android uses by
 * default, whether the app is bound or not and so also when it becomes bound while the connection is made. A
 * destination on the local network or on loopback (a configured mirror or the demo server) stays on the app's
 * own route, which is the bound local network or loopback, and never goes over mobile data.
 */
internal object InternetConnections {
  fun open(manager: ConnectivityManager?, url: URL): HttpURLConnection {
    val defaultNetwork = if (isLocalDestination(url)) null else manager?.activeNetwork
    return (defaultNetwork?.openConnection(url) ?: url.openConnection()) as HttpURLConnection
  }

  fun open(context: Context?, url: URL): HttpURLConnection =
    open(context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager, url)

  private val LOCAL_SUFFIXES = listOf(".local", ".lan", ".home.arpa", ".internal", ".localdomain")

  /** Loopback, private and link-local IPv4 literals, `localhost`, and names that no public DNS knows. */
  fun isLocalDestination(url: URL): Boolean {
    val host = url.host.lowercase().removeSurrounding("[", "]")
    if (host == "localhost" || host == "::1" || !host.contains('.') && !host.contains(':')) return true
    if (LOCAL_SUFFIXES.any { host.endsWith(it) }) return true
    val address = C64Addresses.literal(host) ?: return false
    return address.isLoopbackAddress || address.isSiteLocalAddress || address.isLinkLocalAddress
  }
}
