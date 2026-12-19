/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.Socket
import java.net.URL
import java.util.Arrays
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MockC64UServerTest {
  private fun readBody(connection: HttpURLConnection): String {
    val stream =
            if (connection.responseCode >= 400) connection.errorStream else connection.inputStream
    return stream.bufferedReader().use { it.readText() }
  }

  @Test
  fun `single argument constructor uses default timing profile`() {
    val state = MockC64UState.fromPayload(JSONObject())
    val server = MockC64UServer(state)

    server.start()
    waitForServer(server)

    val connection = URL("${server.baseUrl}/v1/info").openConnection() as HttpURLConnection
    connection.requestMethod = "GET"

    assertEquals(200, connection.responseCode)
    server.stop()
  }

  private fun waitForServer(server: MockC64UServer) {
    repeat(10) {
      try {
        Socket("127.0.0.1", server.port).use {}
        return
      } catch (error: Exception) {
        System.err.println("MockC64UServerTest waitForServer failed: ${error.message}")
        Thread.sleep(25)
      }
    }
  }

  @Test
  fun versionEndpointReturnsConfiguredVersion() {
    val config =
            JSONObject().apply {
              put(
                      "general",
                      JSONObject().apply {
                        put("baseUrl", "http://localhost")
                        put("restApiVersion", "1.2.3")
                      }
              )
            }
    val state = MockC64UState.fromPayload(config)
    val server = MockC64UServer(state)
    server.start()
    waitForServer(server)

    val connection = URL("${server.baseUrl}/v1/version").openConnection() as HttpURLConnection
    connection.requestMethod = "GET"
    val body = readBody(connection)
    val response = JSONObject(body)

    assertEquals(200, connection.responseCode)
    assertEquals("1.2.3", response.getString("version"))
    server.stop()
  }

  @Test
  fun `config batch updates are reflected in the category response`() {
    val config =
            JSONObject().apply {
              put("general", JSONObject().apply { put("baseUrl", "http://localhost") })
              put(
                      "categories",
                      JSONObject().apply {
                        put(
                                "Audio Mixer",
                                JSONObject().apply {
                                  put("Vol Socket 1", JSONObject().apply { put("value", "-6 dB") })
                                }
                        )
                      }
              )
            }
    val state = MockC64UState.fromPayload(config)
    val server = MockC64UServer(state)
    server.start()
    waitForServer(server)

    val updatePayload =
            JSONObject().apply {
              put("Audio Mixer", JSONObject().apply { put("Vol Socket 1", "OFF") })
            }
    val updateConnection = URL("${server.baseUrl}/v1/configs").openConnection() as HttpURLConnection
    updateConnection.requestMethod = "POST"
    updateConnection.doOutput = true
    updateConnection.outputStream.use { it.write(updatePayload.toString().toByteArray()) }
    assertEquals(200, updateConnection.responseCode)
    updateConnection.disconnect()

    val getConnection =
            URL("${server.baseUrl}/v1/configs/Audio%20Mixer").openConnection() as HttpURLConnection
    getConnection.requestMethod = "GET"
    val body = readBody(getConnection)
    val response = JSONObject(body)
    val items = response.getJSONObject("Audio Mixer").getJSONObject("items")
    val volEntry = items.getJSONObject("Vol Socket 1")

    assertEquals("OFF", volEntry.getString("selected"))
    server.stop()
  }

  @Test
  fun `memory read and write endpoints round trip`() {
    val config =
            JSONObject().apply {
              put("general", JSONObject().apply { put("baseUrl", "http://localhost") })
            }
    val state = MockC64UState.fromPayload(config)
    var fakeNanos = 0L
    state.nanoClock = {
      fakeNanos += 100_000_000L
      fakeNanos
    }
    val server = MockC64UServer(state)
    server.start()
    waitForServer(server)

    val writeConnection =
            URL("${server.baseUrl}/v1/machine:writemem?address=0334&data=01").openConnection() as
                    HttpURLConnection
    writeConnection.requestMethod = "PUT"
    assertEquals(200, writeConnection.responseCode)
    writeConnection.disconnect()

    val readConnection =
            URL("${server.baseUrl}/v1/machine:readmem?address=0334&length=1").openConnection() as
                    HttpURLConnection
    readConnection.requestMethod = "GET"
    val body = readBody(readConnection)
    val response = JSONObject(body)
    val data = response.getJSONArray("data")
    assertEquals(1, data.length())
    assertEquals(1, data.getInt(0))
    server.stop()
  }

  @Test
  fun `screen memory defaults match live hardware assumptions`() {
    val config =
            JSONObject().apply {
              put("general", JSONObject().apply { put("baseUrl", "http://localhost") })
            }
    val state = MockC64UState.fromPayload(config)
    val server = MockC64UServer(state)
    server.start()
    waitForServer(server)

    val screenConnection =
            URL("${server.baseUrl}/v1/machine:readmem?address=0400&length=16").openConnection() as
                    HttpURLConnection
    screenConnection.requestMethod = "GET"
    val screenBody = readBody(screenConnection)
    val screenData = JSONObject(screenBody).getJSONArray("data")
    repeat(16) { index -> assertEquals(0x20, screenData.getInt(index)) }

    val cia2Connection =
            URL("${server.baseUrl}/v1/machine:readmem?address=DD00&length=1").openConnection() as
                    HttpURLConnection
    cia2Connection.requestMethod = "GET"
    val cia2 = JSONObject(readBody(cia2Connection)).getJSONArray("data")
    assertEquals(0x3F, cia2.getInt(0))

    val vicConnection =
            URL("${server.baseUrl}/v1/machine:readmem?address=D018&length=1").openConnection() as
                    HttpURLConnection
    vicConnection.requestMethod = "GET"
    val vic = JSONObject(readBody(vicConnection)).getJSONArray("data")
    assertEquals(0x15, vic.getInt(0))

    server.stop()
  }

  @Test
  fun `binary write supports a full screen buffer round trip`() {
    val config =
            JSONObject().apply {
              put("general", JSONObject().apply { put("baseUrl", "http://localhost") })
            }
    val state = MockC64UState.fromPayload(config)
    val server = MockC64UServer(state)
    server.start()
    waitForServer(server)

    val baselineConnection =
            URL("${server.baseUrl}/v1/machine:readmem?address=0400&length=16").openConnection() as
                    HttpURLConnection
    baselineConnection.requestMethod = "GET"
    val baseline = JSONObject(readBody(baselineConnection)).getJSONArray("data")
    val baselineBytes = IntArray(16) { index -> baseline.getInt(index) }

    val mutateConnection =
            URL("${server.baseUrl}/v1/machine:writemem?address=0400&data=54455354")
                    .openConnection() as
                    HttpURLConnection
    mutateConnection.requestMethod = "PUT"
    assertEquals(200, mutateConnection.responseCode)
    mutateConnection.disconnect()

    val fullImage = ByteArray(65536)
    Arrays.fill(fullImage, 0)
    fullImage[0xDD00] = 0x3F.toByte()
    fullImage[0xD018] = 0x15.toByte()
    repeat(1000) { offset ->
      fullImage[0x0400 + offset] = 0x20.toByte()
      fullImage[0xD800 + offset] = 0x0E.toByte()
    }

    val restoreConnection =
            URL("${server.baseUrl}/v1/machine:writemem?address=0000").openConnection() as
                    HttpURLConnection
    restoreConnection.requestMethod = "POST"
    restoreConnection.doOutput = true
    restoreConnection.setRequestProperty("Content-Type", "application/octet-stream")
    restoreConnection.outputStream.use { it.write(fullImage) }
    assertEquals(200, restoreConnection.responseCode)
    restoreConnection.disconnect()

    val verifyConnection =
            URL("${server.baseUrl}/v1/machine:readmem?address=0400&length=16").openConnection() as
                    HttpURLConnection
    verifyConnection.requestMethod = "GET"
    val verify = JSONObject(readBody(verifyConnection)).getJSONArray("data")
    repeat(16) { index -> assertEquals(baselineBytes[index], verify.getInt(index)) }

    server.stop()
  }

  @Test
  fun resetClearsKeyboardBuffer() {
    val config =
            JSONObject().apply {
              put("general", JSONObject().apply { put("baseUrl", "http://localhost") })
            }
    val state = MockC64UState.fromPayload(config)
    state.nanoClock = { 0L }
    val server = MockC64UServer(state)
    server.start()
    waitForServer(server)

    val writeConnection =
            URL("${server.baseUrl}/v1/machine:writemem?address=00C6&data=05").openConnection() as
                    HttpURLConnection
    writeConnection.requestMethod = "PUT"
    assertEquals(200, writeConnection.responseCode)
    writeConnection.disconnect()

    val resetConnection =
            URL("${server.baseUrl}/v1/machine:reset").openConnection() as HttpURLConnection
    resetConnection.requestMethod = "PUT"
    assertEquals(200, resetConnection.responseCode)
    resetConnection.disconnect()

    val readConnection =
            URL("${server.baseUrl}/v1/machine:readmem?address=00C6&length=1").openConnection() as
                    HttpURLConnection
    readConnection.requestMethod = "GET"
    val body = readBody(readConnection)
    val response = JSONObject(body)
    val data = response.getJSONArray("data")
    assertEquals(0, data.getInt(0))
    server.stop()
  }

  private fun postMachineInput(baseUrl: String, events: JSONArray): HttpURLConnection {
    val connection = URL("$baseUrl/v1/machine:input").openConnection() as HttpURLConnection
    connection.requestMethod = "POST"
    connection.doOutput = true
    val payload = JSONObject().apply { put("events", events) }
    connection.outputStream.use { it.write(payload.toString().toByteArray()) }
    return connection
  }

  private fun getMachineInputState(baseUrl: String): JSONObject {
    val connection = URL("$baseUrl/v1/machine:input").openConnection() as HttpURLConnection
    connection.requestMethod = "GET"
    val body = JSONObject(readBody(connection))
    connection.disconnect()
    return body
  }

  // HARD12-017
  @Test
  fun `machine input starts with no held keyboard or joystick inputs`() {
    val state = MockC64UState.fromPayload(JSONObject())
    val server = MockC64UServer(state)
    server.start()
    waitForServer(server)

    val body = getMachineInputState(server.baseUrl)
    assertEquals(0, body.getJSONObject("keyboard").getJSONArray("inputs").length())
    assertEquals(2, body.getJSONArray("joysticks").length())
    assertEquals(0, body.getJSONArray("joysticks").getJSONObject(0).getJSONArray("inputs").length())

    server.stop()
  }

  @Test
  fun `machine input press then release tracks held joystick inputs`() {
    val state = MockC64UState.fromPayload(JSONObject())
    val server = MockC64UServer(state)
    server.start()
    waitForServer(server)

    val pressEvents =
            JSONArray()
                    .put(
                            JSONObject().apply {
                              put("kind", "joystick")
                              put("port", 2)
                              put("inputs", JSONArray().put("up").put("fire"))
                              put("transition", "press")
                            }
                    )
    val pressConnection = postMachineInput(server.baseUrl, pressEvents)
    assertEquals(200, pressConnection.responseCode)
    pressConnection.disconnect()

    val afterPress = getMachineInputState(server.baseUrl)
    val port2AfterPress =
            (0 until afterPress.getJSONArray("joysticks").length())
                    .map { afterPress.getJSONArray("joysticks").getJSONObject(it) }
                    .first { it.getInt("port") == 2 }
                    .getJSONArray("inputs")
    assertEquals(2, port2AfterPress.length())

    val releaseEvents =
            JSONArray()
                    .put(
                            JSONObject().apply {
                              put("kind", "joystick")
                              put("port", 2)
                              put("inputs", JSONArray().put("up"))
                              put("transition", "release")
                            }
                    )
    val releaseConnection = postMachineInput(server.baseUrl, releaseEvents)
    assertEquals(200, releaseConnection.responseCode)
    releaseConnection.disconnect()

    val afterRelease = getMachineInputState(server.baseUrl)
    val port2AfterRelease =
            (0 until afterRelease.getJSONArray("joysticks").length())
                    .map { afterRelease.getJSONArray("joysticks").getJSONObject(it) }
                    .first { it.getInt("port") == 2 }
                    .getJSONArray("inputs")
    assertEquals(listOf("fire"), (0 until port2AfterRelease.length()).map { port2AfterRelease.getString(it) })

    server.stop()
  }

  @Test
  fun `machine input release all clears keyboard and both joysticks`() {
    val state = MockC64UState.fromPayload(JSONObject())
    val server = MockC64UServer(state)
    server.start()
    waitForServer(server)

    val setupEvents =
            JSONArray()
                    .put(
                            JSONObject().apply {
                              put("kind", "keyboard")
                              put("inputs", JSONArray().put("a"))
                              put("transition", "press")
                            }
                    )
                    .put(
                            JSONObject().apply {
                              put("kind", "joystick")
                              put("port", 1)
                              put("inputs", JSONArray().put("left"))
                              put("transition", "press")
                            }
                    )
    postMachineInput(server.baseUrl, setupEvents).also {
      assertEquals(200, it.responseCode)
      it.disconnect()
    }

    val releaseAll = JSONArray().put(JSONObject().apply { put("kind", "release_all") })
    postMachineInput(server.baseUrl, releaseAll).also {
      assertEquals(200, it.responseCode)
      it.disconnect()
    }

    val after = getMachineInputState(server.baseUrl)
    assertEquals(0, after.getJSONObject("keyboard").getJSONArray("inputs").length())
    for (index in 0 until after.getJSONArray("joysticks").length()) {
      assertEquals(0, after.getJSONArray("joysticks").getJSONObject(index).getJSONArray("inputs").length())
    }

    server.stop()
  }

  @Test
  fun `machine input rejects an empty or oversized event batch`() {
    val state = MockC64UState.fromPayload(JSONObject())
    val server = MockC64UServer(state)
    server.start()
    waitForServer(server)

    val emptyConnection = postMachineInput(server.baseUrl, JSONArray())
    assertEquals(400, emptyConnection.responseCode)
    emptyConnection.disconnect()

    val oversized = JSONArray()
    repeat(65) { oversized.put(JSONObject().apply { put("kind", "release_all") }) }
    val oversizedConnection = postMachineInput(server.baseUrl, oversized)
    assertEquals(400, oversizedConnection.responseCode)
    oversizedConnection.disconnect()

    server.stop()
  }

  @Test
  fun `machine input rejects an invalid joystick port`() {
    val state = MockC64UState.fromPayload(JSONObject())
    val server = MockC64UServer(state)
    server.start()
    waitForServer(server)

    val events =
            JSONArray()
                    .put(
                            JSONObject().apply {
                              put("kind", "joystick")
                              put("port", 3)
                              put("inputs", JSONArray().put("up"))
                              put("transition", "press")
                            }
                    )
    val connection = postMachineInput(server.baseUrl, events)
    assertEquals(400, connection.responseCode)
    connection.disconnect()

    server.stop()
  }

  @Test
  fun `machine reset clears held machine input`() {
    val state = MockC64UState.fromPayload(JSONObject())
    val server = MockC64UServer(state)
    server.start()
    waitForServer(server)

    val press =
            JSONArray()
                    .put(
                            JSONObject().apply {
                              put("kind", "joystick")
                              put("port", 2)
                              put("inputs", JSONArray().put("fire"))
                              put("transition", "press")
                            }
                    )
    postMachineInput(server.baseUrl, press).also {
      assertEquals(200, it.responseCode)
      it.disconnect()
    }

    val resetConnection =
            URL("${server.baseUrl}/v1/machine:reset").openConnection() as HttpURLConnection
    resetConnection.requestMethod = "PUT"
    assertEquals(200, resetConnection.responseCode)
    resetConnection.disconnect()

    val after = getMachineInputState(server.baseUrl)
    for (index in 0 until after.getJSONArray("joysticks").length()) {
      assertEquals(0, after.getJSONArray("joysticks").getJSONObject(index).getJSONArray("inputs").length())
    }

    server.stop()
  }

  @Test
  fun mockC64UServerCanBeInstantiated() {
    val config = JSONObject()
    config.put("general", JSONObject().apply { put("baseUrl", "http://localhost") })

    val state = MockC64UState.fromPayload(config)
    val timingProfile =
            MockTimingProfile.fromJson(
                    JSONObject(
                            """
        {
          "seed": 19,
          "defaultClassId": "default",
          "faults": {
            "slowExtraDelayMs": 180,
            "slowJitterRangeMs": 70,
            "timeoutMinimumDelayMs": 1500
          },
          "classes": {
            "default": {
              "baseDelayMs": 50,
              "jitterRangeMs": 0,
              "jitterSeed": 1
            }
          },
          "rules": []
        }
        """.trimIndent(),
                    ),
            )
    val server = MockC64UServer(state, timingProfile)
    assertNotNull("Server should not be null", server)
  }

  @Test
  fun `serializes concurrent requests using the shared timing profile`() {
    val config =
            JSONObject().apply {
              put("general", JSONObject().apply { put("baseUrl", "http://localhost") })
            }
    val state = MockC64UState.fromPayload(config)
    val timingProfile =
            MockTimingProfile.fromJson(
                    JSONObject(
                            """
        {
          "seed": 19,
          "defaultClassId": "default",
          "faults": {
            "slowExtraDelayMs": 180,
            "slowJitterRangeMs": 70,
            "timeoutMinimumDelayMs": 1500
          },
          "classes": {
            "default": {
              "baseDelayMs": 90,
              "jitterRangeMs": 0,
              "jitterSeed": 1
            }
          },
          "rules": []
        }
        """.trimIndent(),
                    ),
            )
    val server = MockC64UServer(state, timingProfile)
    server.start()
    waitForServer(server)

    val executor = Executors.newFixedThreadPool(2)
    val startedAt = System.nanoTime()
    val first =
            executor.submit<Int> {
              val connection =
                      URL("${server.baseUrl}/v1/info").openConnection() as HttpURLConnection
              connection.requestMethod = "GET"
              connection.responseCode
            }
    val second =
            executor.submit<Int> {
              val connection =
                      URL("${server.baseUrl}/v1/version").openConnection() as HttpURLConnection
              connection.requestMethod = "GET"
              connection.responseCode
            }

    assertEquals(200, first.get(5, TimeUnit.SECONDS))
    assertEquals(200, second.get(5, TimeUnit.SECONDS))
    val elapsedMs = (System.nanoTime() - startedAt) / 1_000_000

    executor.shutdownNow()
    server.stop()

    assertTrue(
            "Expected serialized handling to take at least 160 ms, got $elapsedMs ms",
            elapsedMs >= 160
    )
  }

  private fun newBareServer(): MockC64UServer {
    val state =
            MockC64UState.fromPayload(
                    JSONObject().apply {
                      put("general", JSONObject().apply { put("baseUrl", "http://localhost") })
                    }
            )
    return MockC64UServer(state)
  }

  private fun sendRawRequestAndReadStatus(port: Int, rawRequest: String): String? {
    Socket("127.0.0.1", port).use { socket ->
      socket.soTimeout = 5_000
      socket.getOutputStream().apply {
        write(rawRequest.toByteArray())
        flush()
      }
      return socket.getInputStream().bufferedReader().readLine()
    }
  }

  @Test
  fun `an oversized content length is rejected without allocating`() {
    val server = newBareServer()
    server.start()
    waitForServer(server)

    // A 2 GB Content-Length: honouring it would allocate ByteArray(2_000_000_000)
    // and OutOfMemoryError the process (HARD10-003 H1). The parser must reject it
    // before reading any body.
    val statusLine =
            sendRawRequestAndReadStatus(
                    server.port,
                    "POST /v1/configs HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2000000000\r\n\r\n",
            )

    assertNotNull(statusLine)
    assertTrue("Expected 413, got: $statusLine", statusLine!!.contains("413"))
    server.stop()
  }

  @Test
  fun overlongHeaderLineIsRejected() {
    val server = newBareServer()
    server.start()
    waitForServer(server)

    // A single header line far exceeding the 8 KB cap must not grow the read
    // buffer without bound (HARD10-003 H2).
    val hugeValue = "x".repeat(20_000)
    val statusLine =
            sendRawRequestAndReadStatus(
                    server.port,
                    "GET /v1/info HTTP/1.1\r\nX-Huge: $hugeValue\r\n\r\n",
            )

    assertNotNull(statusLine)
    assertTrue("Expected 413, got: $statusLine", statusLine!!.contains("413"))
    server.stop()
  }

  @Test
  fun tooManyHeaderLinesRejected() {
    val server = newBareServer()
    server.start()
    waitForServer(server)

    // 100 header lines exceeds the 64-header cap (HARD10-003 H2).
    val builder = StringBuilder("GET /v1/info HTTP/1.1\r\n")
    repeat(100) { index -> builder.append("X-H$index: v\r\n") }
    builder.append("\r\n")
    val statusLine = sendRawRequestAndReadStatus(server.port, builder.toString())

    assertNotNull(statusLine)
    assertTrue("Expected 413, got: $statusLine", statusLine!!.contains("413"))
    server.stop()
  }

  @Test
  fun `an idle connection is released by the socket read timeout`() {
    val server = newBareServer()
    // Without a read timeout a client that connects and sends nothing parks a
    // worker forever (HARD10-003 H3). A short injectable timeout proves the worker
    // is released and the connection closed within a bounded window.
    server.socketReadTimeoutMs = 200
    server.start()
    waitForServer(server)

    Socket("127.0.0.1", server.port).use { socket ->
      socket.soTimeout = 3_000
      val firstByte = socket.getInputStream().read()
      assertEquals("Expected the server to close the idle connection (EOF)", -1, firstByte)
    }
    server.stop()
  }

  @Test
  fun `a writemem body exceeding the cap is rejected`() {
    val server = newBareServer()
    server.start()
    waitForServer(server)

    // 70 000 bytes is under the 1 MB Content-Length cap but over the 64 KB
    // writemem cap, so it must be rejected rather than written into the map
    // (HARD10-003 H7).
    val connection =
            URL("${server.baseUrl}/v1/machine:writemem?address=0000").openConnection() as
                    HttpURLConnection
    connection.requestMethod = "POST"
    connection.doOutput = true
    connection.setRequestProperty("Content-Type", "application/octet-stream")
    connection.outputStream.use { it.write(ByteArray(70_000)) }

    assertEquals(413, connection.responseCode)
    connection.disconnect()
    server.stop()
  }

  @Test
  fun `requests require a matching token when configured`() {
    val state =
            MockC64UState.fromPayload(
                    JSONObject().apply {
                      put("general", JSONObject().apply { put("baseUrl", "http://localhost") })
                    }
            )
    val server = MockC64UServer(state, MockTimingProfile.defaultProfile(), "sekrit-token")
    server.start()
    waitForServer(server)

    // No token -> 401 (HARD10-005).
    val noToken = URL("${server.baseUrl}/v1/info").openConnection() as HttpURLConnection
    noToken.requestMethod = "GET"
    assertEquals(401, noToken.responseCode)
    noToken.disconnect()

    // Wrong token -> 401.
    val wrongToken = URL("${server.baseUrl}/v1/info").openConnection() as HttpURLConnection
    wrongToken.requestMethod = "GET"
    wrongToken.setRequestProperty("X-Mock-Token", "nope")
    assertEquals(401, wrongToken.responseCode)
    wrongToken.disconnect()

    // Correct token -> 200.
    val withToken = URL("${server.baseUrl}/v1/info").openConnection() as HttpURLConnection
    withToken.requestMethod = "GET"
    withToken.setRequestProperty("X-Mock-Token", "sekrit-token")
    assertEquals(200, withToken.responseCode)
    withToken.disconnect()

    server.stop()
  }

  @Test
  fun `an options preflight is allowed without a token`() {
    val state =
            MockC64UState.fromPayload(
                    JSONObject().apply {
                      put("general", JSONObject().apply { put("baseUrl", "http://localhost") })
                    }
            )
    val server = MockC64UServer(state, MockTimingProfile.defaultProfile(), "sekrit-token")
    server.start()
    waitForServer(server)

    // Preflight must stay unauthenticated so browser CORS still works (HARD10-005).
    val options = URL("${server.baseUrl}/v1/info").openConnection() as HttpURLConnection
    options.requestMethod = "OPTIONS"
    assertEquals(204, options.responseCode)
    options.disconnect()

    server.stop()
  }

  @Test
  fun `streams start actually dispatches to the stream server, not just acks the request`() {
    val state = MockC64UState.fromPayload(JSONObject())
    val assetDir = java.io.File("src/main/assets/demo-stream")
    val streamServer = MockStreamServer {
      DemoStreamContent.from(
              java.io.File(assetDir, "font8x8.bin").readBytes(),
              java.io.File(assetDir, "tone-ladder.json").readText(),
      )
    }
    val server = MockC64UServer(state, MockTimingProfile.defaultProfile(), null, streamServer)
    server.start()
    waitForServer(server)

    DatagramSocket(0).use { receiver ->
      receiver.soTimeout = 2000
      val port = receiver.localPort

      val startConnection =
              URL("${server.baseUrl}/v1/streams/video:start?ip=127.0.0.1:$port").openConnection() as
                      HttpURLConnection
      startConnection.requestMethod = "PUT"
      assertEquals(200, startConnection.responseCode)
      startConnection.disconnect()

      // Before the fix this endpoint only returned 200 and never sent a single packet, so Live
      // View in Demo Mode showed "connected" and then nothing. Receiving a real packet here is
      // what proves streams:start actually started the synthetic generator.
      val buffer = ByteArray(2048)
      receiver.receive(DatagramPacket(buffer, buffer.size))

      val stopConnection = URL("${server.baseUrl}/v1/streams/video:stop").openConnection() as HttpURLConnection
      stopConnection.requestMethod = "PUT"
      assertEquals(200, stopConnection.responseCode)
      stopConnection.disconnect()
    }

    server.stop()
  }

  @Test
  fun `every runner puts its own screen on the simulated machine`() {
    // Answering 200 and changing nothing is what made every launch look like it had failed: the app
    // reported success and Live View carried on showing whatever it showed before.
    val state = MockC64UState.fromPayload(JSONObject())
    val assetDir = java.io.File("src/main/assets/demo-stream")
    val streamServer = MockStreamServer {
      DemoStreamContent.from(
              java.io.File(assetDir, "font8x8.bin").readBytes(),
              java.io.File(assetDir, "tone-ladder.json").readText(),
      )
    }
    val server = MockC64UServer(state, MockTimingProfile.defaultProfile(), null, streamServer)
    server.start()
    waitForServer(server)

    fun put(path: String) {
      val connection = URL("${server.baseUrl}$path").openConnection() as HttpURLConnection
      connection.requestMethod = "PUT"
      assertEquals(200, connection.responseCode)
      connection.disconnect()
    }

    put("/v1/runners:run_prg?file=/Usb0/Programs/Hello.prg")
    assertEquals(MachineScreen.Running("HELLO", "PRG"), streamServer.currentScreen())

    put("/v1/runners:run_crt?file=/Usb0/Carts/Action.crt")
    assertEquals(MachineScreen.Running("ACTION", "CRT"), streamServer.currentScreen())

    put("/v1/runners:load_prg?file=/Usb0/Programs/Hello.prg")
    assertEquals(MachineScreen.Loading("HELLO", "USB0"), streamServer.currentScreen())

    put("/v1/runners:sidplay?file=/Usb0/Music/Commander%20March.sid")
    val playing = streamServer.currentScreen()
    assertTrue("expected a Playing screen, got $playing", playing is MachineScreen.Playing)

    put("/v1/machine:reset")
    assertEquals(MachineScreen.Ready, streamServer.currentScreen())

    put("/v1/machine:pause")
    assertEquals(MachineScreen.Paused, streamServer.currentScreen())

    put("/v1/machine:resume")
    assertEquals(MachineScreen.Ready, streamServer.currentScreen())

    put("/v1/machine:poweroff")
    assertEquals(MachineScreen.Off, streamServer.currentScreen())

    server.stop()
  }

  @Test
  fun `writing system mode switches the stream between PAL and NTSC`() {
    // Setting the machine to NTSC on real hardware changes what comes down the wire, so it has to
    // here too — otherwise the app's NTSC path can never be exercised without a second device.
    val payload = JSONObject()
    payload.put(
            "categories",
            JSONObject().put(
                    "U64 Specific Settings",
                    JSONObject().put(
                            "System Mode",
                            JSONObject()
                                    .put("value", "PAL")
                                    .put("options", JSONArray(listOf("PAL", "NTSC", "PAL-60", "NTSC-50"))),
                    ),
            ),
    )
    val state = MockC64UState.fromPayload(payload)
    val assetDir = java.io.File("src/main/assets/demo-stream")
    val streamServer = MockStreamServer {
      DemoStreamContent.from(
              java.io.File(assetDir, "font8x8.bin").readBytes(),
              java.io.File(assetDir, "tone-ladder.json").readText(),
      )
    }
    val server = MockC64UServer(state, MockTimingProfile.defaultProfile(), null, streamServer)
    server.start()
    waitForServer(server)

    fun put(path: String) {
      val connection = URL("${server.baseUrl}$path").openConnection() as HttpURLConnection
      connection.requestMethod = "PUT"
      assertEquals(200, connection.responseCode)
      connection.disconnect()
    }

    assertEquals("a PAL machine must stream PAL from the start", VideoStandard.PAL, streamServer.currentStandard())

    put("/v1/configs/U64%20Specific%20Settings/System%20Mode?value=NTSC")
    assertEquals(VideoStandard.NTSC, streamServer.currentStandard())

    put("/v1/configs/U64%20Specific%20Settings/System%20Mode?value=PAL-60")
    assertEquals("PAL-60 is a PAL line count at 60 Hz, not NTSC", VideoStandard.PAL, streamServer.currentStandard())

    server.stop()
  }

  @Test
  fun `streams start without an IP is rejected`() {
    val state = MockC64UState.fromPayload(JSONObject())
    val server = MockC64UServer(state)
    server.start()
    waitForServer(server)

    val connection = URL("${server.baseUrl}/v1/streams/video:start").openConnection() as HttpURLConnection
    connection.requestMethod = "PUT"
    assertEquals(400, connection.responseCode)
    connection.disconnect()

    server.stop()
  }
}
