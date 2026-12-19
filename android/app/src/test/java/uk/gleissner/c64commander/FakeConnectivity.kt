/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.content.Context
import android.content.ContextWrapper
import android.net.ConnectivityManager
import android.net.LinkAddress
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import java.net.InetAddress
import org.mockito.ArgumentMatchers.any
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`

/** A ConnectivityManager that lists the networks it is given, records its callbacks and remembers the binding. */
internal class FakeConnectivity {
  val manager: ConnectivityManager = mock(ConnectivityManager::class.java)
  val callbacks = mutableListOf<ConnectivityManager.NetworkCallback>()
  val bindCalls = mutableListOf<Network?>()
  var bound: Network? = null
  var default: Network? = null
  var networks: List<Network> = emptyList()
  var registrationError: RuntimeException? = null
  var unregistrationError: RuntimeException? = null
  val unregistered = mutableListOf<ConnectivityManager.NetworkCallback>()

  init {
    `when`(manager.allNetworks).thenAnswer { networks.toTypedArray() }
    `when`(manager.activeNetwork).thenAnswer { default }
    `when`(manager.boundNetworkForProcess).thenAnswer { bound }
    `when`(manager.bindProcessToNetwork(any<Network>())).thenAnswer {
      bound = it.getArgument(0)
      bindCalls.add(bound)
      true
    }
    doAnswer {
        registrationError?.let { error -> throw error }
        callbacks.add(it.getArgument(1))
        null
      }
      .`when`(manager)
      .registerNetworkCallback(any<NetworkRequest>(), any<ConnectivityManager.NetworkCallback>())
    doAnswer {
        registrationError?.let { error -> throw error }
        callbacks.add(it.getArgument(0))
        null
      }
      .`when`(manager)
      .registerDefaultNetworkCallback(any<ConnectivityManager.NetworkCallback>())
    doAnswer {
        unregistered.add(it.getArgument(0))
        unregistrationError?.let { error -> throw error }
        null
      }
      .`when`(manager)
      .unregisterNetworkCallback(any<ConnectivityManager.NetworkCallback>())
  }

  /** A context whose connectivity service is this fake, on top of the one Robolectric provides. */
  fun contextOver(base: Context): Context =
    object : ContextWrapper(base) {
      override fun getSystemService(name: String): Any? =
        if (name == Context.CONNECTIVITY_SERVICE) manager else super.getSystemService(name)
    }

  fun network(
    wifi: Boolean = false,
    ethernet: Boolean = false,
    cellular: Boolean = false,
    validated: Boolean = true,
    address: String? = null,
    prefixLength: Int = 24,
    names: Map<String, String> = emptyMap(),
  ): Network {
    val network = mock(Network::class.java)
    val capabilities = mock(NetworkCapabilities::class.java)
    `when`(capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)).thenReturn(wifi)
    `when`(capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)).thenReturn(ethernet)
    `when`(capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)).thenReturn(cellular)
    `when`(capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)).thenReturn(validated)
    `when`(manager.getNetworkCapabilities(network)).thenReturn(capabilities)
    val properties = mock(LinkProperties::class.java)
    val links =
      address
        ?.let { text ->
          val link = mock(LinkAddress::class.java)
          `when`(link.address).thenReturn(InetAddress.getByName(text))
          `when`(link.prefixLength).thenReturn(prefixLength)
          listOf(link)
        }
        .orEmpty()
    `when`(properties.linkAddresses).thenReturn(links)
    `when`(manager.getLinkProperties(network)).thenReturn(properties)
    names.forEach { (name, ip) ->
      `when`(network.getAllByName(name)).thenReturn(arrayOf(InetAddress.getByName(ip)))
    }
    return network
  }
}
