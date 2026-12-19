/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.net.Network
import android.os.CancellationSignal
import java.io.IOException
import java.net.InetAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.Mockito.mock
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class CancellableDnsTest {
  private val network = mock(Network::class.java)
  private val address = InetAddress.getByAddress(byteArrayOf(10, 0, 0, 7))

  @Test
  fun `returns the addresses of an answer`() {
    val answer = CancellableDns.Query { _, _, _, callback -> callback(listOf(address), null) }

    assertEquals(listOf(address), CancellableDns.lookup(network, "c64u", answer))
  }

  @Test
  fun `throws the failure of the query`() {
    val failing = CancellableDns.Query { _, name, _, callback -> callback(null, IOException("no answer for $name")) }

    try {
      CancellableDns.lookup(network, "c64u", failing)
      fail("a failed query must throw")
    } catch (expected: IOException) {
      assertEquals("no answer for c64u", expected.message)
    }
  }

  @Test
  fun `cancels the query and frees the thread when the lookup is interrupted`() {
    val started = CountDownLatch(1)
    var signalOfQuery: CancellationSignal? = null
    val silent = CancellableDns.Query { _, _, signal, _ ->
      signalOfQuery = signal
      started.countDown()
    }
    val ended = CountDownLatch(1)
    var interrupted = false
    val thread =
      Thread {
        try {
          CancellableDns.lookup(network, "c64u", silent)
        } catch (expected: InterruptedException) {
          interrupted = true
        } finally {
          ended.countDown()
        }
      }
    thread.start()
    assertTrue(started.await(2, TimeUnit.SECONDS))

    thread.interrupt()

    assertTrue("the interrupted lookup must end", ended.await(2, TimeUnit.SECONDS))
    assertTrue(interrupted)
    assertTrue(signalOfQuery!!.isCanceled)
  }
}
