/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import java.net.URI

/** Keeps credentials, query strings and secret path parts of URLs out of log lines and error messages. */
internal object LogRedaction {
  private val URL_IN_TEXT = Regex("""[A-Za-z][A-Za-z0-9+.-]*://[^\s"'<>]*[^\s"'<>.,:;)]""")

  /** The scheme, host and port of a URL; the user info, path, query and fragment are dropped. */
  fun url(url: String): String {
    val uri = try { URI(url.trim()) } catch (_: java.net.URISyntaxException) { return "(unreadable URL)" }
    val host = uri.host ?: return "(unreadable URL)"
    val port = if (uri.port >= 0) ":${uri.port}" else ""
    return "${uri.scheme}://$host$port/..."
  }

  fun text(message: String?): String? = message?.let { URL_IN_TEXT.replace(it) { match -> url(match.value) } }

  /**
   * A copy of [error] and of its causes, up to [MAX_CAUSES] deep, that has the same type names and stack traces
   * and messages without URL details.
   */
  fun error(error: Throwable): Exception = copyOf(error, MAX_CAUSES)

  private fun copyOf(error: Throwable, causesLeft: Int): Exception {
    val copy = Exception("${error::class.java.name}: ${text(error.message)}")
    copy.stackTrace = error.stackTrace
    val cause = error.cause
    if (cause != null && cause !== error && causesLeft > 0) copy.initCause(copyOf(cause, causesLeft - 1))
    return copy
  }

  private const val MAX_CAUSES = 8
}
