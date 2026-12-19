/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.apache.commons.net.ftp.FTPClient
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.Socket

class MockFtpServerTest {
  @get:Rule
  val tempFolder = TemporaryFolder()

  @Test
  fun `the server can be instantiated with a valid root`() {
    val rootDir = tempFolder.newFolder("ftp-root")
    val server = MockFtpServer(rootDir, null)
    assertNotNull("Server should not be null", server)
  }

  @Test
  fun serverAcceptsPasswordConfiguration() {
    val rootDir = tempFolder.newFolder("ftp-root2")
    val server = MockFtpServer(rootDir, "secret")
    assertNotNull("Server with password should not be null", server)
  }

  @Test
  fun `FTP login and PWD flow responds`() {
    val rootDir = tempFolder.newFolder("ftp-root3")
    java.io.File(rootDir, "demo.sid").writeText("data")
    val server = MockFtpServer(rootDir, "secret")
    val port = server.start()

    val socket = Socket("127.0.0.1", port)
    val reader = BufferedReader(InputStreamReader(socket.getInputStream()))
    val writer = BufferedWriter(OutputStreamWriter(socket.getOutputStream()))

    assertTrue(reader.readLine().startsWith("220"))
    writer.write("USER user\r\n")
    writer.flush()
    assertTrue(reader.readLine().startsWith("331"))
    writer.write("PASS secret\r\n")
    writer.flush()
    assertTrue(reader.readLine().startsWith("230"))
    writer.write("PWD\r\n")
    writer.flush()
    assertTrue(reader.readLine().startsWith("257"))

    socket.close()
    server.stop()
  }

  @Test
  fun `FTP list uses a passive data connection`() {
    val rootDir = tempFolder.newFolder("ftp-root4")
    java.io.File(rootDir, "demo.sid").writeText("data")
    val server = MockFtpServer(rootDir, null)
    val port = server.start()

    val socket = Socket("127.0.0.1", port)
    val reader = BufferedReader(InputStreamReader(socket.getInputStream()))
    val writer = BufferedWriter(OutputStreamWriter(socket.getOutputStream()))

    reader.readLine()
    writer.write("USER user\r\n")
    writer.flush()
    reader.readLine()
    writer.write("PASS anything\r\n")
    writer.flush()
    reader.readLine()

    writer.write("PASV\r\n")
    writer.flush()
    val pasvResponse = reader.readLine()
    val match = Regex("\\((\\d+),(\\d+),(\\d+),(\\d+),(\\d+),(\\d+)\\)").find(pasvResponse)
    assertNotNull(match)
    val p1 = match!!.groupValues[5].toInt()
    val p2 = match.groupValues[6].toInt()
    val dataPort = p1 * 256 + p2
    val dataSocket = Socket("127.0.0.1", dataPort)

    writer.write("LIST\r\n")
    writer.flush()
    assertTrue(reader.readLine().startsWith("150"))
    val listing = dataSocket.getInputStream().bufferedReader().readText()
    dataSocket.close()
    assertTrue(listing.contains("demo.sid"))
    assertTrue(reader.readLine().startsWith("226"))

    socket.close()
    server.stop()
  }

  @Test
  fun `FTP client commands exercise session branches`() {
    val rootDir = tempFolder.newFolder("ftp-root5")
    val subDir = java.io.File(rootDir, "sub")
    subDir.mkdirs()
    java.io.File(subDir, "demo.sid").writeText("data")

    val server = MockFtpServer(rootDir, "secret")
    val port = server.start()

    val client = FTPClient()
    client.connect("127.0.0.1", port)
    assertTrue(client.login("user", "secret"))
    client.enterLocalPassiveMode()

    assertTrue(client.changeWorkingDirectory("/sub"))
    assertEquals("/sub", client.printWorkingDirectory())
    assertTrue(client.changeToParentDirectory())
    assertEquals("/", client.printWorkingDirectory())

    val list = client.listNames()
    assertNotNull(list)
    assertTrue(list!!.contains("sub"))

    assertTrue(client.changeWorkingDirectory("/sub"))
    val stream = client.retrieveFileStream("demo.sid")
    assertNotNull(stream)
    stream!!.close()
    assertTrue(client.completePendingCommand())

    client.disconnect()
    server.stop()
  }

  @Test
  fun `MKD creates directory and STOR uploads into it`() {
    val rootDir = tempFolder.newFolder("ftp-root-mkd")
    val server = MockFtpServer(rootDir, "secret")
    val port = server.start()

    val client = FTPClient()
    client.connect("127.0.0.1", port)
    assertTrue(client.login("user", "secret"))
    client.enterLocalPassiveMode()
    client.setFileType(org.apache.commons.net.ftp.FTP.BINARY_FILE_TYPE)

    assertTrue("MKD must create a new directory", client.makeDirectory("/palettes"))
    val created = java.io.File(rootDir, "palettes")
    assertTrue("MKD must create the directory on disk", created.isDirectory)

    // MKD on an existing directory fails, and the CWD probe the plugin uses to
    // classify that failure must succeed - this is the "already exists" case
    // that resolves as created=false rather than an error.
    assertFalse("MKD on an existing directory must fail", client.makeDirectory("/palettes"))
    assertTrue("The existing path must still be a directory", client.changeWorkingDirectory("/palettes"))
    assertTrue(client.changeWorkingDirectory("/"))

    val payload = "# VICE palette\n00 00 00\n".toByteArray()
    assertTrue(
            "STOR must upload into the directory just created",
            client.storeFile("/palettes/demo.vpl", payload.inputStream()),
    )

    val uploaded = java.io.File(created, "demo.vpl")
    assertTrue("STOR must write the file to disk", uploaded.isFile)
    assertArrayEquals(payload, uploaded.readBytes())

    // A round trip: the uploaded file lists and reads back byte for byte.
    val names = client.listNames("/palettes")
    assertNotNull(names)
    assertTrue(names!!.any { it.endsWith("demo.vpl") })

    val downloaded = java.io.ByteArrayOutputStream()
    assertTrue(client.retrieveFile("/palettes/demo.vpl", downloaded))
    assertArrayEquals(payload, downloaded.toByteArray())

    client.disconnect()
    server.stop()
  }

  @Test
  fun `MKD fails when the path is an existing file`() {
    val rootDir = tempFolder.newFolder("ftp-root-mkd-file")
    java.io.File(rootDir, "palettes").writeText("not a directory")
    val server = MockFtpServer(rootDir, null)
    val port = server.start()

    val client = FTPClient()
    client.connect("127.0.0.1", port)
    assertTrue(client.login("user", "anything"))
    client.enterLocalPassiveMode()

    assertFalse("MKD must fail when a file already occupies the path", client.makeDirectory("/palettes"))
    // The CWD probe must also fail, so the plugin reports a genuine error
    // instead of treating the clash as "already exists".
    assertFalse("CWD must fail on a path that is a file", client.changeWorkingDirectory("/palettes"))

    client.disconnect()
    server.stop()
  }

  @Test
  fun `path containment rejects sibling directory sharing root prefix`() {
    val root = tempFolder.newFolder("mock-ftp-root")
    // A sibling directory whose name merely starts with the root's name -
    // "mock-ftp-rootX" - must NOT be treated as contained within "mock-ftp-root".
    val sibling = tempFolder.newFolder("mock-ftp-rootX")

    assertFalse(
            "Sibling directory sharing a string prefix with the root must not pass containment (HARD9-071)",
            isPathContainedInRoot(sibling.canonicalFile.path, root.canonicalFile.path),
    )
  }

  @Test
  fun `path containment accepts root itself and genuine children`() {
    val root = tempFolder.newFolder("mock-ftp-root2")
    val child = java.io.File(root, "sub/demo.sid")
    child.parentFile?.mkdirs()
    child.writeText("data")

    assertTrue(isPathContainedInRoot(root.canonicalFile.path, root.canonicalFile.path))
    assertTrue(isPathContainedInRoot(child.canonicalFile.path, root.canonicalFile.path))
  }

  @Test
  fun `a passive data connection times out instead of hanging forever on an unused PASV`() {
    val rootDir = tempFolder.newFolder("ftp-root6")
    java.io.File(rootDir, "demo.sid").writeText("data")
    val server = MockFtpServer(rootDir, null)
    server.dataConnectionAcceptTimeoutMs = 200
    val port = server.start()

    val socket = Socket("127.0.0.1", port)
    val reader = BufferedReader(InputStreamReader(socket.getInputStream()))
    val writer = BufferedWriter(OutputStreamWriter(socket.getOutputStream()))

    reader.readLine()
    writer.write("USER user\r\n")
    writer.flush()
    reader.readLine()
    writer.write("PASS anything\r\n")
    writer.flush()
    reader.readLine()

    writer.write("PASV\r\n")
    writer.flush()
    reader.readLine()

    // Deliberately never connect to the PASV data port, then issue LIST. Without
    // a bounded soTimeout on the passive ServerSocket, accept() blocks forever
    // and the client never receives a "150"/timeout response at all (HARD9-071).
    // This test proves the session terminates within a bounded window instead of
    // hanging - it does not wait out the full production timeout.
    writer.write("LIST\r\n")
    writer.flush()

    socket.soTimeout = 3_000
    try {
      reader.readLine()
    } catch (error: java.net.SocketTimeoutException) {
      fail(
              "Expected the FTP session to eventually close/respond once the data " +
                      "connection accept() times out, not hang past the client's own read timeout",
      )
    }

    socket.close()
    server.stop()
  }

  @Test
  fun `FTP rejects a wrong password when a token is configured`() {
    val rootDir = tempFolder.newFolder("ftp-root-token")
    // A non-blank password (the per-boot token, HARD10-005) requires an exact
    // match — the isNullOrBlank() bypass only applies to the unauthenticated
    // null-password mode used by other tests.
    val server = MockFtpServer(rootDir, "boot-token")
    val port = server.start()

    val socket = Socket("127.0.0.1", port)
    val reader = BufferedReader(InputStreamReader(socket.getInputStream()))
    val writer = BufferedWriter(OutputStreamWriter(socket.getOutputStream()))

    assertTrue(reader.readLine().startsWith("220"))
    writer.write("USER user\r\n")
    writer.flush()
    assertTrue(reader.readLine().startsWith("331"))
    writer.write("PASS wrong\r\n")
    writer.flush()
    assertTrue("Wrong password must be rejected", reader.readLine().startsWith("530"))

    writer.write("PASS boot-token\r\n")
    writer.flush()
    assertTrue("Correct token must log in", reader.readLine().startsWith("230"))

    socket.close()
    server.stop()
  }

  @Test
  fun `an idle command connection is released by the socket read timeout`() {
    val rootDir = tempFolder.newFolder("ftp-root7")
    val server = MockFtpServer(rootDir, null)
    // Without a command-socket read timeout, a client that connects and then
    // sends nothing parks a worker forever on reader.readLine() (HARD10-004 F2).
    server.commandSocketReadTimeoutMs = 200
    val port = server.start()

    val socket = Socket("127.0.0.1", port)
    socket.soTimeout = 3_000
    val reader = BufferedReader(InputStreamReader(socket.getInputStream()))

    assertTrue(reader.readLine().startsWith("220"))
    // Deliberately send no command. The server's read timeout must fire and close
    // the connection (readLine returns null at EOF) within a bounded window rather
    // than hanging past the client's own read timeout.
    val next = reader.readLine()
    assertNull("Expected the server to close the idle command connection", next)

    socket.close()
    server.stop()
  }
}
