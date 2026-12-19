/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.content.Context
import android.util.Base64
import androidx.test.core.app.ApplicationProvider
import com.getcapacitor.Bridge
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import java.net.SocketTimeoutException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import org.apache.commons.net.ftp.FTPClient
import org.apache.commons.net.ftp.FTPFile
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.mockito.ArgumentMatchers.eq
import org.mockito.Mockito.any
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.inOrder
import org.mockito.Mockito.mock
import org.mockito.Mockito.never
import org.mockito.Mockito.times
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner
import org.robolectric.shadows.ShadowLog

@RunWith(RobolectricTestRunner::class)
class FtpClientPluginTest {
  @get:Rule val tempFolder = TemporaryFolder()

  @Test
  fun `the native executor matches the maximum JS FTP concurrency`() {
    val plugin = FtpClientPlugin()
    val field = FtpClientPlugin::class.java.getDeclaredField("executor")
    field.isAccessible = true
    val executor = field.get(plugin) as ThreadPoolExecutor

    assertEquals(3, executor.maximumPoolSize)
  }

  // HARD25-008: pluginContextOrNull() used to swallow the reason `context` was
  // unavailable with `catch (_: Throwable) { null }` and log nothing, leaving no
  // trace of why the caller's in-app Diagnostics entry never showed up. A plugin
  // with no bridge attached (as every test in this file constructs it) is exactly
  // the case where accessing `context` throws.
  @Test
  fun `pluginContextOrNull logs when the context is unavailable`() {
    val plugin = FtpClientPlugin()
    val method = FtpClientPlugin::class.java.getDeclaredMethod("pluginContextOrNull")
    method.isAccessible = true

    ShadowLog.clear()
    val result = method.invoke(plugin) as Context?

    assertEquals(null, result)
    val logs = ShadowLog.getLogsForTag("FtpClientPlugin")
    assertTrue(logs.any { it.msg?.contains("Plugin context unavailable") == true })
  }

  @Test
  fun listDirectoryRejectsMissingHost() {
    val plugin = FtpClientPlugin()
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn(null)
    val latch = CountDownLatch(1)
    doAnswer {
              latch.countDown()
              null
            }
            .`when`(call)
            .reject("host is required")

    plugin.listDirectory(call)

    assertTrue(latch.await(2, TimeUnit.SECONDS))
  }

  @Test
  fun readFileRejectsMissingHost() {
    val plugin = FtpClientPlugin()
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn(null)
    val latch = CountDownLatch(1)
    doAnswer {
              latch.countDown()
              null
            }
            .`when`(call)
            .reject("host is required")

    plugin.readFile(call)

    assertTrue(latch.await(2, TimeUnit.SECONDS))
  }

  @Test
  fun readFileRejectsMissingPath() {
    val plugin = FtpClientPlugin()
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn(null)
    val latch = CountDownLatch(1)
    doAnswer {
              latch.countDown()
              null
            }
            .`when`(call)
            .reject("path is required")

    plugin.readFile(call)

    assertTrue(latch.await(2, TimeUnit.SECONDS))
  }

  @Test
  fun writeFileRejectsMissingPath() {
    val plugin = FtpClientPlugin()
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn(null)
    val latch = CountDownLatch(1)
    doAnswer {
              latch.countDown()
              null
            }
            .`when`(call)
            .reject("path is required")

    plugin.writeFile(call)

    assertTrue(latch.await(2, TimeUnit.SECONDS))
  }

  @Test
  fun writeFileRejectsMissingData() {
    val plugin = FtpClientPlugin()
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/Temp/demo.reu")
    `when`(call.getString("data")).thenReturn(null)
    val latch = CountDownLatch(1)
    doAnswer {
              latch.countDown()
              null
            }
            .`when`(call)
            .reject("data is required")

    plugin.writeFile(call)

    assertTrue(latch.await(2, TimeUnit.SECONDS))
  }

  @Test
  fun `readFile hit by an error still rejects the call`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }
    `when`(ftpClient.login("user", "")).thenReturn(true)
    `when`(ftpClient.retrieveFileStream("/big.dnp")).thenThrow(OutOfMemoryError("heap exhausted"))
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/big.dnp")

    plugin.readFile(call)

    verify(call).reject(org.mockito.ArgumentMatchers.contains("OutOfMemoryError"))
  }

  @Test
  fun `writeFile hit by an error still rejects the call`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }
    `when`(ftpClient.login("user", "")).thenReturn(true)
    `when`(ftpClient.storeFile(any<String>(), any<java.io.InputStream>())).thenThrow(OutOfMemoryError("heap exhausted"))
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/Temp/demo.reu")
    `when`(call.getString("data")).thenReturn(Base64.encodeToString(ByteArray(8), Base64.NO_WRAP))

    plugin.writeFile(call)

    verify(call).reject(org.mockito.ArgumentMatchers.contains("OutOfMemoryError"))
  }

  @Test
  fun `writeFile rejects a payload above the cap before connecting`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    plugin.maxWriteFileBytes = 100L
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/Temp/demo.reu")
    `when`(call.getString("data")).thenReturn(Base64.encodeToString(ByteArray(200), Base64.NO_WRAP))

    plugin.writeFile(call)

    verify(call).reject(org.mockito.ArgumentMatchers.contains("maximum writable size"))
    verify(ftpClient, never()).connect(any<String>(), org.mockito.ArgumentMatchers.anyInt())
  }

  @Test
  fun `writeFile accepts a padded payload that decodes to exactly the cap`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    plugin.maxWriteFileBytes = 100L
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/Temp/demo.reu")
    `when`(call.getString("data")).thenReturn(Base64.encodeToString(ByteArray(100), Base64.NO_WRAP))

    plugin.writeFile(call)

    verify(call, never()).reject(org.mockito.ArgumentMatchers.contains("maximum writable size"))
    verify(ftpClient).connect(any<String>(), org.mockito.ArgumentMatchers.anyInt())
  }

  @Test
  fun listDirectoryRejectsBlankHost() {
    val plugin = FtpClientPlugin()
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("   ")
    val latch = CountDownLatch(1)
    doAnswer {
              latch.countDown()
              null
            }
            .`when`(call)
            .reject("host is required")

    plugin.listDirectory(call)

    assertTrue(latch.await(2, TimeUnit.SECONDS))
  }

  @Test
  fun listDirectoryRejectsOnLoginFailure() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "wrong")).thenReturn(false)
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("wrong")

    plugin.listDirectory(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    verify(call).reject("FTP login failed")
  }

  @Test
  fun `listDirectory rejects on an exception and covers defaults`() {
    val plugin = FtpClientPlugin()
    val call = mock(PluginCall::class.java)

    `when`(call.getString("host")).thenReturn("127.0.0.1")

    // Force default branches:
    // port -> 21, username -> "user", password -> "", path -> "/"
    `when`(call.getInt("port")).thenReturn(null)
    `when`(call.getString("username")).thenReturn(null)
    `when`(call.getString("password")).thenReturn(null)
    `when`(call.getString("path")).thenReturn(null)

    val latch = CountDownLatch(1)
    doAnswer {
              latch.countDown()
              null
            }
            .`when`(call)
            .reject(any(String::class.java), any(Exception::class.java))

    ShadowLog.clear()
    plugin.listDirectory(call)

    assertTrue(latch.await(10, TimeUnit.SECONDS))
    val logs = ShadowLog.getLogsForTag("FtpClientPlugin")
    assertTrue(logs.any { it.msg?.contains("FTP listDirectory failed") == true })
  }

  @Test
  fun listDirectoryReturnsEntries() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    val demo =
            FTPFile().apply {
              name = "demo.sid"
              size = 3
            }
    val docs =
            FTPFile().apply {
              name = "docs"
              type = FTPFile.DIRECTORY_TYPE
            }
    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.listFiles("/")).thenReturn(arrayOf(demo, docs))
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/")

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    plugin.listDirectory(call)
    verify(ftpClient).connect("127.0.0.1", 21)

    val entries = resolved?.getJSONArray("entries")
    assertNotNull(entries)
    val names = buildList {
      for (idx in 0 until (entries?.length() ?: 0)) {
        add(entries?.getJSONObject(idx)?.getString("name"))
      }
    }
    assertTrue(names.contains("demo.sid"))
    assertTrue(names.contains("docs"))
  }

  private fun refusedListingLogs(refusalExpected: Boolean): List<ShadowLog.LogItem> {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }
    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.isConnected).thenReturn(true)
    `when`(ftpClient.listFiles("/SD/SD")).thenReturn(emptyArray())
    `when`(ftpClient.replyCode).thenReturn(451)
    `when`(ftpClient.replyString).thenReturn("451 Requested action aborted\r\n")

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/SD/SD")
    `when`(call.getBoolean("refusalExpected", false)).thenReturn(refusalExpected)

    ShadowLog.clear()
    plugin.listDirectory(call)

    verify(call)
            .reject(
                    eq("FTP LIST /SD/SD refused (451): 451 Requested action aborted"),
                    eq("FTP_REPLY_451"),
                    any(Exception::class.java)
            )
    return ShadowLog.getLogsForTag("FtpClientPlugin")
  }

  @Test
  fun `listDirectory logs the refusal a readability check expects as information not an error`() {
    val logs = refusedListingLogs(refusalExpected = true)

    assertTrue(logs.none { it.msg?.contains("FTP listDirectory failed") == true })
    assertTrue(logs.any { it.type == android.util.Log.INFO && it.msg?.contains("readability check expected") == true })
  }

  @Test
  fun `listDirectory still logs an unexpected refusal as an error`() {
    val logs = refusedListingLogs(refusalExpected = false)

    assertTrue(logs.any { it.type == android.util.Log.ERROR && it.msg?.contains("FTP listDirectory failed") == true })
  }

  @Test
  fun `listDirectory does not cascade to MLSD or NLST on timeout`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.isConnected).thenReturn(true)
    // A timeout on LIST means the firmware FTP data channel is buckling. The plugin
    // must fail fast and NOT open further MLSD/NLST PASV connections (those would
    // also time out and triple the connection churn that wedges the c64u firmware —
    // 1541ultimate issue #364).
    `when`(ftpClient.listFiles("/")).thenThrow(SocketTimeoutException("Read timed out"))

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/")

    val latch = CountDownLatch(1)
    doAnswer {
              latch.countDown()
              null
            }
            .`when`(call)
            .reject(any(String::class.java), any(Exception::class.java))

    plugin.listDirectory(call)

    assertTrue(latch.await(10, TimeUnit.SECONDS))
    verify(ftpClient, never()).mlistDir(any(String::class.java))
    verify(ftpClient, never()).listNames(any(String::class.java))
  }

  @Test
  fun `listDirectoryRecursive walks a tree on one connection`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    val music =
            FTPFile().apply {
              name = "music"
              type = FTPFile.DIRECTORY_TYPE
            }
    val rootSid = FTPFile().apply { name = "root.sid" }
    val childSid = FTPFile().apply { name = "song.sid" }
    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.listFiles("/")).thenReturn(arrayOf(music, rootSid))
    `when`(ftpClient.listFiles("/music")).thenReturn(arrayOf(childSid))
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/")
    `when`(call.getInt("maxDepth")).thenReturn(8)
    `when`(call.getInt("maxEntries")).thenReturn(5000)

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    plugin.listDirectoryRecursive(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    verify(ftpClient).disconnect()
    val entries = resolved?.getJSONArray("entries")
    assertEquals(2, entries?.length())
    val paths = buildList {
      for (idx in 0 until (entries?.length() ?: 0)) {
        add(entries?.getJSONObject(idx)?.getString("path"))
      }
    }
    assertTrue(paths.contains("/root.sid"))
    assertTrue(paths.contains("/music/song.sid"))
  }

  @Test
  fun `listDirectoryRecursive reports caps as partial failures`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    val folder =
            FTPFile().apply {
              name = "folder"
              type = FTPFile.DIRECTORY_TYPE
            }
    val rootSid = FTPFile().apply { name = "root.sid" }
    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.listFiles("/")).thenReturn(arrayOf(folder, rootSid))
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/")
    `when`(call.getInt("maxDepth")).thenReturn(0)
    `when`(call.getInt("maxEntries")).thenReturn(1)

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    plugin.listDirectoryRecursive(call)

    val failures = resolved?.getJSONArray("partialFailures")
    assertNotNull(failures)
    val messages = buildList {
      for (idx in 0 until (failures?.length() ?: 0)) {
        add(failures?.getJSONObject(idx)?.getString("message"))
      }
    }
    assertTrue(messages.any { it?.contains("max depth 0") == true })
    assertTrue(messages.any { it?.contains("stopped after 1 entries") == true })
  }

  @Test
  fun `listDirectoryRecursive reports timed out on a data channel timeout`() {
    // Regression (HARD9-078): the response field was "timed_out" (snake_case)
    // while the JS side reads/declares nothing but camelCase fields, so this
    // "the walk aborted early" signal was never actually surfaced anywhere.
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.listFiles("/")).thenThrow(SocketTimeoutException("data channel timed out"))
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/")
    `when`(call.getInt("maxDepth")).thenReturn(8)
    `when`(call.getInt("maxEntries")).thenReturn(5000)

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    plugin.listDirectoryRecursive(call)

    assertEquals(true, resolved?.getBoolean("timedOut"))
    val failures = resolved?.getJSONArray("partialFailures")
    assertNotNull(failures)
    assertEquals(1, failures?.length())
  }

  @Test
  fun `listDirectoryRecursive reports a folder as failed when LIST, MLSD and NLST all fail`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    val folder =
            FTPFile().apply {
              name = "folder"
              type = FTPFile.DIRECTORY_TYPE
            }
    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.listFiles("/")).thenReturn(arrayOf(folder))
    `when`(ftpClient.listFiles("/folder")).thenThrow(java.io.IOException("Network is unreachable"))
    `when`(ftpClient.mlistDir("/folder")).thenThrow(java.io.IOException("Network is unreachable"))
    `when`(ftpClient.listNames("/folder")).thenThrow(java.io.IOException("Network is unreachable"))
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/")
    `when`(call.getInt("maxDepth")).thenReturn(8)
    `when`(call.getInt("maxEntries")).thenReturn(5000)

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    plugin.listDirectoryRecursive(call)

    val failures = resolved?.getJSONArray("partialFailures")
    assertNotNull(failures)
    assertEquals(1, failures?.length())
    assertEquals("/folder", failures?.getJSONObject(0)?.getString("path"))
  }

  @Test
  fun `listDirectoryRecursive stops at the first lost connection`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    val folders =
            listOf("one", "two", "three").map { folderName ->
              FTPFile().apply {
                name = folderName
                type = FTPFile.DIRECTORY_TYPE
              }
            }
    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.listFiles("/")).thenReturn(folders.toTypedArray())
    `when`(ftpClient.listFiles(any(String::class.java))).thenAnswer { invocation ->
      if (invocation.getArgument<String>(0) == "/") folders.toTypedArray()
      else throw java.net.SocketException("Network is unreachable")
    }
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/")
    `when`(call.getInt("maxDepth")).thenReturn(8)
    `when`(call.getInt("maxEntries")).thenReturn(5000)

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    plugin.listDirectoryRecursive(call)

    assertEquals(true, resolved?.getBoolean("timedOut"))
    assertEquals(1, resolved?.getJSONArray("partialFailures")?.length())
    verify(ftpClient, never()).listFiles("/two")
    verify(ftpClient, never()).listFiles("/three")
  }

  private fun recursiveListingWhere(
          folderNames: List<String>,
          failures: Map<String, Exception>,
  ): Pair<JSObject?, FTPClient> {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }
    val folders =
            folderNames.map { folderName ->
              FTPFile().apply {
                name = folderName
                type = FTPFile.DIRECTORY_TYPE
              }
            }
    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.listFiles(any(String::class.java))).thenAnswer { invocation ->
      val path = invocation.getArgument<String>(0)
      if (path == "/") folders.toTypedArray()
      else failures[path.removePrefix("/")]?.let { throw it } ?: emptyArray<FTPFile>()
    }
    `when`(ftpClient.mlistDir(any(String::class.java))).thenReturn(emptyArray())
    `when`(ftpClient.listNames(any(String::class.java))).thenReturn(null)
    `when`(ftpClient.isConnected).thenReturn(true)
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/")
    `when`(call.getInt("maxDepth")).thenReturn(8)
    `when`(call.getInt("maxEntries")).thenReturn(5000)
    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())
    plugin.listDirectoryRecursive(call)
    return Pair(resolved, ftpClient)
  }

  private fun refused() = java.net.ConnectException("Connection refused")

  @Test
  fun `listDirectoryRecursive keeps walking after one refused connection`() {
    val (resolved, ftpClient) = recursiveListingWhere(listOf("one", "two"), mapOf("one" to refused()))

    assertEquals(false, resolved?.getBoolean("timedOut"))
    verify(ftpClient).listFiles("/two")
    verify(ftpClient, never()).mlistDir("/one")
  }

  @Test
  fun `listDirectoryRecursive stops after two refused folders in a row`() {
    val (resolved, ftpClient) =
            recursiveListingWhere(
                    listOf("one", "two", "three"),
                    mapOf("one" to refused(), "two" to refused()),
            )

    assertEquals(false, resolved?.getBoolean("timedOut"))
    assertEquals(true, resolved?.getBoolean("refused"))
    verify(ftpClient, never()).listFiles("/three")
  }

  @Test
  fun `listDirectoryRecursive does not take a folder named timeout for a timeout`() {
    val (resolved, ftpClient) =
            recursiveListingWhere(
                    listOf("Timeout", "two"),
                    mapOf("Timeout" to FtpListRefusedException("/Timeout", 550, "no such folder")),
            )

    assertEquals(false, resolved?.getBoolean("timedOut"))
    verify(ftpClient).listFiles("/two")
  }

  @Test
  fun `listDirectoryRecursive counts only refusals that follow each other`() {
    val (resolved, ftpClient) =
            recursiveListingWhere(
                    listOf("one", "two", "three"),
                    mapOf("one" to refused(), "three" to refused()),
            )

    assertEquals(false, resolved?.getBoolean("timedOut"))
    verify(ftpClient).listFiles("/three")
  }

  @Test
  fun `listDirectoryRecursive stops when the control connection is closed`() {
    val (resolved, ftpClient) =
            recursiveListingWhere(
                    listOf("one", "two"),
                    mapOf("one" to org.apache.commons.net.ftp.FTPConnectionClosedException("Connection closed")),
            )

    assertEquals(true, resolved?.getBoolean("timedOut"))
    verify(ftpClient, never()).listFiles("/two")
    verify(ftpClient, never()).mlistDir("/one")
  }

  @Test
  fun `listDirectoryRecursive stops on an IO error that only says timed out`() {
    val (resolved, ftpClient) =
            recursiveListingWhere(listOf("one", "two"), mapOf("one" to java.io.IOException("Read timed out")))

    assertEquals(true, resolved?.getBoolean("timedOut"))
    verify(ftpClient, never()).listFiles("/two")
  }

  @Test
  fun listDirectorySkipsDotEntries() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    val dot = FTPFile().apply { name = "." }
    val dotdot = FTPFile().apply { name = ".." }
    val file = FTPFile().apply { name = "file.txt" }
    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.listFiles("/")).thenReturn(arrayOf(dot, dotdot, file))
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/")

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    plugin.listDirectory(call)
    verify(ftpClient).connect("127.0.0.1", 21)

    val entries = resolved?.getJSONArray("entries")
    val names = buildList {
      for (idx in 0 until (entries?.length() ?: 0)) {
        add(entries?.getJSONObject(idx)?.getString("name"))
      }
    }
    assertTrue(names.none { it == "." || it == ".." })
  }

  @Test
  fun readFileReturnsPayloadMetadata() {
    val payload = "HELLO"
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.retrieveFileStream(eq("/songlengths.md5")))
            .thenReturn(java.io.ByteArrayInputStream(payload.toByteArray(Charsets.UTF_8)))
    `when`(ftpClient.completePendingCommand()).thenReturn(true)
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/songlengths.md5")

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    plugin.readFile(call)
    verify(ftpClient).connect("127.0.0.1", 21)

    assertNotNull(resolved)
    val encoded = resolved?.optString("data", "") ?: ""
    if (encoded.isNotEmpty()) {
      val decoded = String(Base64.decode(encoded, Base64.DEFAULT), Charsets.UTF_8)
      assertEquals(payload, decoded)
    }
    val sizeValue = resolved?.optInt("sizeBytes", -1) ?: -1
    assertEquals(payload.toByteArray().size, sizeValue)
  }

  @Test
  fun `readFile rejects a declared oversize before connecting`() {
    // HARD9-044: a caller-declared totalBytes above the cap is rejected before
    // ever opening a connection, avoiding a wasted connect+login round trip.
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    plugin.maxReadFileBytes = 100L
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/big.dnp")
    `when`(call.getInt("totalBytes")).thenReturn(200)

    var rejectedMessage: String? = null
    doAnswer { invocation ->
              rejectedMessage = invocation.getArgument(0) as String?
              null
            }
            .`when`(call)
            .reject(any<String>())

    plugin.readFile(call)

    assertNotNull(rejectedMessage)
    assertTrue(rejectedMessage!!.contains("maximum readable size"))
    verify(ftpClient, never()).connect(any<String>(), org.mockito.ArgumentMatchers.anyInt())
  }

  @Test
  fun `readFile rejects when actual transfer exceeds size cap without declared total bytes`() {
    // HARD9-044: the incremental guard must catch an oversized transfer even
    // when totalBytes was never supplied (or under-declared) by the caller -
    // it can't rely solely on a possibly-absent/wrong upfront size hint.
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    plugin.maxReadFileBytes = 10L
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }
    val payload = "THIS PAYLOAD IS DEFINITELY MORE THAN TEN BYTES LONG"

    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.retrieveFileStream(eq("/big.dnp")))
            .thenReturn(java.io.ByteArrayInputStream(payload.toByteArray(Charsets.UTF_8)))
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/big.dnp")

    var rejectedMessage: String? = null
    doAnswer { invocation ->
              rejectedMessage = invocation.getArgument(0) as String?
              null
            }
            .`when`(call)
            .reject(any(String::class.java), any(Exception::class.java))

    plugin.readFile(call)

    assertNotNull(rejectedMessage)
    assertTrue(rejectedMessage!!.contains("maximum readable size"))
  }

  @Test
  fun `cancelRead after completion does not spuriously abort a reused request ID`() {
    // Regression (HARD9-073): a cancelRead() arriving after readFile()
    // already finished (routine when it races natural completion on
    // navigate-away) used to re-add the requestId to cancelledReads with
    // nothing left to ever remove it - so a later read reusing that same
    // requestId (the JS-side counter resets on WebView reload while this
    // plugin instance survives) instantly and spuriously rejected.
    val payload = "HELLO"
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.retrieveFileStream(eq("/songlengths.md5")))
            .thenReturn(java.io.ByteArrayInputStream(payload.toByteArray(Charsets.UTF_8)))
    `when`(ftpClient.completePendingCommand()).thenReturn(true)
    `when`(ftpClient.isConnected).thenReturn(true)

    val readCall = mock(PluginCall::class.java)
    `when`(readCall.getString("host")).thenReturn("127.0.0.1")
    `when`(readCall.getInt("port")).thenReturn(21)
    `when`(readCall.getString("username")).thenReturn("user")
    `when`(readCall.getString("password")).thenReturn("secret")
    `when`(readCall.getString("path")).thenReturn("/songlengths.md5")
    `when`(readCall.getString("requestId")).thenReturn("ftp-read-reused")

    // First read completes fully before any cancel arrives.
    plugin.readFile(readCall)
    verify(readCall).resolve(any())

    // A cancelRead for the same id arrives late, after completion.
    val cancelCall = mock(PluginCall::class.java)
    `when`(cancelCall.getString("requestId")).thenReturn("ftp-read-reused")
    plugin.cancelRead(cancelCall)
    verify(cancelCall).resolve()

    // The id is reused for a brand-new read; it must not be spuriously
    // rejected by the stale late-cancel mark.
    val reusedCall = mock(PluginCall::class.java)
    `when`(reusedCall.getString("host")).thenReturn("127.0.0.1")
    `when`(reusedCall.getInt("port")).thenReturn(21)
    `when`(reusedCall.getString("username")).thenReturn("user")
    `when`(reusedCall.getString("password")).thenReturn("secret")
    `when`(reusedCall.getString("path")).thenReturn("/songlengths.md5")
    `when`(reusedCall.getString("requestId")).thenReturn("ftp-read-reused")

    plugin.readFile(reusedCall)

    verify(reusedCall).resolve(any())
    verify(reusedCall, never()).reject(eq("FTP read aborted"))
  }

  @Test
  fun readFileRejectsOnLoginFailure() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "wrong")).thenReturn(false)
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("wrong")
    `when`(call.getString("path")).thenReturn("/demo.sid")

    plugin.readFile(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    verify(call).reject("FTP login failed")
  }

  @Test
  fun `listDirectory uses the trace context on an exception`() {
    val plugin = FtpClientPlugin()
    val context = ApplicationProvider.getApplicationContext<Context>()
    val bridge = mock(Bridge::class.java)
    `when`(bridge.context).thenReturn(context)
    val field = Plugin::class.java.getDeclaredField("bridge")
    field.isAccessible = true
    field.set(plugin, bridge)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(2)
    val traceContext = JSObject()
    traceContext.put("correlationId", "corr-ftp")
    traceContext.put("trackInstanceId", 99)
    traceContext.put("playlistItemId", "pl-9")
    traceContext.put("sourceKind", "hvsc")
    traceContext.put("localAccessMode", "ftp")
    traceContext.put("lifecycleState", "playing")
    `when`(call.getObject("traceContext")).thenReturn(traceContext)

    val latch = CountDownLatch(1)
    doAnswer {
              latch.countDown()
              null
            }
            .`when`(call)
            .reject(any(String::class.java), any(Exception::class.java))

    plugin.listDirectory(call)
    assertTrue(latch.await(10, TimeUnit.SECONDS))
  }

  @Test
  fun `listDirectory handles a null name and a disconnect failure`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    val nullNamed = FTPFile().apply { name = null }
    val valid =
            FTPFile().apply {
              name = "valid.sid"
              size = 123
            }
    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.listFiles("/")).thenReturn(arrayOf(nullNamed, valid))
    `when`(ftpClient.isConnected).thenReturn(true)
    doAnswer { throw RuntimeException("disconnect failed") }.`when`(ftpClient).disconnect()

    val context = ApplicationProvider.getApplicationContext<Context>()
    val bridge = mock(Bridge::class.java)
    `when`(bridge.context).thenReturn(context)
    val bridgeField = Plugin::class.java.getDeclaredField("bridge")
    bridgeField.isAccessible = true
    bridgeField.set(plugin, bridge)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/")

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    plugin.listDirectory(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    val entries = resolved?.getJSONArray("entries")
    assertEquals(1, entries?.length())
    assertEquals("valid.sid", entries?.getJSONObject(0)?.getString("name"))
  }

  @Test
  fun `readFile uses defaults and rejects when the read fails`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "")).thenReturn(true)
    `when`(ftpClient.retrieveFileStream(eq("/missing.sid"))).thenReturn(null)
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/missing.sid")
    `when`(call.getInt("port")).thenReturn(null)
    `when`(call.getString("username")).thenReturn(null)
    `when`(call.getString("password")).thenReturn(null)

    plugin.readFile(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    verify(ftpClient).login("user", "")
    verify(call).reject("FTP file read failed")
  }

  @Test
  fun `writeFile stores the payload and returns the size`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    doAnswer { invocation ->
              val input = invocation.getArgument<java.io.InputStream>(1)
              val stored = input.readBytes().toString(Charsets.UTF_8)
              assertEquals("ABCD", stored)
              true
            }
            .`when`(ftpClient)
            .storeFile(eq("/Temp/demo.reu"), any())
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/Temp/demo.reu")
    `when`(call.getString("data")).thenReturn("QUJDRA==")

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    plugin.writeFile(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    assertEquals(4, resolved?.optInt("sizeBytes", -1))
  }

  @Test
  fun writeFileRejectsOnLoginFailure() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "wrong")).thenReturn(false)
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("wrong")
    `when`(call.getString("path")).thenReturn("/Temp/demo.reu")
    `when`(call.getString("data")).thenReturn("QUJDRA==")

    plugin.writeFile(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    verify(call).reject("FTP login failed")
  }

  @Test
  fun `writeFile uses defaults and rejects when the store fails`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "")).thenReturn(true)
    `when`(ftpClient.storeFile(eq("/Temp/missing.reu"), any())).thenReturn(false)
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/Temp/missing.reu")
    `when`(call.getString("data")).thenReturn("QQ==")
    `when`(call.getInt("port")).thenReturn(null)
    `when`(call.getString("username")).thenReturn(null)
    `when`(call.getString("password")).thenReturn(null)

    plugin.writeFile(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    verify(ftpClient).login("user", "")
    verify(call).reject("FTP file write failed")
  }

  @Test
  fun `writeFile rejects with a normalized timeout message`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    doAnswer { throw SocketTimeoutException("write timed out") }
            .`when`(ftpClient)
            .connect("127.0.0.1", 21)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/Temp/demo.reu")
    `when`(call.getString("data")).thenReturn("QQ==")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getInt("timeoutMs")).thenReturn(2500)

    var rejectedMessage: String? = null
    doAnswer { invocation ->
              rejectedMessage = invocation.getArgument(0)
              null
            }
            .`when`(call)
            .reject(any(String::class.java))
    doAnswer { invocation ->
              rejectedMessage = invocation.getArgument(0)
              null
            }
            .`when`(call)
            .reject(any(String::class.java), any(Exception::class.java))

    plugin.writeFile(call)

    assertTrue((rejectedMessage ?: "").startsWith("FTP writeFile timed out after "))
  }

  @Test
  fun makeDirectoryRejectsMissingHost() {
    val plugin = FtpClientPlugin()
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn(null)
    val latch = CountDownLatch(1)
    doAnswer {
              latch.countDown()
              null
            }
            .`when`(call)
            .reject("host is required")

    plugin.makeDirectory(call)

    assertTrue(latch.await(2, TimeUnit.SECONDS))
  }

  @Test
  fun makeDirectoryRejectsMissingPath() {
    val plugin = FtpClientPlugin()
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn(null)
    val latch = CountDownLatch(1)
    doAnswer {
              latch.countDown()
              null
            }
            .`when`(call)
            .reject("path is required")

    plugin.makeDirectory(call)

    assertTrue(latch.await(2, TimeUnit.SECONDS))
  }

  @Test
  fun `makeDirectory resolves created when the server creates it`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.makeDirectory("/Temp/palettes")).thenReturn(true)
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/Temp/palettes")

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    plugin.makeDirectory(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    verify(ftpClient).enterLocalPassiveMode()
    assertTrue("Expected created=true", resolved?.optBoolean("created", false) == true)
    // The directory was created outright, so no CWD probe is needed.
    verify(ftpClient, never()).changeWorkingDirectory(any(String::class.java))
  }

  @Test
  fun `makeDirectory resolves not created when the directory already exists`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "")).thenReturn(true)
    // MKD fails because the directory is already there. The caller only cares
    // that the directory exists afterwards, so this must resolve rather than
    // reject.
    `when`(ftpClient.makeDirectory("/Temp/palettes")).thenReturn(false)
    `when`(ftpClient.replyString).thenReturn("550 Directory already exists\r\n")
    `when`(ftpClient.changeWorkingDirectory("/Temp/palettes")).thenReturn(true)
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/Temp/palettes")
    `when`(call.getInt("port")).thenReturn(null)
    `when`(call.getString("username")).thenReturn(null)
    `when`(call.getString("password")).thenReturn(null)

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    plugin.makeDirectory(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    verify(ftpClient).changeWorkingDirectory("/Temp/palettes")
    assertNotNull("Expected an existing directory to resolve, not reject", resolved)
    assertTrue("Expected created=false", resolved?.optBoolean("created", true) == false)
    verify(call, never()).reject(any(String::class.java))
  }

  @Test
  fun `makeDirectory rejects with the server reply when the path is an existing file`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "")).thenReturn(true)
    `when`(ftpClient.makeDirectory("/Temp/palettes")).thenReturn(false)
    `when`(ftpClient.replyString).thenReturn("550 File already exists\r\n")
    // The path exists but is a FILE, so the CWD probe fails - a genuine failure.
    `when`(ftpClient.changeWorkingDirectory("/Temp/palettes")).thenReturn(false)
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/Temp/palettes")

    plugin.makeDirectory(call)

    verify(call).reject("550 File already exists")
    verify(call, never()).resolve(any())
  }

  @Test
  fun makeDirectoryRejectsOnLoginFailure() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "wrong")).thenReturn(false)
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("wrong")
    `when`(call.getString("path")).thenReturn("/Temp/palettes")

    plugin.makeDirectory(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    verify(call).reject("FTP login failed")
    verify(ftpClient, never()).makeDirectory(any(String::class.java))
  }

  @Test
  fun `makeDirectory rejects with a normalized timeout message`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    doAnswer { throw SocketTimeoutException("connect timed out") }
            .`when`(ftpClient)
            .connect("127.0.0.1", 21)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/Temp/palettes")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getInt("timeoutMs")).thenReturn(2500)

    var rejectedMessage: String? = null
    doAnswer { invocation ->
              rejectedMessage = invocation.getArgument(0)
              null
            }
            .`when`(call)
            .reject(any(String::class.java))
    doAnswer { invocation ->
              rejectedMessage = invocation.getArgument(0)
              null
            }
            .`when`(call)
            .reject(any(String::class.java), any(Exception::class.java))

    plugin.makeDirectory(call)

    assertTrue((rejectedMessage ?: "").startsWith("FTP makeDirectory timed out after "))
  }

  @Test
  fun `readFile covers the trace and disconnect warning on an exception`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    doAnswer { throw RuntimeException("connect failed") }
            .`when`(ftpClient)
            .connect(any(String::class.java), any(Int::class.java))
    `when`(ftpClient.isConnected).thenReturn(true)
    doAnswer { throw RuntimeException("disconnect failed") }.`when`(ftpClient).disconnect()

    val context = ApplicationProvider.getApplicationContext<Context>()
    val bridge = mock(Bridge::class.java)
    `when`(bridge.context).thenReturn(context)
    val bridgeField = Plugin::class.java.getDeclaredField("bridge")
    bridgeField.isAccessible = true
    bridgeField.set(plugin, bridge)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/x")
    val traceContext = JSObject()
    traceContext.put("correlationId", "corr-read")
    traceContext.put("trackInstanceId", 123)
    traceContext.put("playlistItemId", "p-22")
    traceContext.put("sourceKind", "hvsc")
    traceContext.put("localAccessMode", "ftp")
    traceContext.put("lifecycleState", "stopped")
    `when`(call.getObject("traceContext")).thenReturn(traceContext)

    plugin.readFile(call)

    verify(call).reject(any(String::class.java), any(Exception::class.java))
  }

  @Test
  fun listDirectoryAppliesConfiguredTimeouts() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.listFiles("/")).thenReturn(emptyArray())

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getInt("timeoutMs")).thenReturn(4321)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/")

    plugin.listDirectory(call)

    val ordered = inOrder(ftpClient)
    ordered.verify(ftpClient).setConnectTimeout(1500)
    ordered.verify(ftpClient).setDefaultTimeout(1500)
    ordered.verify(ftpClient).connect("127.0.0.1", 21)
    ordered.verify(ftpClient).setSoTimeout(4321)
  }

  @Test
  fun `listDirectory enables UTF-8 autodetection before connecting`() {
    // Regression (HARD9-070): commons-net defaults to ISO-8859-1 on the
    // control channel with no UTF-8 autodetection - a USB stick with
    // non-ASCII filenames lists as mojibake and a subsequent RETR of the
    // re-encoded name 550s. autodetectUTF8 must be set before connect().
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.listFiles("/")).thenReturn(emptyArray())

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/")

    plugin.listDirectory(call)

    val ordered = inOrder(ftpClient)
    ordered.verify(ftpClient).setAutodetectUTF8(true)
    ordered.verify(ftpClient).connect("127.0.0.1", 21)
  }

  @Test
  fun `listDirectory applies configured connect timeout separately from transfer timeout`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "secret")).thenReturn(true)
    `when`(ftpClient.listFiles("/")).thenReturn(emptyArray())

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getInt("connectTimeoutMs")).thenReturn(1200)
    `when`(call.getInt("timeoutMs")).thenReturn(4321)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("secret")
    `when`(call.getString("path")).thenReturn("/")

    plugin.listDirectory(call)

    val ordered = inOrder(ftpClient)
    ordered.verify(ftpClient).setConnectTimeout(1200)
    ordered.verify(ftpClient).setDefaultTimeout(1200)
    ordered.verify(ftpClient).connect("127.0.0.1", 21)
    ordered.verify(ftpClient).setSoTimeout(4321)
  }

  @Test
  fun `listDirectory does not mislabel socket setup failure as timeout`() {
    val plugin = FtpClientPlugin()
    val method =
            FtpClientPlugin::class.java.getDeclaredMethod(
                    "buildFailureMessage",
                    String::class.java,
                    Exception::class.java,
                    Int::class.javaPrimitiveType,
                    Int::class.javaPrimitiveType,
            )
    method.isAccessible = true

    val message =
            method.invoke(
                    plugin,
                    "listDirectory",
                    NullPointerException(
                            "Attempt to invoke virtual method 'void java.net.Socket.setSoTimeout(int)' on a null object reference"
                    ),
                    1500,
                    8000,
            ) as
                    String

    assertEquals(
            "Attempt to invoke virtual method 'void java.net.Socket.setSoTimeout(int)' on a null object reference",
            message,
    )
  }

  @Test
  fun `readFile rejects with a normalized timeout message`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }

    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    doAnswer { throw SocketTimeoutException("connect timed out") }
            .`when`(ftpClient)
            .connect("127.0.0.1", 21)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/demo.sid")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getInt("timeoutMs")).thenReturn(2500)

    var rejectedMessage: String? = null
    doAnswer { invocation ->
              rejectedMessage = invocation.getArgument(0)
              null
            }
            .`when`(call)
            .reject(any(String::class.java))
    doAnswer { invocation ->
              rejectedMessage = invocation.getArgument(0)
              null
            }
            .`when`(call)
            .reject(any(String::class.java), any(Exception::class.java))

    plugin.readFile(call)

    assertTrue((rejectedMessage ?: "").startsWith("FTP readFile timed out after "))
  }

  @Test
  fun cancelReadRejectsMissingRequestId() {
    val plugin = FtpClientPlugin()
    val call = mock(PluginCall::class.java)
    `when`(call.getString("requestId")).thenReturn(null)

    plugin.cancelRead(call)

    verify(call).reject("requestId is required")
  }

  @Test
  fun `cancelRead resolves for a known request ID`() {
    val plugin = FtpClientPlugin()
    val call = mock(PluginCall::class.java)
    `when`(call.getString("requestId")).thenReturn("ftp-read-7")

    plugin.cancelRead(call)

    verify(call).resolve()
  }

  @Test
  fun `readFile with zero timeout disables the idle socket timeout`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "")).thenReturn(true)
    `when`(ftpClient.retrieveFileStream(eq("/songlengths.md5")))
            .thenReturn(java.io.ByteArrayInputStream(ByteArray(0)))
    `when`(ftpClient.completePendingCommand()).thenReturn(true)
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getString("path")).thenReturn("/songlengths.md5")
    `when`(call.getInt("port")).thenReturn(21)
    // timeoutMs == 0 means "no idle timeout" for a slow multi-MB songlengths read.
    `when`(call.getInt("timeoutMs")).thenReturn(0)

    plugin.readFile(call)

    verify(ftpClient).soTimeout = 0
    verify(ftpClient).completePendingCommand()
  }

  @Test
  fun buildPathHandlesTrailingSlash() {
    val plugin = FtpClientPlugin()
    val method =
            FtpClientPlugin::class.java.getDeclaredMethod(
                    "buildPath",
                    String::class.java,
                    String::class.java,
            )
    method.isAccessible = true

    val result = method.invoke(plugin, "/folder/", "file.txt") as String
    assertEquals("/folder/file.txt", result)
  }

  @Test
  fun buildPathHandlesBlankBase() {
    val plugin = FtpClientPlugin()
    val method =
            FtpClientPlugin::class.java.getDeclaredMethod(
                    "buildPath",
                    String::class.java,
                    String::class.java,
            )
    method.isAccessible = true

    val result = method.invoke(plugin, "", "file.txt") as String
    assertEquals("/file.txt", result)
  }

  @Test
  fun resolveListingUsesListWhenAvailable() {
    val plugin = FtpClientPlugin()
    val method =
            FtpClientPlugin::class.java.getDeclaredMethod(
                    "resolveListing",
                    FTPClient::class.java,
                    String::class.java,
            )
    method.isAccessible = true

    val ftpClient = mock(FTPClient::class.java)
    val listedFile = FTPFile().apply { name = "listed.txt" }
    `when`(ftpClient.listFiles("/")).thenReturn(arrayOf(listedFile))

    @Suppress("UNCHECKED_CAST") val result = method.invoke(plugin, ftpClient, "/") as Array<FTPFile>

    assertEquals(1, result.size)
    assertEquals("listed.txt", result[0].name)
    verify(ftpClient, never()).mlistDir("/")
  }

  @Test
  fun `resolveListing returns an empty array directly when listFiles returns an empty array`() {
    // Regression: empty array from listFiles means directory is empty — must NOT fall through to MLSD
    val plugin = FtpClientPlugin()
    val method =
            FtpClientPlugin::class.java.getDeclaredMethod(
                    "resolveListing",
                    FTPClient::class.java,
                    String::class.java,
            )
    method.isAccessible = true

    val ftpClient = mock(FTPClient::class.java)
    `when`(ftpClient.listFiles("/")).thenReturn(emptyArray())

    @Suppress("UNCHECKED_CAST") val result = method.invoke(plugin, ftpClient, "/") as Array<FTPFile>

    assertEquals(0, result.size)
    verify(ftpClient, never()).mlistDir("/")
    verify(ftpClient, never()).listNames("/")
  }

  @Test
  fun `resolveListing rejects a folder the server refuses to list instead of reporting it empty`() {
    val plugin = FtpClientPlugin()
    val method =
            FtpClientPlugin::class.java.getDeclaredMethod(
                    "resolveListing",
                    FTPClient::class.java,
                    String::class.java,
            )
    method.isAccessible = true

    val ftpClient = mock(FTPClient::class.java)
    `when`(ftpClient.listFiles("/SD/SD")).thenReturn(emptyArray())
    `when`(ftpClient.replyCode).thenReturn(451)
    `when`(ftpClient.replyString).thenReturn("451 Requested action aborted\r\n")

    val thrown =
            try {
              method.invoke(plugin, ftpClient, "/SD/SD")
              null
            } catch (error: java.lang.reflect.InvocationTargetException) {
              error.targetException
            }

    assertTrue(thrown is FtpListRefusedException)
    assertEquals("FTP LIST /SD/SD refused (451): 451 Requested action aborted", thrown?.message)
    verify(ftpClient, never()).mlistDir(any(String::class.java))
    verify(ftpClient, never()).listNames(any(String::class.java))
  }

  @Test
  fun `resolveListing falls back to mlistDir when listFiles returns null`() {
    val plugin = FtpClientPlugin()
    val method =
            FtpClientPlugin::class.java.getDeclaredMethod(
                    "resolveListing",
                    FTPClient::class.java,
                    String::class.java,
            )
    method.isAccessible = true

    val ftpClient = mock(FTPClient::class.java)
    val listedFile = FTPFile().apply { name = "mlist.txt" }
    `when`(ftpClient.listFiles("/")).thenReturn(null)
    `when`(ftpClient.mlistDir("/")).thenReturn(arrayOf(listedFile))

    @Suppress("UNCHECKED_CAST") val result = method.invoke(plugin, ftpClient, "/") as Array<FTPFile>

    assertEquals(1, result.size)
    assertEquals("mlist.txt", result[0].name)
    verify(ftpClient).mlistDir("/")
  }

  @Test
  fun `resolveListing falls back to mlistDir on a listFiles exception`() {
    val plugin = FtpClientPlugin()
    val method =
            FtpClientPlugin::class.java.getDeclaredMethod(
                    "resolveListing",
                    FTPClient::class.java,
                    String::class.java,
            )
    method.isAccessible = true

    val ftpClient = mock(FTPClient::class.java)
    val listedFile = FTPFile().apply { name = "fallback.txt" }
    `when`(ftpClient.listFiles("/")).thenThrow(RuntimeException("boom"))
    `when`(ftpClient.mlistDir("/")).thenReturn(arrayOf(listedFile))

    @Suppress("UNCHECKED_CAST") val result = method.invoke(plugin, ftpClient, "/") as Array<FTPFile>

    assertEquals(1, result.size)
    assertEquals("fallback.txt", result[0].name)
    verify(ftpClient).mlistDir("/")
  }

  @Test
  fun `resolveListing falls back to NLST when listFiles and mlistDir are empty`() {
    val plugin = FtpClientPlugin()
    val method =
            FtpClientPlugin::class.java.getDeclaredMethod(
                    "resolveListing",
                    FTPClient::class.java,
                    String::class.java,
            )
    method.isAccessible = true

    val ftpClient = mock(FTPClient::class.java)
    `when`(ftpClient.listFiles("/")).thenReturn(null)
    `when`(ftpClient.mlistDir("/")).thenReturn(emptyArray())
    `when`(ftpClient.listNames("/")).thenReturn(arrayOf("USB2", "demo.sid"))
    `when`(ftpClient.mlistFile("/USB2"))
            .thenReturn(
                    FTPFile().apply {
                      name = "USB2"
                      type = FTPFile.DIRECTORY_TYPE
                    }
            )
    `when`(ftpClient.mlistFile("/demo.sid"))
            .thenReturn(
                    FTPFile().apply {
                      name = "demo.sid"
                      type = FTPFile.FILE_TYPE
                    }
            )

    @Suppress("UNCHECKED_CAST") val result = method.invoke(plugin, ftpClient, "/") as Array<FTPFile>

    assertEquals(2, result.size)
    assertEquals("USB2", result[0].name)
    assertTrue(result[0].isDirectory)
    assertEquals("demo.sid", result[1].name)
    assertTrue(result[1].isFile)
    verify(ftpClient).listNames("/")
  }

  private fun resolveListingFailure(ftpClient: FTPClient, path: String): Throwable? {
    val plugin = FtpClientPlugin()
    val method =
            FtpClientPlugin::class.java.getDeclaredMethod(
                    "resolveListing",
                    FTPClient::class.java,
                    String::class.java,
            )
    method.isAccessible = true
    return try {
      method.invoke(plugin, ftpClient, path)
      null
    } catch (error: java.lang.reflect.InvocationTargetException) {
      error.targetException
    }
  }

  @Test
  fun `resolveListing rethrows the listFiles error when MLSD and NLST find nothing`() {
    val ftpClient = mock(FTPClient::class.java)
    `when`(ftpClient.listFiles("/folder")).thenThrow(java.io.IOException("Network is unreachable"))
    `when`(ftpClient.mlistDir("/folder")).thenReturn(emptyArray())
    `when`(ftpClient.listNames("/folder")).thenReturn(null)

    val failure = resolveListingFailure(ftpClient, "/folder")

    assertTrue(failure is java.io.IOException)
    assertEquals("Network is unreachable", failure?.message)
  }

  @Test
  fun `resolveListing does not repeat MLSD when NLST fails after an empty MLSD`() {
    val ftpClient = mock(FTPClient::class.java)
    `when`(ftpClient.listFiles("/folder")).thenReturn(null)
    `when`(ftpClient.mlistDir("/folder")).thenReturn(emptyArray())
    `when`(ftpClient.listNames("/folder")).thenThrow(java.io.IOException("Network is unreachable"))

    val failure = resolveListingFailure(ftpClient, "/folder")

    assertTrue(failure is java.io.IOException)
    verify(ftpClient, times(1)).mlistDir("/folder")
    verify(ftpClient, times(1)).listNames("/folder")
  }

  @Test
  fun `resolveListing synthesizes files without a cwd probe when NLST metadata is missing`() {
    val plugin = FtpClientPlugin()
    val method =
            FtpClientPlugin::class.java.getDeclaredMethod(
                    "resolveListing",
                    FTPClient::class.java,
                    String::class.java,
            )
    method.isAccessible = true

    val ftpClient = mock(FTPClient::class.java)
    `when`(ftpClient.listFiles("/")).thenReturn(null)
    `when`(ftpClient.mlistDir("/")).thenReturn(emptyArray())
    `when`(ftpClient.listNames("/")).thenReturn(arrayOf("USB2", "demo.sid"))
    `when`(ftpClient.mlistFile("/USB2")).thenReturn(null)
    `when`(ftpClient.mlistFile("/demo.sid")).thenReturn(null)

    @Suppress("UNCHECKED_CAST") val result = method.invoke(plugin, ftpClient, "/") as Array<FTPFile>

    assertEquals(2, result.size)
    assertEquals("USB2", result[0].name)
    assertTrue(result[0].isFile)
    assertEquals("demo.sid", result[1].name)
    assertTrue(result[1].isFile)
    verify(ftpClient, never()).printWorkingDirectory()
    verify(ftpClient, never()).changeWorkingDirectory(any(String::class.java))
  }

  @Test
  fun resolveListingCapsNlstMetadataProbes() {
    val plugin = FtpClientPlugin()
    val method =
            FtpClientPlugin::class.java.getDeclaredMethod(
                    "resolveListing",
                    FTPClient::class.java,
                    String::class.java,
            )
    method.isAccessible = true

    val ftpClient = mock(FTPClient::class.java)
    val names = (1..70).map { "file-$it.sid" }.toTypedArray()
    `when`(ftpClient.listFiles("/")).thenReturn(null)
    `when`(ftpClient.mlistDir("/")).thenReturn(emptyArray())
    `when`(ftpClient.listNames("/")).thenReturn(names)

    @Suppress("UNCHECKED_CAST") val result = method.invoke(plugin, ftpClient, "/") as Array<FTPFile>

    assertEquals(64, result.size)
    verify(ftpClient, never()).mlistFile("/file-65.sid")
    verify(ftpClient, never()).changeWorkingDirectory(any(String::class.java))
  }

  // pingFtp tests — verifies control-channel-only probe (no PASV / no data channel)

  @Test
  fun pingFtpRejectsMissingHost() {
    val plugin = FtpClientPlugin()
    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn(null)
    val latch = CountDownLatch(1)
    doAnswer {
              latch.countDown()
              null
            }
            .`when`(call)
            .reject("host is required")

    plugin.pingFtp(call)

    assertTrue(latch.await(2, TimeUnit.SECONDS))
  }

  @Test
  fun `pingFtp succeeds without opening a data channel`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "")).thenReturn(true)
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("")

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    plugin.pingFtp(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    verify(ftpClient).login("user", "")
    verify(ftpClient).sendNoOp()
    // No PASV data channel must be opened
    verify(ftpClient, never()).enterLocalPassiveMode()
    verify(ftpClient, never()).listFiles(any(String::class.java))
    verify(ftpClient, never()).mlistDir(any(String::class.java))
    assertEquals(true, resolved?.getBool("ok"))
  }

  @Test
  fun pingFtpRejectsOnLoginFailure() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "wrong")).thenReturn(false)
    `when`(ftpClient.isConnected).thenReturn(true)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("wrong")

    plugin.pingFtp(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    verify(call).reject("FTP ping login failed")
    verify(ftpClient, never()).enterLocalPassiveMode()
  }

  @Test
  fun `pingFtp uses default settings and warns when the disconnect fails`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.login("user", "")).thenReturn(true)
    `when`(ftpClient.isConnected).thenReturn(true)
    doAnswer { throw RuntimeException("disconnect exploded") }.`when`(ftpClient).disconnect()

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(null)
    `when`(call.getString("username")).thenReturn(null)
    `when`(call.getString("password")).thenReturn(null)

    var resolved: JSObject? = null
    doAnswer { invocation ->
              resolved = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any())

    ShadowLog.clear()
    plugin.pingFtp(call)

    verify(ftpClient).connect("127.0.0.1", 21)
    verify(ftpClient).login("user", "")
    verify(ftpClient).sendNoOp()
    assertEquals(true, resolved?.getBool("ok"))
    val logs = ShadowLog.getLogsForTag("FtpClientPlugin")
    assertTrue(logs.any { it.msg?.contains("Failed to disconnect FTP ping client") == true })
  }

  @Test
  fun `pingFtp rejects with a configured timeout message`() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.connect(eq("127.0.0.1"), eq(21))).thenThrow(SocketTimeoutException("timed out"))
    `when`(ftpClient.isConnected).thenReturn(false)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(null)
    `when`(call.getInt("connectTimeoutMs")).thenReturn(2500)

    plugin.pingFtp(call)

    verify(call).reject(eq("FTP pingFtp timed out after connect 2500ms / transfer 2500ms"), any(Exception::class.java))
  }

  @Test
  fun pingFtpRejectsOnConnectionError() {
    val plugin = FtpClientPlugin()
    plugin.runTask = { runnable -> runnable.run() }
    val ftpClient = mock(FTPClient::class.java)
    plugin.ftpClientFactory = { ftpClient }

    `when`(ftpClient.connect(eq("127.0.0.1"), eq(21))).thenThrow(RuntimeException("refused"))
    `when`(ftpClient.isConnected).thenReturn(false)

    val call = mock(PluginCall::class.java)
    `when`(call.getString("host")).thenReturn("127.0.0.1")
    `when`(call.getInt("port")).thenReturn(21)
    `when`(call.getString("username")).thenReturn("user")
    `when`(call.getString("password")).thenReturn("")

    plugin.pingFtp(call)

    verify(call).reject(any(String::class.java), any(Exception::class.java))
  }
}
