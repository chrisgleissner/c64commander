/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.util.Log
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Collections
import java.util.Locale
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.min
import org.json.JSONArray
import org.json.JSONObject

data class HttpRequest(
        val method: String,
        val path: String,
        val queryParams: Map<String, String>,
        val headers: Map<String, String>,
        val body: ByteArray,
)

data class HttpResponse(
        val status: Int,
        val headers: Map<String, String>,
        val body: ByteArray,
)

// Thrown while parsing a request whose declared/observed size exceeds a hard cap
// (Content-Length, an over-long header line, or too many header lines). Surfaces
// as a 413 to the client instead of letting the parser allocate an attacker-chosen
// buffer or accumulate unbounded header bytes (HARD10-003 H1/H2).
private class RequestTooLargeException : Exception()

class MockC64UServer(
        private val state: MockC64UState,
        private val timingProfile: MockTimingProfile = MockTimingProfile.defaultProfile(),
        // Per-boot random token the WebView must present as `X-Mock-Token`. When
        // set (non-empty), every non-OPTIONS request without an exact match is
        // rejected 401, authenticating this otherwise-open loopback surface with
        // zero user-visible change (HARD10-005). Null/empty = unauthenticated
        // (legacy behaviour, used by tests that don't exercise auth).
        private val authToken: String? = null,
        // Drives the synthetic Live View feed. Null in tests that only exercise REST (the
        // default keeps every existing MockC64UServer construction site and test unchanged);
        // MockC64UPlugin supplies a real one so `streams:start` actually produces packets
        // instead of just acknowledging the request (see MockStreamServer's doc comment).
        private val streamServer: MockStreamServer? = null,
        // The online archive Demo Mode answers with, as the raw JSON of
        // assets/demo-archive/commoserve.json. Null in tests and on any build that cannot read
        // assets: the archive routes then 404 exactly as an unreachable CommoServe would, rather
        // than the whole demo server failing to start over a browsing extra.
        private val archiveFixture: String? = null,
        // The HVSC release Demo Mode offers, built on demand. Null where one cannot be built.
        private val demoHvsc: DemoHvscArchive? = null,
) {
  /** Receiver of each stream that runs, by its name. */
  private val runningStreams = java.util.concurrent.ConcurrentHashMap<String, String>()

  constructor(state: MockC64UState) : this(state, MockTimingProfile.defaultProfile())

  private val acceptExecutor = Executors.newSingleThreadExecutor()
  // Bounded (not newCachedThreadPool) so a burst of idle/slow connections cannot
  // spawn unbounded threads and exhaust the process (HARD10-003 H4). Combined with
  // the per-socket read timeout below, a slow-loris client is handled a bounded
  // few at a time and each is evicted on timeout.
  private val connectionExecutor = Executors.newFixedThreadPool(MAX_CONNECTION_THREADS)
  private val requestExecutor = Executors.newSingleThreadExecutor()
  private val sockets = Collections.synchronizedSet(mutableSetOf<Socket>())
  private var serverSocket: ServerSocket? = null
  @Volatile private var running = false
  private val logTag = "MockC64UServer"
  @Volatile private var requestSequence = 0
  var port: Int = 0
    private set

  // Bounds how long a connected client may stall between bytes before its worker
  // is released. Without it a client that connects and sends nothing parks a
  // worker forever (HARD10-003 H3). Injectable (matching this codebase's
  // socketFactory/dataConnectionAcceptTimeoutMs convention) so tests can drive the
  // timeout without waiting out the real duration.
  internal var socketReadTimeoutMs: Int = 15_000

  private companion object {
    /** The name the app gives its CPU restore cartridge (`restoreCart.ts`). */
    const val CPU_RESTORE_CARTRIDGE_NAME = "C64C CPU RESTORE"
    /** Where the firmware keeps PAL/NTSC, as captured in `docs/c64/c64u-config.yaml`. */
    const val VIDEO_STANDARD_CATEGORY = "U64 Specific Settings"
    const val VIDEO_STANDARD_ITEM = "System Mode"

    const val MAX_CONNECTION_THREADS = 32
    // 1 MB: far above any legitimate mock request. The largest real body is the
    // full 64 KB RAM image POSTed to /v1/machine:writemem; config batches are tiny.
    const val MAX_REQUEST_BODY_BYTES = 1_048_576
    const val MAX_HEADER_LINE_BYTES = 8_192
    const val MAX_HEADER_COUNT = 64
    // The C64 address space is 64 KB, so no legitimate writemem exceeds this.
    const val MAX_WRITEMEM_BYTES = 65_536
  }

  val baseUrl: String
    get() = "http://127.0.0.1:$port"

  fun start(preferredPort: Int? = null): Int {
    if (running) return port
    val address = InetAddress.getByName("127.0.0.1")
    val resolvedPort = preferredPort?.takeIf { it > 1024 } ?: 0
    serverSocket = ServerSocket(resolvedPort, 50, address)
    port = serverSocket?.localPort ?: 0
    running = true
    acceptExecutor.execute { acceptLoop() }
    applyVideoStandard() // a machine already set to NTSC must stream NTSC from its first frame
    return port
  }

  /**
   * Follow the machine's `System Mode` setting into the stream's raster geometry.
   *
   * A real Ultimate switched to NTSC sends 240-line frames at ~60 Hz instead of PAL's 272 at ~50,
   * and both the app's decoder and its native receiver read the standard back from the frame height
   * alone. Re-reading the item after every config write rather than matching on the path means a
   * batch write reaches the stream on the same terms as a single one.
   */
  private fun applyVideoStandard() {
    val server = streamServer ?: return
    val value = state.getCategory(VIDEO_STANDARD_CATEGORY)?.get(VIDEO_STANDARD_ITEM)?.value?.toString()
    server.setStandard(VideoStandard.fromSystemMode(value))
  }

  /** The file's own name, as a C64 would show it: no path, no extension, upper case. */
  private fun fileLabel(file: String?): String {
    val name = file?.substringAfterLast('/')?.substringBeforeLast('.')?.trim().orEmpty()
    return if (name.isEmpty()) "PROGRAM" else name.uppercase()
  }

  /** The mount point the file came from, which is what a KERNAL load message names. */
  private fun deviceLabel(file: String?): String {
    val first = file?.trim('/')?.substringBefore('/').orEmpty()
    return if (first.isEmpty()) "USB0" else first.uppercase()
  }

  fun stop() {
    running = false
    streamServer?.stopAll()
    serverSocket?.close()
    sockets.forEach { socket ->
      try {
        socket.close()
      } catch (error: Exception) {
        Log.w(logTag, "Failed to close socket during shutdown", error)
      }
    }
    sockets.clear()
    acceptExecutor.shutdownNow()
    connectionExecutor.shutdownNow()
    requestExecutor.shutdownNow()
  }

  fun isRunning(): Boolean = running

  private fun acceptLoop() {
    while (running) {
      try {
        val socket = serverSocket?.accept() ?: break
        sockets.add(socket)
        connectionExecutor.execute { handleClient(socket) }
      } catch (error: Exception) {
        if (running) {
          Log.w(logTag, "Accept loop error while running", error)
        }
      }
    }
  }

  private fun handleClient(socket: Socket) {
    socket.use { client ->
      try {
        client.soTimeout = socketReadTimeoutMs
        val input = BufferedInputStream(client.getInputStream())
        val output = BufferedOutputStream(client.getOutputStream())
        val request = readRequest(input) ?: return@use
        // HEAD is answered as GET without the body, so a size probe sees the same status and
        // Content-Length the download will. Capacitor's fetch proxy fails a HEAD that gets a 404.
        val isHead = request.method == "HEAD"
        val routed = if (isHead) request.copy(method = "GET") else request
        val response =
                requestExecutor
                        .submit<HttpResponse> {
                          val requestId = nextRequestSequence()
                          val delayMs =
                                  timingProfile.resolveDelayMs(
                                          routed.method,
                                          routed.path,
                                          requestId
                                  )
                          if (delayMs > 0) {
                            Thread.sleep(delayMs.toLong())
                          }
                          handleRequest(routed)
                        }
                        .get()
        writeResponse(output, response, includeBody = !isHead)
        output.flush()
      } catch (tooLarge: RequestTooLargeException) {
        // Reject an oversized/abusive request cheaply, before its body is ever
        // allocated (HARD10-003 H1/H2). Best-effort response; the parser has not
        // written anything yet, so a fresh output stream is safe.
        try {
          val output = BufferedOutputStream(client.getOutputStream())
          writeResponse(output, errorResponse(413, "Request entity too large"))
          output.flush()
        } catch (error: Exception) {
          Log.w(logTag, "Failed to send 413 response", error)
        }
      } catch (error: ExecutionException) {
        Log.w(logTag, "Mock request execution failed", error.cause ?: error)
      } catch (error: Exception) {
        Log.w(logTag, "Mock client handling failed", error)
      } catch (throwable: Throwable) {
        // Errors (e.g. OutOfMemoryError from a hostile request) are not Exceptions;
        // without this a single connection could escalate to killing the process
        // (HARD10-003 H4). Confine it to this connection.
        Log.w(logTag, "Mock client handling failed (throwable)", throwable)
      }
    }
    sockets.remove(socket)
  }

  @Synchronized
  private fun nextRequestSequence(): Int {
    requestSequence += 1
    return requestSequence
  }

  private fun readRequest(input: InputStream): HttpRequest? {
    val requestLine = readLine(input) ?: return null
    if (requestLine.isBlank()) return null
    val parts = requestLine.split(" ")
    if (parts.size < 2) return null
    val method = parts[0].trim().uppercase(Locale.ROOT)
    val target = parts[1].trim()
    val path = target.substringBefore("?")
    val query = target.substringAfter("?", "")
    val headers = mutableMapOf<String, String>()

    var headerCount = 0
    while (true) {
      val line = readLine(input) ?: break
      if (line.isEmpty()) break
      headerCount += 1
      if (headerCount > MAX_HEADER_COUNT) throw RequestTooLargeException()
      val idx = line.indexOf(":")
      if (idx <= 0) continue
      val name = line.substring(0, idx).trim().lowercase(Locale.ROOT)
      val value = line.substring(idx + 1).trim()
      headers[name] = value
    }

    val contentLength = headers["content-length"]?.toIntOrNull() ?: 0
    if (contentLength > MAX_REQUEST_BODY_BYTES) throw RequestTooLargeException()
    val body =
            if (contentLength > 0) {
              readBytes(input, contentLength)
            } else {
              ByteArray(0)
            }

    return HttpRequest(method, path, parseQuery(query), headers, body)
  }

  private fun readLine(input: InputStream): String? {
    val buffer = ByteArrayOutputStream()
    while (true) {
      val byte = input.read()
      if (byte == -1) {
        return if (buffer.size() == 0) null else buffer.toString(StandardCharsets.UTF_8.name())
      }
      if (byte == '\n'.code) {
        break
      }
      if (byte != '\r'.code) {
        // Bound the request line / each header line so an unterminated line cannot
        // grow the buffer without limit (HARD10-003 H2).
        if (buffer.size() >= MAX_HEADER_LINE_BYTES) throw RequestTooLargeException()
        buffer.write(byte)
      }
    }
    return buffer.toString(StandardCharsets.UTF_8.name())
  }

  private fun readBytes(input: InputStream, length: Int): ByteArray {
    val buffer = ByteArray(length)
    var offset = 0
    while (offset < length) {
      val read = input.read(buffer, offset, length - offset)
      if (read == -1) break
      offset += read
    }
    return if (offset == length) buffer else buffer.copyOf(offset)
  }

  private fun parseQuery(query: String): Map<String, String> {
    if (query.isBlank()) return emptyMap()
    return query.split("&")
            .mapNotNull { part ->
              if (part.isBlank()) return@mapNotNull null
              val key = part.substringBefore("=").trim()
              val rawValue = part.substringAfter("=", "")
              if (key.isBlank()) return@mapNotNull null
              decode(key) to decode(rawValue)
            }
            .toMap()
  }

  private fun decode(value: String): String =
          URLDecoder.decode(value, StandardCharsets.UTF_8.toString())

  private fun handleRequest(request: HttpRequest): HttpResponse {
    if (request.method == "OPTIONS") {
      // Preflight must stay unauthenticated so browser CORS still works; it carries
      // no side effects and returns no device data (HARD10-005).
      return HttpResponse(204, emptyMap(), ByteArray(0))
    }

    // The demo HVSC release is the one thing here fetched by something that cannot set a header:
    // the native resumable downloader. It is reached instead at /hvsc/<token>/…, so the same
    // secret still has to be presented — in the path rather than in X-Mock-Token — and every
    // other path keeps the header requirement exactly as it was.
    val presentsTokenInPath =
            !authToken.isNullOrEmpty() && request.path.startsWith("/hvsc/$authToken/")
    if (!authToken.isNullOrEmpty() &&
                    !presentsTokenInPath &&
                    request.headers["x-mock-token"] != authToken
    ) {
      return errorResponse(401, "Unauthorized")
    }

    val path = request.path
    if (request.method == "GET" && path == "/v1/version") {
      val payload = JSONObject()
      payload.put("version", state.general.restApiVersion)
      payload.put("errors", JSONArray())
      return jsonResponse(200, payload)
    }

    if (request.method == "GET" && path == "/v1/info") {
      val payload = JSONObject()
      payload.put("product", state.general.deviceType)
      payload.put("firmware_version", state.general.firmwareVersion)
      payload.put("fpga_version", state.general.fpgaVersion)
      payload.put("core_version", state.general.coreVersion)
      payload.put("hostname", state.general.hostname)
      payload.put("unique_id", state.general.uniqueId)
      payload.put("errors", JSONArray())
      return jsonResponse(200, payload)
    }

    // The runner endpoints put the machine into a state, and Live View shows it. Answering 200 and
    // changing nothing is what made every launch look like it had failed: the app reported success
    // and the picture carried on showing whatever it showed before.
    val runnerMatch = Regex("^/v1/runners:(sidplay|modplay|load_prg|run_prg|run_crt)$").find(path)
    if (runnerMatch != null && (request.method == "PUT" || request.method == "POST")) {
      val runner = runnerMatch.groupValues[1]
      val file = request.queryParams["file"]
      if (request.method == "PUT" && file == null) return errorResponse(400, "Missing file")
      val name = fileLabel(file)
      when (runner) {
        // The tune's sound comes from the phone's own SID engine, so the stream goes quiet and the
        // screen says where the music is coming from rather than pretending the SID chip is here.
        "sidplay", "modplay" -> streamServer?.show(MachineScreen.Playing(name, deviceLabel(file)), audible = false)
        "load_prg" -> streamServer?.show(MachineScreen.Loading(name, deviceLabel(file)))
        "run_prg" -> streamServer?.show(MachineScreen.Running(name, "PRG"))
        "run_crt" -> streamServer?.show(MachineScreen.Running(name, "CRT"))
      }
      if (runner == "run_crt") {
        state.restartMachine()
        if (containsAscii(request.body, CPU_RESTORE_CARTRIDGE_NAME)) state.enterCpuRestoreCartridge()
      }
      return okResponse()
    }

    if (path == "/v1/configs" && request.method == "GET") {
      val payload = JSONObject()
      payload.put("categories", JSONArray(state.listCategories()))
      payload.put("errors", JSONArray())
      return jsonResponse(200, payload)
    }

    if (path == "/v1/configs" && request.method == "POST") {
      val body = String(request.body, StandardCharsets.UTF_8)
      if (body.isNotBlank()) {
        try {
          val payload = JSONObject(body)
          state.updateConfigBatch(payload)
          applyVideoStandard()
        } catch (error: Exception) {
          return errorResponse(400, error.message ?: "Invalid JSON payload")
        }
      }
      return okResponse()
    }

    val configCategoryMatch = Regex("^/v1/configs/([^/]+)$").find(path)
    if (configCategoryMatch != null && request.method == "GET") {
      val rawCategory = decode(configCategoryMatch.groupValues[1])
      val matched = resolveCategories(rawCategory)
      if (matched.isEmpty()) {
        return errorResponse(404, "Category not found")
      }
      val payload = JSONObject()
      matched.forEach { categoryName ->
        val items = state.getCategory(categoryName) ?: emptyMap()
        payload.put(categoryName, buildCategoryPayload(items))
      }
      payload.put("errors", JSONArray())
      return jsonResponse(200, payload)
    }

    val configItemMatch = Regex("^/v1/configs/([^/]+)/([^/]+)$").find(path)
    if (configItemMatch != null) {
      val category = decode(configItemMatch.groupValues[1])
      val item = decode(configItemMatch.groupValues[2])
      if (request.method == "PUT") {
        val value = request.queryParams["value"]
        if (value == null) {
          return errorResponse(400, "Missing value")
        }
        state.updateConfigValue(category, item, value)
        applyVideoStandard()
        return okResponse()
      }
      if (request.method == "GET") {
        val items = state.getCategory(category) ?: return errorResponse(404, "Category not found")
        val entry = items[item] ?: return errorResponse(404, "Item not found")
        val payload = JSONObject()
        payload.put(category, buildCategoryPayload(mapOf(item to entry)))
        payload.put("errors", JSONArray())
        return jsonResponse(200, payload)
      }
    }

    if (request.method == "PUT" &&
                    setOf(
                                    "/v1/configs:load_from_flash",
                                    "/v1/configs:save_to_flash",
                            )
                            .contains(path)
    ) {
      return okResponse()
    }

    if (request.method == "PUT" && path == "/v1/configs:reset_to_default") {
      state.resetConfig()
      return okResponse()
    }

    if (request.method == "PUT" &&
                    setOf(
                                    "/v1/machine:reset",
                                    "/v1/machine:reboot",
                                    "/v1/machine:pause",
                                    "/v1/machine:resume",
                                    "/v1/machine:poweroff",
                                    "/v1/machine:menu_button",
                            )
                            .contains(path)
    ) {
      when (path) {
        // A reset or a reboot puts a real machine back at its prompt, and a power-off blanks it.
        // Live View has to show that, or the buttons look inert.
        "/v1/machine:reset", "/v1/machine:reboot" -> streamServer?.show(MachineScreen.Ready)
        "/v1/machine:poweroff" -> streamServer?.show(MachineScreen.Off, audible = false)
        "/v1/machine:pause" -> streamServer?.show(MachineScreen.Paused, audible = false)
        "/v1/machine:resume" -> streamServer?.show(MachineScreen.Ready)
      }
      if (path == "/v1/machine:reset" ||
                      path == "/v1/machine:reboot" ||
                      path == "/v1/machine:poweroff"
      ) {
        state.resetKeyboardBuffer()
        state.releaseAllMachineInput()
      }
      when (path) {
        "/v1/machine:pause" -> state.pauseMachine()
        "/v1/machine:resume" -> state.resumeMachine()
        "/v1/machine:reset", "/v1/machine:reboot" -> state.restartMachine()
      }
      return okResponse()
    }

    // HARD12-017: REST keyboard/joystick relay (u64e-openapi.yaml v3.15-alpha).
    if (path == "/v1/machine:input" && request.method == "GET") {
      return jsonResponse(200, buildMachineInputStatePayload())
    }

    if (path == "/v1/machine:input" && request.method == "POST") {
      val body = String(request.body, StandardCharsets.UTF_8)
      val events = try {
        JSONObject(body).optJSONArray("events") ?: return errorResponse(400, "Missing events")
      } catch (error: Exception) {
        return errorResponse(400, error.message ?: "Invalid JSON payload")
      }
      if (events.length() < 1 || events.length() > 64) {
        return errorResponse(400, "events must contain 1-64 items")
      }
      for (index in 0 until events.length()) {
        val event = events.optJSONObject(index) ?: return errorResponse(400, "Invalid event at index $index")
        when (event.optString("kind")) {
          "release_all" -> state.releaseAllMachineInput()
          "keyboard" -> {
            val inputs = event.optJSONArray("inputs") ?: return errorResponse(400, "Missing keyboard inputs")
            if (inputs.length() < 1 || inputs.length() > 8) {
              return errorResponse(400, "keyboard inputs must contain 1-8 items")
            }
            applyMachineInputTransition(state.machineInputKeyboard, inputs, event.optString("transition"))
          }
          "joystick" -> {
            val port = event.optInt("port", -1)
            val joystickState = state.machineInputJoysticks[port] ?: return errorResponse(400, "Invalid port $port")
            val inputs = event.optJSONArray("inputs") ?: return errorResponse(400, "Missing joystick inputs")
            if (inputs.length() < 1 || inputs.length() > 7) {
              return errorResponse(400, "joystick inputs must contain 1-7 items")
            }
            applyMachineInputTransition(joystickState, inputs, event.optString("transition"))
          }
          else -> return errorResponse(400, "Unknown event kind at index $index")
        }
      }
      return jsonResponse(200, buildMachineInputStatePayload())
    }

    if (path == "/v1/machine:writemem" && (request.method == "PUT" || request.method == "POST")) {
      val address =
              parseHex(request.queryParams["address"])
                      ?: return errorResponse(400, "Missing address")
      val bytes =
              if (request.method == "PUT") {
                val data = request.queryParams["data"] ?: return errorResponse(400, "Missing data")
                parseHexBytes(data) ?: return errorResponse(400, "Invalid data")
              } else {
                request.body.map { it.toInt() and 0xFF }
              }
      // Cap consistently with the readmem cap so a writemem cannot grow the
      // in-memory map without bound (HARD10-003 H7).
      if (bytes.size > MAX_WRITEMEM_BYTES) {
        return errorResponse(413, "Too many bytes")
      }
      bytes.forEachIndexed { idx, value -> state.writeMemoryByte(address + idx, value) }
      return okResponse()
    }

    if (path == "/v1/machine:readmem" && request.method == "GET") {
      val address =
              parseHex(request.queryParams["address"])
                      ?: return errorResponse(400, "Missing address")
      val length =
              request.queryParams["length"]?.toIntOrNull()?.let { min(max(it, 1), 4096) } ?: 256
      val data = JSONArray()
      repeat(length) { offset ->
        val value = state.readMemoryByte(address + offset)
        data.put(value)
      }
      val payload = JSONObject()
      payload.put("data", data)
      payload.put("errors", JSONArray())
      return jsonResponse(200, payload)
    }

    if (path == "/v1/machine:debugreg") {
      if (request.method == "GET") {
        val payload = JSONObject()
        payload.put("value", state.debugRegister)
        payload.put("errors", JSONArray())
        return jsonResponse(200, payload)
      }
      if (request.method == "PUT") {
        val value = request.queryParams["value"] ?: return errorResponse(400, "Missing value")
        state.debugRegister = value
        val payload = JSONObject()
        payload.put("value", state.debugRegister)
        payload.put("errors", JSONArray())
        return jsonResponse(200, payload)
      }
    }

    // --- the HVSC release, on loopback: the index hvscReleaseService.ts scans, the archive, STIL ---
    // Under /hvsc/<token>/ because the native resumable downloader cannot send X-Mock-Token, so the
    // per-boot secret moves into the path rather than the route being exempted from HARD10-005.
    if (request.method == "GET" && path.startsWith("/hvsc/")) {
      val token = authToken
      val rest = path.removePrefix("/hvsc/")
      val prefix = rest.substringBefore('/')
      if (token.isNullOrEmpty() || prefix != token) {
        return errorResponse(404, "No demo HVSC release")
      }
      val archive = demoHvsc?.archive()
      val remainder = rest.removePrefix(prefix).removePrefix("/")
      if (remainder.isEmpty()) {
        val body =
                if (archive == null) "<html><body></body></html>"
                else
                        "<html><body><a href=\"${DemoHvscArchive.ARCHIVE_NAME}\">" +
                                "${DemoHvscArchive.ARCHIVE_NAME}</a></body></html>"
        return HttpResponse(
                200,
                mapOf("Content-Type" to "text/html"),
                body.toByteArray(StandardCharsets.UTF_8),
        )
      }
      if (remainder == DemoHvscArchive.ARCHIVE_NAME && archive != null) {
        // Content-Length matters: the app checks free space against it before downloading.
        return HttpResponse(
                200,
                mapOf("Content-Type" to "application/x-7z-compressed"),
                archive.readBytes(),
        )
      }
      val stil = if (remainder in DemoHvscArchive.STIL_PATHS) demoHvsc?.stil() else null
      if (stil != null) {
        return HttpResponse(200, mapOf("Content-Type" to "text/plain; charset=ISO-8859-1"), stil)
      }
      return errorResponse(404, "No demo HVSC release")
    }

    // --- the online archive, on loopback -------------------------------------------------
    // CommoServe's four GETs (src/lib/archive/client.ts). Demo Mode points the archive client
    // here with a runtime override, so the Online Archive browser is populated with no network.
    // These stay behind the same X-Mock-Token check as everything else above.
    if (request.method == "GET" && path.startsWith("/leet/search/")) {
      val archive = archiveFixture ?: return errorResponse(404, "No demo archive")
      val fixture = JSONObject(archive)

      if (path == "/leet/search/aql/presets") {
        return jsonResponse(200, fixture.getJSONArray("presets"))
      }

      if (path == "/leet/search/aql") {
        // The query is AQL, e.g. `(name:"waltz") & (category:3)`. Matching only `name:` is
        // enough to make searching feel real; anything else returns the whole library, which is
        // what an empty search does anyway.
        val query = request.queryParams["query"].orEmpty()
        val term = Regex("name:\"([^\"]*)\"").find(query)?.groupValues?.get(1)?.trim()
        val all = fixture.getJSONArray("results")
        if (term.isNullOrEmpty()) return jsonResponse(200, all)
        val matched = JSONArray()
        for (index in 0 until all.length()) {
          val row = all.getJSONObject(index)
          if (row.getString("name").contains(term, ignoreCase = true)) matched.put(row)
        }
        return jsonResponse(200, matched)
      }

      if (Regex("^/leet/search/entries/[^/]+/[^/]+$").matches(path)) {
        val payload = JSONObject()
        payload.put("contentEntry", fixture.getJSONArray("entries"))
        return jsonResponse(200, payload)
      }

      val binary = Regex("^/leet/search/bin/[^/]+/[^/]+/(\\d+)$").find(path)
      if (binary != null) {
        // A PSID header and a few bytes: enough for the app to accept a download and hand it to
        // the device, without shipping anyone's music in the app's own assets.
        val body = ByteArray(126) { 0 }
        "PSID".toByteArray(Charsets.US_ASCII).copyInto(body)
        return HttpResponse(200, mapOf("Content-Type" to "application/octet-stream"), body)
      }

      return errorResponse(404, "Unknown archive path")
    }

    if (path == "/v1/drives" && request.method == "GET") {
      return jsonResponse(200, buildDrivesPayload())
    }

    val driveMatch = Regex("^/v1/drives/([^/]+):([a-z_]+)$").find(path)
    if (driveMatch != null && (request.method == "PUT" || request.method == "POST")) {
      val driveKey = decode(driveMatch.groupValues[1]).lowercase(Locale.ROOT)
      val action = driveMatch.groupValues[2]
      val drive = state.drives[driveKey] ?: return errorResponse(404, "Drive not found")

      when (action) {
        "mount" -> {
          val image =
                  if (request.method == "PUT") {
                    request.queryParams["image"] ?: return errorResponse(400, "Missing image")
                  } else {
                    request.queryParams["image"] ?: "upload-${System.currentTimeMillis()}"
                  }
          val imageFile = image.substringAfterLast('/')
          val imagePath = image.substringBeforeLast('/', "")
          drive.imageFile = imageFile
          drive.imagePath = if (imagePath.isBlank()) null else imagePath
          return okResponse()
        }
        "reset" -> return okResponse()
        "remove" -> {
          drive.imageFile = null
          drive.imagePath = null
          return okResponse()
        }
        "on" -> {
          drive.enabled = true
          return okResponse()
        }
        "off" -> {
          drive.enabled = false
          return okResponse()
        }
        "load_rom" -> {
          val file =
                  if (request.method == "PUT") {
                    request.queryParams["file"] ?: return errorResponse(400, "Missing file")
                  } else {
                    request.queryParams["file"] ?: "upload-${System.currentTimeMillis()}.rom"
                  }
          drive.rom = file.substringAfterLast('/')
          return okResponse()
        }
        "set_mode" -> {
          val mode = request.queryParams["mode"] ?: return errorResponse(400, "Missing mode")
          drive.type = mode
          drive.rom = resolveDriveRom(driveKey, mode) ?: drive.rom
          return okResponse()
        }
      }
    }

    if (path == "/v1/streams" && request.method == "GET") return listStreams()
    // The app then takes the picture from the stream, which has the colors of its own palette.
    if (path == "/v1/machine:screenshot" && request.method == "GET") return errorResponse(501, "Not available in Demo Mode")

    val streamMatch = Regex("^/v1/streams/([^/]+):(start|stop|start_wifi|stop_wifi)$").find(path)
    if (streamMatch != null && request.method == "PUT") {
      val streamName = streamMatch.groupValues[1]
      when (streamMatch.groupValues[2]) {
        "start" -> {
          val ip = request.queryParams["ip"] ?: return errorResponse(400, "Missing ip")
          streamServer?.start(streamName, ip)
          runningStreams[streamName] = ip
        }
        "stop" -> {
          streamServer?.stop(streamName)
          runningStreams.remove(streamName)
        }
        // The simulated machine is always on Ethernet, so the app has no need of a second way to it.
        "start_wifi" -> return errorResponse(501, "The FPGA has no WiFi stream block")
      }
      return okResponse()
    }

    val fileInfoMatch = Regex("^/v1/files/(.+):info$").find(path)
    if (fileInfoMatch != null && request.method == "GET") {
      val filePath = decode(fileInfoMatch.groupValues[1])
      val payload = JSONObject()
      val fileObj = JSONObject()
      fileObj.put("path", if (filePath.startsWith("/")) filePath else "/$filePath")
      fileObj.put("filename", filePath.substringAfterLast('/'))
      fileObj.put("size", 0)
      val ext = filePath.substringAfterLast('.', "").uppercase(Locale.ROOT)
      fileObj.put("extension", ext)
      payload.put("files", fileObj)
      payload.put("errors", JSONArray())
      return jsonResponse(200, payload)
    }

    val fileCreateMatch = Regex("^/v1/files/(.+):create_(d64|d71|d81|dnp)$").find(path)
    if (fileCreateMatch != null && request.method == "PUT") {
      if (fileCreateMatch.groupValues[2] == "dnp" && !request.queryParams.containsKey("tracks")) {
        return errorResponse(400, "Missing tracks")
      }
      return okResponse()
    }

    return errorResponse(404, "Not found")
  }

  private fun listStreams(): HttpResponse {
    val streams = JSONArray()
    for ((name, ip) in runningStreams.toSortedMap()) {
      streams.put(JSONObject().put("stream", name).put("interface", "ethernet").put("source_ip", "127.0.0.1").put("ip", ip).put("encoding", if (name == "audio") "pcm" else "raw"))
    }
    return jsonResponse(200, JSONObject().put("streams", streams).put("errors", JSONArray()))
  }

  private fun resolveCategories(rawCategory: String): List<String> {
    if (rawCategory.contains("*")) {
      val escaped = Regex.escape(rawCategory).replace("\\*", ".*")
      val regex = Regex("^$escaped$")
      return state.listCategories().filter { regex.matches(it) }
    }
    return if (state.getCategory(rawCategory) != null) listOf(rawCategory) else emptyList()
  }

  private fun resolveDriveRom(driveKey: String, mode: String): String? {
    val category = if (driveKey == "a") "Drive A Settings" else "Drive B Settings"
    val items = state.getCategory(category) ?: return null
    val key =
            when (mode) {
              "1571" -> "ROM for 1571 mode"
              "1581" -> "ROM for 1581 mode"
              else -> "ROM for 1541 mode"
            }
    return items[key]?.value?.toString()
  }

  private fun parseHex(value: String?): Int? {
    if (value.isNullOrBlank()) return null
    val cleaned = value.trim().lowercase(Locale.ROOT).removePrefix("0x").removePrefix("$")
    return cleaned.toIntOrNull(16)
  }

  private fun parseHexBytes(value: String): List<Int>? {
    val cleaned = value.replace("\\s+".toRegex(), "")
    if (cleaned.length % 2 != 0) return null
    val bytes = mutableListOf<Int>()
    for (idx in cleaned.indices step 2) {
      val part = cleaned.substring(idx, idx + 2)
      val parsed = part.toIntOrNull(16) ?: return null
      bytes.add(parsed)
    }
    return bytes
  }

  private fun containsAscii(body: ByteArray, text: String): Boolean =
    String(body, Charsets.ISO_8859_1).contains(text)

  /** The names the firmware lists these under in `/v1/drives`, which differ from the endpoint keys. */
  private fun firmwareDriveName(key: String): String =
    when (key) {
      MockC64UState.SOFT_IEC_DRIVE_KEY -> "IEC Drive"
      MockC64UState.PRINTER_DRIVE_KEY -> "Printer Emulation"
      else -> key
    }

  private fun buildDrivesPayload(): JSONObject {
    val drivesArray = JSONArray()
    state.drives.forEach { (key, drive) ->
      val driveObj = JSONObject()
      val info = JSONObject()
      info.put("enabled", drive.enabled)
      info.put("bus_id", drive.busId)
      info.put("type", drive.type)
      drive.rom?.let { info.put("rom", it) }
      drive.imageFile?.let { info.put("image_file", it) }
      drive.imagePath?.let { info.put("image_path", it) }
      drive.lastError?.let { info.put("last_error", it) }
      if (key == MockC64UState.PRINTER_DRIVE_KEY) {
        info.remove("type")
      }
      drive.partitions?.let { partitions ->
        val array = JSONArray()
        partitions.forEach { partition ->
          val payload = JSONObject()
          payload.put("id", partition.id)
          payload.put("path", partition.path)
          array.put(payload)
        }
        info.put("partitions", array)
      }
      driveObj.put(firmwareDriveName(key), info)
      drivesArray.put(driveObj)
    }
    val payload = JSONObject()
    payload.put("drives", drivesArray)
    payload.put("errors", JSONArray())
    return payload
  }

  private fun buildCategoryPayload(items: Map<String, MockConfigItem>): JSONObject {
    val itemsObj = JSONObject()
    items.forEach { (name, item) -> itemsObj.put(name, buildConfigItem(item)) }
    val categoryObj = JSONObject()
    categoryObj.put("items", itemsObj)
    return categoryObj
  }

  private fun buildConfigItem(item: MockConfigItem): JSONObject {
    val payload = JSONObject()
    payload.put("selected", item.value)
    item.options?.let { payload.put("options", JSONArray(it)) }
    item.details?.let { details ->
      val detailsObj = JSONObject()
      details.min?.let { detailsObj.put("min", it) }
      details.max?.let { detailsObj.put("max", it) }
      details.format?.let { detailsObj.put("format", it) }
      details.presets?.let { detailsObj.put("presets", JSONArray(it)) }
      payload.put("details", detailsObj)
    }
    return payload
  }

  // HARD12-017: `press` adds, `release` removes, `tap` is momentary (never persisted).
  private fun applyMachineInputTransition(held: MutableSet<String>, inputs: JSONArray, transition: String) {
    val names = (0 until inputs.length()).map { inputs.optString(it) }
    when (transition) {
      "press" -> held.addAll(names)
      "release" -> held.removeAll(names.toSet())
      "tap" -> Unit
      else -> Unit
    }
  }

  private fun buildMachineInputStatePayload(): JSONObject {
    val payload = JSONObject()
    val keyboard = JSONObject()
    keyboard.put("inputs", JSONArray(state.machineInputKeyboard.toList()))
    payload.put("keyboard", keyboard)
    val joysticks = JSONArray()
    state.machineInputJoysticks.toSortedMap().forEach { (port, inputs) ->
      val joystick = JSONObject()
      joystick.put("port", port)
      joystick.put("inputs", JSONArray(inputs.toList()))
      joysticks.put(joystick)
    }
    payload.put("joysticks", joysticks)
    payload.put("errors", JSONArray())
    return payload
  }

  private fun okResponse(): HttpResponse {
    val payload = JSONObject()
    payload.put("errors", JSONArray())
    return jsonResponse(200, payload)
  }

  private fun errorResponse(status: Int, message: String): HttpResponse {
    val payload = JSONObject()
    payload.put("errors", JSONArray().put(message))
    return jsonResponse(status, payload)
  }

  private fun jsonResponse(status: Int, payload: JSONObject): HttpResponse {
    val body = payload.toString().toByteArray(StandardCharsets.UTF_8)
    val headers = mapOf("Content-Type" to "application/json")
    return HttpResponse(status, headers, body)
  }

  // The archive's search and presets answer with a bare JSON array, not an envelope
  // (src/lib/archive/client.ts parses both shapes).
  private fun jsonResponse(status: Int, payload: JSONArray): HttpResponse {
    val body = payload.toString().toByteArray(StandardCharsets.UTF_8)
    val headers = mapOf("Content-Type" to "application/json")
    return HttpResponse(status, headers, body)
  }

  private fun writeResponse(output: OutputStream, response: HttpResponse, includeBody: Boolean = true) {
    val statusText =
            when (response.status) {
              200 -> "OK"
              204 -> "No Content"
              400 -> "Bad Request"
              401 -> "Unauthorized"
              404 -> "Not Found"
              413 -> "Payload Too Large"
              else -> "Internal Server Error"
            }
    output.write("HTTP/1.1 ${response.status} $statusText\r\n".toByteArray(StandardCharsets.UTF_8))
    val headers =
            mutableMapOf(
                    "Access-Control-Allow-Origin" to "*",
                    "Access-Control-Allow-Methods" to "GET,HEAD,POST,PUT,OPTIONS",
                    "Access-Control-Allow-Headers" to "Content-Type, X-Password, X-C64U-Host, X-Mock-Token",
                    "Connection" to "close",
            )
    headers.putAll(response.headers)
    headers["Content-Length"] = response.body.size.toString()
    headers.forEach { (name, value) ->
      output.write("$name: $value\r\n".toByteArray(StandardCharsets.UTF_8))
    }
    output.write("\r\n".toByteArray(StandardCharsets.UTF_8))
    if (includeBody) output.write(response.body)
  }
}
