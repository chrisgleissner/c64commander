/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.getcapacitor.Bridge
import com.getcapacitor.Plugin
import java.net.HttpURLConnection
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`

/**
 * A discovery plugin that cannot reach this machine's network. A test that needs a network seam sets it itself, so
 * a search in a unit test never broadcasts on, or sends a request across, the LAN of the machine it runs on.
 */
internal fun offlineDiscoveryPlugin(): DeviceDiscoveryPlugin {
  val plugin = DeviceDiscoveryPlugin()
  val bridge = mock(Bridge::class.java)
  `when`(bridge.context).thenReturn(ApplicationProvider.getApplicationContext<Context>())
  val field = Plugin::class.java.getDeclaredField("bridge")
  field.isAccessible = true
  field.set(plugin, bridge)
  plugin.identNetworks = { emptyList() }
  plugin.identSocketFactory = { throw AssertionError("a unit test must not open an ident socket on ${it.name}") }
  plugin.lanInterfaceReader = { emptyList() }
  plugin.localRoutes = { { null } }
  plugin.networkConnectionFactory = { _, url -> throw AssertionError("a unit test must not send a request to ${url.host} over a network") }
  plugin.httpConnectionFactory = { url ->
    if (url.host != "127.0.0.1" && url.host != "localhost") {
      throw AssertionError("a unit test must not send a request to ${url.host}")
    }
    url.openConnection() as HttpURLConnection
  }
  return plugin
}
