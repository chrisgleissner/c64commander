/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.net.Network
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URL
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentMatchers.any
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class C64IdentitiesTest {
  private val servers = mutableListOf<ServerSocket>()
  private val address = InetAddress.getByName("192.168.1.146") as Inet4Address

  @After
  fun tearDown() = servers.forEach { it.close() }

  private fun networkAnswering(response: String?): Network {
    val server = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1")).also { servers.add(it) }
    Thread {
        while (true) {
          val client = try { server.accept() } catch (_: IOException) { return@Thread }
          client.use {
            val reader = it.getInputStream().bufferedReader()
            generateSequence { reader.readLine() }.takeWhile { line -> line.isNotEmpty() }.toList()
            if (response != null) it.getOutputStream().apply { write(response.toByteArray()); flush() }
          }
        }
      }
      .apply { isDaemon = true }
      .start()
    val network = mock(Network::class.java)
    `when`(network.openConnection(any<URL>())).thenAnswer {
      assertEquals("http://192.168.1.146/v1/info", (it.arguments[0] as URL).toString())
      URL("http://127.0.0.1:${server.localPort}/v1/info").openConnection()
    }
    return network
  }

  private fun http(status: String, body: String) =
    "HTTP/1.1 $status\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body"

  @Test
  fun `a successful info answer gives the unique ID of the C64`() {
    val identity = C64Identities.read(networkAnswering(http("200 OK", """{"product":"C64 Ultimate","unique_id":"A1B2C3"}""")), address)

    assertEquals(C64Identity(true, "A1B2C3"), identity)
  }

  @Test
  fun `a password-protected C64 answers without an identity but does answer`() {
    val identity = C64Identities.read(networkAnswering(http("403 Forbidden", "")), address)

    assertTrue(identity.answered)
    assertNull(identity.id)
  }

  @Test
  fun `a reply without a unique ID answers without an identity`() {
    val identity = C64Identities.read(networkAnswering(http("200 OK", """{"product":"C64 Ultimate"}""")), address)

    assertEquals(C64Identity(true, null), identity)
  }

  @Test
  fun `a reply that is not JSON fails with the address and the cause`() {
    try {
      C64Identities.read(networkAnswering(http("200 OK", "<html>")), address)
      throw AssertionError("a reply that is not JSON must fail")
    } catch (expected: IOException) {
      assertTrue(expected.message!!.contains("192.168.1.146"))
      assertTrue(expected.cause is org.json.JSONException)
    }
  }

  @Test
  fun `a machine that closes the connection without answer fails`() {
    try {
      C64Identities.read(networkAnswering(null), address)
      throw AssertionError("an empty reply must fail")
    } catch (expected: IOException) {
      assertFalse(expected.message.isNullOrEmpty())
    }
  }

  @Test
  fun `a body that trickles in ends at the total deadline although no single read times out`() {
    val server = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1")).also { servers.add(it) }
    Thread {
        val client = try { server.accept() } catch (_: IOException) { return@Thread }
        client.use {
          val reader = it.getInputStream().bufferedReader()
          generateSequence { reader.readLine() }.takeWhile { line -> line.isNotEmpty() }.toList()
          val out = it.getOutputStream()
          out.write("HTTP/1.1 200 OK\r\nContent-Length: 1000\r\nConnection: close\r\n\r\n".toByteArray())
          try {
            repeat(1000) {
              out.write(' '.code)
              out.flush()
              Thread.sleep(50)
            }
          } catch (_: IOException) {}
        }
      }
      .apply { isDaemon = true }
      .start()
    val network = mock(Network::class.java)
    `when`(network.openConnection(any<URL>())).thenAnswer { URL("http://127.0.0.1:${server.localPort}/v1/info").openConnection() }

    val started = System.nanoTime()
    try {
      C64Identities.read(network, address, deadlineMs = 400)
      throw AssertionError("a trickling body must fail at the deadline")
    } catch (expected: IOException) {
      assertTrue(expected.message!!.contains("took longer than 400 ms"))
    }
    assertTrue((System.nanoTime() - started) / 1_000_000 < 3_000)
  }

  @Test
  fun `the check asks the port of the saved C64`() {
    val network = mock(Network::class.java)
    var asked: String? = null
    `when`(network.openConnection(any<URL>())).thenAnswer {
      asked = (it.arguments[0] as URL).toString()
      throw IOException("stop")
    }

    try {
      C64Identities.read(network, address, httpPort = 8064)
    } catch (_: IOException) {}

    assertEquals("http://192.168.1.146:8064/v1/info", asked)
  }

  @Test
  fun `a device that answers with a status other than 200 or 401 or 403 is not a C64`() {
    listOf("404 Not Found", "302 Found", "500 Internal Server Error", "204 No Content").forEach { status ->
      assertEquals(status, C64Identity.NOT_ANSWERING, C64Identities.read(networkAnswering(http(status, "")), address))
    }
  }

  @Test
  fun `a 401 answer means a C64 that hides its ID`() {
    assertEquals(C64Identity(true, null), C64Identities.read(networkAnswering(http("401 Unauthorized", "")), address))
  }

  @Test
  fun `a JSON answer that names no product or reports errors is not a C64`() {
    listOf("""{"unique_id":"A1B2C3"}""", """{"product":"","unique_id":"A1B2C3"}""", """{"product":"C64 Ultimate","errors":["x"]}""", """{"hello":"world"}""")
      .forEach { body -> assertEquals(body, C64Identity.NOT_ANSWERING, C64Identities.read(networkAnswering(http("200 OK", body)), address)) }
  }
}
