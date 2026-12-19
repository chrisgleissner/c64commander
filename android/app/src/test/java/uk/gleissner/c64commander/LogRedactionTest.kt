/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LogRedactionTest {
  @Test
  fun `a URL keeps only scheme, host and port`() {
    assertEquals(
      "https://hvsc.example:8443/...",
      LogRedaction.url("https://user:password@hvsc.example:8443/hvsc/secret-token/file.7z?key=value#frag"),
    )
    assertEquals("http://192.168.1.5/...", LogRedaction.url("http://192.168.1.5/a"))
  }

  @Test
  fun `text that is not a URL is reported as unreadable`() {
    assertEquals("(unreadable URL)", LogRedaction.url("not a url"))
    assertEquals("(unreadable URL)", LogRedaction.url("/relative/only"))
  }

  @Test
  fun `every URL inside a message is reduced and other text stays`() {
    val text = LogRedaction.text("Unable to fetch http://x.example/p/secret?token=1 and https://u:p@y.example/z: refused")

    assertEquals("Unable to fetch http://x.example/... and https://y.example/...: refused", text)
  }

  @Test
  fun `text without a scheme loses its query string, user info and host paths`() {
    assertEquals("GET /v1?... HTTP/1.1", LogRedaction.text("GET /v1?key=SECRET HTTP/1.1"))
    assertEquals("no protocol: a.b/...", LogRedaction.text("no protocol: a.b/c?token=SECRET"))
    assertEquals("failed for ...@host.example", LogRedaction.text("failed for user:SECRET@host.example"))
    assertEquals("refused by hvsc.example:8443/...", LogRedaction.text("refused by hvsc.example:8443/secret/file.7z"))
  }

  @Test
  fun aMissingMessageStaysMissing() {
    assertEquals(null, LogRedaction.text(null))
  }

  @Test
  fun `an error keeps its type and stack trace and loses the URL details of its message`() {
    val original = java.io.FileNotFoundException("http://x.example/p/secret?token=1")

    val clean = LogRedaction.error(original)

    assertEquals("java.io.FileNotFoundException: http://x.example/...", clean.message)
    assertTrue(clean.stackTrace.contentEquals(original.stackTrace))
  }

  @Test
  fun `the causes of an error are kept with their stack traces and without URL details`() {
    val root = java.io.IOException("reset by peer for https://host.example/secret/path?key=1")
    val outer = IllegalStateException("could not fetch https://host.example/other/secret", root)

    val clean = LogRedaction.error(outer)

    val cause = clean.cause
    assertTrue(cause != null)
    assertTrue(cause!!.message!!.startsWith("java.io.IOException: reset by peer for https://host.example/..."))
    assertTrue(!cause.message!!.contains("secret"))
    assertTrue(!clean.message!!.contains("secret"))
    assertEquals(root.stackTrace.toList(), cause.stackTrace.toList())
  }

  @Test
  fun `a cause that points back at its error does not loop the copy`() {
    val error = Exception("loop")
    val other = Exception("other", error)
    error.initCause(other)

    val clean = LogRedaction.error(error)

    assertTrue(generateSequence<Throwable>(clean) { it.cause }.take(100).count() <= 10)
  }
}
