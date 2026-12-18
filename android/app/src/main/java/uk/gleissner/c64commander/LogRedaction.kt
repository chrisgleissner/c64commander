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

  /** A copy of [error] that has the same type name and stack trace and a message without URL details. */
  fun error(error: Throwable): Throwable =
    Exception("${error::class.java.name}: ${text(error.message)}").also { it.stackTrace = error.stackTrace }
}
