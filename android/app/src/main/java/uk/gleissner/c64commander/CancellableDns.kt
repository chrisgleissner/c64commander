/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.net.DnsResolver
import android.net.Network
import android.os.Build
import android.os.CancellationSignal
import androidx.annotation.RequiresApi
import java.io.IOException
import java.net.InetAddress
import java.util.concurrent.CountDownLatch

/**
 * A name lookup on one network that ends when its thread is interrupted. `Network.getAllByName` cannot be
 * cancelled and holds its thread until the resolver gives up; from API 29 the platform resolver can be asked to
 * stop, so a lookup that was abandoned frees its thread at once.
 */
internal object CancellableDns {
  fun interface Query {
    /** Starts the query; [callback] gets the addresses, or the failure, once, on whatever thread the platform uses. */
    fun start(network: Network, name: String, signal: CancellationSignal, callback: (List<InetAddress>?, IOException?) -> Unit)
  }

  val supported: Boolean get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

  /** Waits for the answer; an interrupt cancels the query and passes the interrupt on. */
  fun lookup(network: Network, name: String, query: Query = PlatformQuery): List<InetAddress> {
    val signal = CancellationSignal()
    val done = CountDownLatch(1)
    var answers: List<InetAddress>? = null
    var failure: IOException? = null
    query.start(network, name, signal) { found, error ->
      answers = found
      failure = error
      done.countDown()
    }
    try {
      done.await()
    } catch (interrupted: InterruptedException) {
      signal.cancel()
      throw interrupted
    }
    failure?.let { throw it }
    return answers.orEmpty()
  }

  @RequiresApi(Build.VERSION_CODES.Q)
  private object PlatformQuery : Query {
    override fun start(network: Network, name: String, signal: CancellationSignal, callback: (List<InetAddress>?, IOException?) -> Unit) {
      DnsResolver.getInstance().query(
        network,
        name,
        DnsResolver.FLAG_EMPTY,
        { command -> command.run() },
        signal,
        object : DnsResolver.Callback<List<InetAddress>> {
          override fun onAnswer(answer: List<InetAddress>, rcode: Int) = callback(answer, null)

          override fun onError(error: DnsResolver.DnsException) = callback(null, IOException("DNS lookup of $name failed", error))
        },
      )
    }
  }
}
