package uk.gleissner.c64commander

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import androidx.test.core.app.ApplicationProvider
import com.getcapacitor.Bridge
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import java.io.File
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method
import java.net.SocketException
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentCaptor
import org.mockito.ArgumentMatchers.any
import org.mockito.ArgumentMatchers.anyString
import org.mockito.ArgumentMatchers.eq
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.mock
import org.mockito.Mockito.never
import org.mockito.Mockito.timeout
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import uk.gleissner.c64commander.hvsc.ArchiveProfile
import uk.gleissner.c64commander.hvsc.ExtractedSong
import uk.gleissner.c64commander.hvsc.ExtractionPhase
import uk.gleissner.c64commander.hvsc.ExtractionProgress
import uk.gleissner.c64commander.hvsc.ExtractionResult
import uk.gleissner.c64commander.hvsc.HvscArchiveExtractor
import uk.gleissner.c64commander.hvsc.HvscArchiveMode
import uk.gleissner.c64commander.hvsc.HvscResumableDownload
import uk.gleissner.c64commander.hvsc.MemoryBudget

private open class TestableHvscIngestionPlugin : HvscIngestionPlugin() {
  val progressEvents = mutableListOf<JSObject>()
  var fakeExtractor: HvscArchiveExtractor? = null
  var fakeAvailableBytes: Long? = null

  public override fun notifyListeners(eventName: String?, data: JSObject?) {
    if (eventName == "hvscProgress" && data != null) {
      progressEvents.add(data)
    }
    super.notifyListeners(eventName, data)
  }

  // Lets a test drive the full ingestHvsc() coroutine pipeline (SQLite,
  // deletion application, payload construction) with a canned extraction
  // result instead of a real 7z/zip archive.
  public override fun createArchiveExtractor(): HvscArchiveExtractor = fakeExtractor ?: super.createArchiveExtractor()

  public override fun readAvailableBytes(dir: File): Long = fakeAvailableBytes ?: super.readAvailableBytes(dir)

  var fakeResumableDownload: HvscResumableDownload? = null
  var fakeNetworkRoutable: Boolean? = null

  public override fun createResumableDownload(): HvscResumableDownload =
    fakeResumableDownload ?: super.createResumableDownload()

  public override fun hasRoutableNetwork(): Boolean = fakeNetworkRoutable ?: super.hasRoutableNetwork()
}

@RunWith(RobolectricTestRunner::class)
class HvscIngestionPluginTest {
  private lateinit var context: Context
  private lateinit var plugin: TestableHvscIngestionPlugin

  @Before
  fun setUp() {
    context = ApplicationProvider.getApplicationContext()
    plugin = TestableHvscIngestionPlugin()
    injectBridge(plugin, context)
  }

  private fun injectBridge(target: Plugin, ctx: Context) {
    val bridge = mock(Bridge::class.java)
    `when`(bridge.context).thenReturn(ctx)
    val field = Plugin::class.java.getDeclaredField("bridge")
    field.isAccessible = true
    field.set(target, bridge)
  }

  @Test
  fun ingestHvscRejectsMissingArchivePath() {
    val call = mock(PluginCall::class.java)
    `when`(call.getString("relativeArchivePath")).thenReturn(null)

    plugin.ingestHvsc(call)

    verify(call).reject("relativeArchivePath is required")
    verify(call, never()).resolve(any(JSObject::class.java))
  }

  @Test
  fun ingestHvscRejectsInvalidMode() {
    val call = mock(PluginCall::class.java)
    `when`(call.getString("relativeArchivePath")).thenReturn("hvsc-baseline-1.7z")
    `when`(call.getString("mode")).thenReturn("invalid")

    plugin.ingestHvsc(call)

    verify(call).reject("mode must be baseline or update")
    verify(call, never()).resolve(any(JSObject::class.java))
  }

  private fun downloadCallCutBy(error: Throwable, networkRoutable: Boolean): PluginCall {
    plugin.fakeResumableDownload = HvscResumableDownload { throw error }
    plugin.fakeNetworkRoutable = networkRoutable
    val call = mock(PluginCall::class.java)
    `when`(call.getString("relativeArchivePath")).thenReturn("hvsc/cache/hvsc-baseline-85.7z")
    `when`(call.getString("url")).thenReturn("https://hvsc.invalid/HVSC_85.7z")
    `when`(call.data).thenReturn(JSObject())
    plugin.downloadArchive(call)
    return call
  }

  // Leaving home mid-download is the phone's state, not a download fault, so it must not log an error.
  @Test
  fun `downloadArchive cut by losing the network rejects as network lost`() {
    val call = downloadCallCutBy(SocketException("Software caused connection abort"), networkRoutable = false)

    verify(call, timeout(5000)).reject(eq("Software caused connection abort"), eq("NETWORK_LOST"), any(Exception::class.java))
    val levels =
      Shadows.shadowOf(context as android.app.Application).broadcastIntents
        .filter { it.action == AppLogger.ACTION_DIAGNOSTICS_LOG }
        .map { it.getStringExtra(AppLogger.EXTRA_LEVEL) }
    assertFalse(levels.contains("error"))
  }

  @Test
  fun `downloadArchive failing with the network still up rejects as a failure`() {
    val call = downloadCallCutBy(SocketException("Connection reset"), networkRoutable = true)

    verify(call, timeout(5000)).reject(eq("Connection reset"), any(Exception::class.java))
    verify(call, never()).reject(anyString(), eq("NETWORK_LOST"), any(Exception::class.java))
  }

  @Test
  fun `downloadArchive hit by an error still rejects the call`() {
    val call = downloadCallCutBy(OutOfMemoryError("heap exhausted"), networkRoutable = true)

    verify(call, timeout(5000)).reject(eq("heap exhausted"), any(Exception::class.java))
  }

  @Test
  fun `ingestHvsc hit by an error still rejects the call`() {
    plugin.fakeExtractor =
      object : HvscArchiveExtractor {
        override fun probe(archiveFile: File, mode: HvscArchiveMode, cancellationToken: AtomicBoolean): ArchiveProfile =
          throw OutOfMemoryError("heap exhausted")

        override fun extract(
          archiveFile: File,
          outputDir: File,
          mode: HvscArchiveMode,
          cancellationToken: AtomicBoolean,
          memoryBudget: MemoryBudget,
          onProgress: (ExtractionProgress) -> Unit,
        ): ExtractionResult = throw OutOfMemoryError("heap exhausted")
      }
    val archiveFile = File(context.filesDir, "hvsc-cache/oom-archive.7z")
    archiveFile.parentFile?.mkdirs()
    archiveFile.writeText("not-a-real-archive-body")
    val call = mock(PluginCall::class.java)
    `when`(call.getString("relativeArchivePath")).thenReturn("hvsc-cache/oom-archive.7z")
    `when`(call.getString("mode")).thenReturn("baseline")
    val rejected = CountDownLatch(1)
    doAnswer {
              rejected.countDown()
              null
            }
            .`when`(call)
            .reject(any(String::class.java), any(Exception::class.java))

    try {
      plugin.ingestHvsc(call)
      val deadline = System.currentTimeMillis() + 10_000
      while (rejected.count > 0 && System.currentTimeMillis() < deadline) {
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
        Thread.sleep(10)
      }
      assertTrue("an Error during ingestion must still reject the call", rejected.await(0, TimeUnit.SECONDS))
    } finally {
      File(context.filesDir, "hvsc").deleteRecursively()
      File(context.filesDir, "hvsc-cache").deleteRecursively()
    }
  }

  @Test
  fun cancelIngestionAlwaysResolves() {
    val call = mock(PluginCall::class.java)

    plugin.cancelIngestion(call)

    verify(call).resolve()
  }

  @Test
  fun `getStorageBudget reports available bytes and no library when none is installed`() {
    val call = mock(PluginCall::class.java)
    val payloadCaptor = ArgumentCaptor.forClass(JSObject::class.java)
    File(context.filesDir, "hvsc/library").deleteRecursively()
    plugin.fakeAvailableBytes = 1_234_567_890L

    plugin.getStorageBudget(call)

    verify(call).resolve(payloadCaptor.capture())
    val payload = payloadCaptor.value
    assertEquals(1_234_567_890L, payload.getLong("availableBytes"))
    assertFalse(payload.getBool("libraryPresent")!!)
    verify(call, never()).reject(anyString())
  }

  @Test
  fun getStorageBudgetReportsAnInstalledLibrary() {
    val call = mock(PluginCall::class.java)
    val payloadCaptor = ArgumentCaptor.forClass(JSObject::class.java)
    // A reinstall keeps this tree on disk beside the new one until promotion
    // succeeds, so the JS gate must budget for two libraries when it exists.
    File(context.filesDir, "hvsc/library").mkdirs()

    plugin.getStorageBudget(call)

    verify(call).resolve(payloadCaptor.capture())
    assertTrue(payloadCaptor.value.getBool("libraryPresent")!!)
  }

  @Test
  fun getIngestionStatsResolvesWithMetadataRows() {
    val call = mock(PluginCall::class.java)
    val resolveLatch = CountDownLatch(1)
    val payloadHolder = arrayOfNulls<JSObject>(1)

    doAnswer { invocation ->
              payloadHolder[0] = invocation.getArgument(0) as JSObject
              resolveLatch.countDown()
              null
            }
            .`when`(call)
            .resolve(any(JSObject::class.java))

    plugin.getIngestionStats(call)

    assertTrue(resolveLatch.await(5, TimeUnit.SECONDS))
    assertTrue((payloadHolder[0]?.getLong("metadataRows") ?: -1L) >= 0L)
  }
  @Test
  fun emitProgressPublishesExpectedPayloadShape() {
    val method =
            HvscIngestionPlugin::class.java.getDeclaredMethod(
                    "emitProgress",
                    String::class.java,
                    String::class.java,
                    Int::class.javaPrimitiveType,
                    Int::class.javaObjectType,
                    String::class.java,
                    Int::class.javaPrimitiveType,
                    Int::class.javaPrimitiveType,
            )
    method.isAccessible = true

    method.invoke(
            plugin,
            "sid_metadata_parsing",
            "Processing HVSC archive…",
            12,
            20,
            "/MUSICIANS/A/Artist/Tiny.sid",
            5,
            1,
    )

    assertTrue(plugin.progressEvents.isNotEmpty())
    val event = plugin.progressEvents.last()
    assertEquals("sid_metadata_parsing", event.getString("stage"))
    assertEquals(12, event.getInt("processedCount"))
    assertEquals(20, event.getInt("totalCount"))
    assertEquals(60, event.getInt("percent"))
    assertEquals(5, event.getInt("songsUpserted"))
    assertEquals(1, event.getInt("songsDeleted"))
  }

  @Test
  fun `buildIngestionFailureMessage classifies an unsupported seven zip method`() {
    val method: Method =
            HvscIngestionPlugin::class.java.getDeclaredMethod(
                    "buildIngestionFailureMessage",
                    Exception::class.java,
            )
    method.isAccessible = true

    val result =
            method.invoke(
                    plugin,
                    IllegalStateException(
                            "Unsupported compression method [3, 4, 1] used in entry demo.7z"
                    ),
            ) as
                    String

    assertEquals(
            "HVSC 7z method chain [3, 4, 1] is unsupported by the bundled upstream extractor",
            result,
    )
  }

  @Test
  fun `resolveBundledSevenZipExecutable uses native library path regression`() {
    val nativeLibraryDir = File(context.filesDir, "native-libs-test")
    context.applicationInfo.nativeLibraryDir = nativeLibraryDir.absolutePath
    nativeLibraryDir.mkdirs()
    val bundledExecutable = File(nativeLibraryDir, "lib7zz.so")
    bundledExecutable.writeText("fake-7zip-binary")

    val resolvedExecutable = plugin.resolveBundledSevenZipExecutable()

    assertEquals(bundledExecutable.absolutePath, resolvedExecutable.absolutePath)
    assertEquals("fake-7zip-binary", resolvedExecutable.readText())
  }

  private fun makeCallWithData(
          relativeArchivePath: String,
          offsetBytes: Long?,
          lengthBytes: Int
  ): PluginCall {
    val call = mock(PluginCall::class.java)
    `when`(call.getString("relativeArchivePath")).thenReturn(relativeArchivePath)
    `when`(call.getInt("lengthBytes")).thenReturn(lengthBytes)
    val data = JSObject()
    if (offsetBytes != null) {
      data.put("offsetBytes", offsetBytes)
    }
    `when`(call.getData()).thenReturn(data)
    return call
  }

  @Test
  fun readArchiveChunkReturnsBoundedBase64Payload() {
    val archiveDir = File(context.filesDir, "hvsc/cache")
    archiveDir.mkdirs()
    val archiveFile = File(archiveDir, "baseline.7z")
    archiveFile.writeBytes(byteArrayOf(1, 2, 3, 4, 5, 6))

    val call = makeCallWithData("hvsc/cache/baseline.7z", 2L, 3)

    val payloadHolder = arrayOfNulls<JSObject>(1)
    doAnswer { invocation ->
              payloadHolder[0] = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any(JSObject::class.java))

    plugin.readArchiveChunk(call)

    val payload = payloadHolder[0]
    assertEquals(3, payload?.getInteger("sizeBytes"))
    assertEquals(false, payload?.getBoolean("eof"))
    assertEquals("AwQF", payload?.getString("data"))
  }

  @Test
  fun `readArchiveChunk accepts zero offset bytes regression`() {
    // Regression for R11-001: offsetBytes=0 was incorrectly rejected because
    // call.getLong("offsetBytes") returns null for JSON integer value 0 in some
    // Capacitor versions. The fix reads from call.data directly.
    val archiveDir = File(context.filesDir, "hvsc/cache")
    archiveDir.mkdirs()
    val archiveFile = File(archiveDir, "zero-offset.7z")
    archiveFile.writeBytes(byteArrayOf(7, 8, 9))

    val call = makeCallWithData("hvsc/cache/zero-offset.7z", 0L, 3)

    val payloadHolder = arrayOfNulls<JSObject>(1)
    doAnswer { invocation ->
              payloadHolder[0] = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any(JSObject::class.java))

    plugin.readArchiveChunk(call)

    val payload = payloadHolder[0]
    assertEquals(3, payload?.getInteger("sizeBytes"))
    assertEquals(true, payload?.getBoolean("eof"))
  }

  @Test
  fun `readArchiveChunk marks EOF when the offset starts at the final byte range`() {
    val archiveDir = File(context.filesDir, "hvsc/cache")
    archiveDir.mkdirs()
    val archiveFile = File(archiveDir, "final-range.7z")
    archiveFile.writeBytes(byteArrayOf(10, 11, 12, 13, 14, 15))

    val call = makeCallWithData("hvsc/cache/final-range.7z", 4L, 8)

    val payloadHolder = arrayOfNulls<JSObject>(1)
    doAnswer { invocation ->
              payloadHolder[0] = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any(JSObject::class.java))

    plugin.readArchiveChunk(call)

    val payload = payloadHolder[0]
    assertEquals(2, payload?.getInteger("sizeBytes"))
    assertEquals(true, payload?.getBoolean("eof"))
    assertEquals("Dg8=", payload?.getString("data"))
  }

  @Test
  fun readArchiveChunkRejectsMissingOffsetBytes() {
    val call = makeCallWithData("hvsc/cache/missing.7z", null, 4)

    plugin.readArchiveChunk(call)

    verify(call).reject("offsetBytes is required")
    verify(call, never()).resolve(any(JSObject::class.java))
  }

  @Test
  fun `readArchiveChunk rejects negative offsets before touching the filesystem`() {
    val call = makeCallWithData("hvsc/cache/missing.7z", -1L, 4)

    plugin.readArchiveChunk(call)

    verify(call).reject("offsetBytes must be >= 0")
    verify(call, never()).resolve(any(JSObject::class.java))
  }

  @Test
  fun `buildIngestionFailureMessage describes a corrupt archive on an offset bytes error`() {
    val method: Method =
            HvscIngestionPlugin::class.java.getDeclaredMethod(
                    "buildIngestionFailureMessage",
                    Exception::class.java,
            )
    method.isAccessible = true

    val result =
            method.invoke(
                    plugin,
                    java.io.IOException("offset bytes must be larger equal zero"),
            ) as
                    String

    assertEquals("HVSC archive is corrupt or truncated; please re-download", result)
  }

  @Test
  fun `buildIngestionFailureMessage describes a corrupt archive on an unexpected EOF error`() {
    val method: Method =
            HvscIngestionPlugin::class.java.getDeclaredMethod(
                    "buildIngestionFailureMessage",
                    Exception::class.java,
            )
    method.isAccessible = true

    val result =
            method.invoke(
                    plugin,
                    java.io.IOException("unexpected end of archive reading header"),
            ) as
                    String

    assertEquals("HVSC archive is corrupt or truncated; please re-download", result)
  }

  @Test
  fun buildIngestionFailureMessagePassesThroughUnrecognizedErrors() {
    val method: Method =
            HvscIngestionPlugin::class.java.getDeclaredMethod(
                    "buildIngestionFailureMessage",
                    Exception::class.java,
            )
    method.isAccessible = true

    val result =
            method.invoke(
                    plugin,
                    RuntimeException("something entirely unrelated"),
            ) as
                    String

    assertEquals("something entirely unrelated", result)
  }

  // ---------------------------------------------------------------------
  // HARD9-013: withContext(Dispatchers.Main) inside a cancelled coroutine's
  // catch block never runs its lambda, so a bare `call.reject(...)` there
  // (as ingestHvsc's CancellationException and generic Exception catch
  // blocks used before the fix) never reaches the JS side - the awaited
  // ingestHvsc() promise hangs forever after cancelIngestion() is called.
  // These two tests isolate and deterministically prove the exact
  // coroutines mechanism the fix (withContext(NonCancellable +
  // Dispatchers.Main)) relies on, without needing to race the real
  // ingestion pipeline's asynchronous cancellation timing.
  // ---------------------------------------------------------------------

  @Test
  fun `withContext on a canceled job skips its block without NonCancellable`() {
    val delivered = CountDownLatch(1)
    val started = CountDownLatch(1)
    val proceed = CountDownLatch(1)
    val completion = CountDownLatch(1)
    val job = Job()
    val scope = CoroutineScope(Dispatchers.IO + job)

    scope.launch {
      started.countDown()
      proceed.await(5, TimeUnit.SECONDS) // park until the test cancels the job from outside
      try {
        withContext(Dispatchers.Main) { delivered.countDown() }
      } catch (_: CancellationException) {
        // expected: withContext threw on entry instead of running its block
      } finally {
        completion.countDown()
      }
    }

    assertTrue(started.await(5, TimeUnit.SECONDS))
    job.cancel()
    proceed.countDown()

    assertTrue(completion.await(5, TimeUnit.SECONDS))
    assertEquals(1L, delivered.count) // never counted down - block never ran
  }

  @Test
  fun `withContext NonCancellable still delivers after job cancellation`() {
    val delivered = CountDownLatch(1)
    val started = CountDownLatch(1)
    val proceed = CountDownLatch(1)
    val completion = CountDownLatch(1)
    val job = Job()
    val scope = CoroutineScope(Dispatchers.IO + job)

    scope.launch {
      started.countDown()
      proceed.await(5, TimeUnit.SECONDS)
      try {
        withContext(NonCancellable + Dispatchers.Main) { delivered.countDown() }
      } finally {
        completion.countDown()
      }
    }

    assertTrue(started.await(5, TimeUnit.SECONDS))
    job.cancel()
    proceed.countDown()

    // Unlike the cancelled-and-thrown-immediately path in the previous test,
    // withContext(NonCancellable + ...) really does dispatch its block onto
    // Dispatchers.Main - which under Robolectric queues onto the shadow main
    // looper instead of running inline, so this thread (the JUnit runner
    // thread, which Robolectric treats as "main") must pump it explicitly.
    val deadline = System.currentTimeMillis() + 5000
    while (completion.count > 0 && System.currentTimeMillis() < deadline) {
      org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
      Thread.sleep(10)
    }

    assertTrue(completion.await(0, TimeUnit.SECONDS))
    assertTrue(delivered.await(0, TimeUnit.SECONDS))
  }

  // ---------------------------------------------------------------------
  // HARD9-040: a failed baseline promotion (staging -> library directory
  // swap) could delete the last surviving copy of the user's HVSC library,
  // and a promotion that failed but recovered could leave the DB rewrite
  // (which used to commit before the swap) describing files that no longer
  // matched what was actually on disk. promoteBaselineLibrary and
  // cleanupHvscOldRootIfLibraryPresent are exercised directly via
  // reflection, since driving this through the full ingestHvsc() pipeline
  // needs a real 7z archive.
  // ---------------------------------------------------------------------

  private fun openHvscSongIndexTestDb(): SQLiteDatabase {
    val db = SQLiteDatabase.create(null)
    db.execSQL(
            """
        CREATE TABLE hvsc_song_index (
          virtual_path TEXT PRIMARY KEY,
          file_name TEXT NOT NULL,
          songs INTEGER,
          start_song INTEGER,
          updated_at_ms INTEGER NOT NULL
        )
      """.trimIndent(),
    )
    return db
  }

  private fun songIndexRowCount(db: SQLiteDatabase): Int {
    db.rawQuery("SELECT COUNT(*) FROM hvsc_song_index", null).use { cursor ->
      cursor.moveToFirst()
      return cursor.getInt(0)
    }
  }

  private fun invokePromoteBaselineLibrary(
          libraryRoot: File,
          stagingRoot: File,
          oldRoot: File,
          db: SQLiteDatabase,
          rows: List<Any> = emptyList(),
  ) {
    val method =
            HvscIngestionPlugin::class.java.getDeclaredMethod(
                    "promoteBaselineLibrary",
                    File::class.java,
                    File::class.java,
                    File::class.java,
                    SQLiteDatabase::class.java,
                    List::class.java,
                    Long::class.javaPrimitiveType,
            )
    method.isAccessible = true
    try {
      method.invoke(plugin, libraryRoot, stagingRoot, oldRoot, db, rows, 1000L)
    } catch (wrapped: InvocationTargetException) {
      throw wrapped.targetException
    }
  }

  @Test
  fun `promoteBaselineLibrary swaps staging into the library and commits the DB`() {
    val root = File(context.filesDir, "hvsc-promote-happy")
    root.deleteRecursively()
    val libraryRoot = File(root, "library").apply { mkdirs() }
    File(libraryRoot, "old.sid").writeText("OLD")
    val stagingRoot = File(root, "library-staging").apply { mkdirs() }
    File(stagingRoot, "new.sid").writeText("NEW")
    val oldRoot = File(root, "library-old")

    val db = openHvscSongIndexTestDb()
    db.execSQL(
            "INSERT INTO hvsc_song_index (virtual_path, file_name, updated_at_ms) " +
                    "VALUES ('/OLD/Song.sid', 'Song.sid', 0)"
    )

    try {
      invokePromoteBaselineLibrary(libraryRoot, stagingRoot, oldRoot, db)

      assertTrue(libraryRoot.exists())
      assertTrue(File(libraryRoot, "new.sid").exists())
      assertTrue(!File(libraryRoot, "old.sid").exists())
      assertTrue(!stagingRoot.exists())
      assertTrue(!oldRoot.exists())
      assertEquals(0, songIndexRowCount(db))
    } finally {
      db.close()
      root.deleteRecursively()
    }
  }

  private fun songUpsertRows(count: Int): List<Any> {
    val rowClass = Class.forName("uk.gleissner.c64commander.HvscIngestionPlugin\$SongUpsertRow")
    val constructor =
            rowClass.getDeclaredConstructor(
                    String::class.java,
                    String::class.java,
                    Int::class.javaObjectType,
                    Int::class.javaObjectType,
            )
    constructor.isAccessible = true
    return (1..count).map { constructor.newInstance("/MUSICIANS/T/Tester/Song$it.sid", "Song$it.sid", 1, 1) }
  }

  @Test
  fun `promoteBaselineLibrary reports the song index write as progress`() {
    // The database write of a baseline install ran for about 20 s on a Pixel 4 without a single
    // progress event, so the unpack step looked stuck at all files done while its rate fell.
    val root = File(context.filesDir, "hvsc-promote-progress")
    root.deleteRecursively()
    val libraryRoot = File(root, "library").apply { mkdirs() }
    val stagingRoot = File(root, "library-staging").apply { mkdirs() }
    File(stagingRoot, "new.sid").writeText("NEW")
    val oldRoot = File(root, "library-old")
    val db = openHvscSongIndexTestDb()

    try {
      invokePromoteBaselineLibrary(libraryRoot, stagingRoot, oldRoot, db, songUpsertRows(2_500))

      val written =
              plugin.progressEvents
                      .filter { it.getString("stage") == "database_insertion" }
                      .map { it.getInt("processedCount") }
      assertEquals(listOf(0, 1_000, 2_000, 2_500), written)
      assertEquals(2_500, plugin.progressEvents.last().getInt("totalCount"))
      assertEquals(2_500, songIndexRowCount(db))
    } finally {
      db.close()
      root.deleteRecursively()
    }
  }

  @Test
  fun `promoteBaselineLibrary leaves the original library untouched when the first rename fails`() {
    val root = File(context.filesDir, "hvsc-promote-first-rename-fails")
    root.deleteRecursively()
    val libraryRoot = File(root, "library").apply { mkdirs() }
    File(libraryRoot, "old.sid").writeText("OLD")
    val stagingRoot = File(root, "library-staging").apply { mkdirs() }
    File(stagingRoot, "new.sid").writeText("NEW")
    // A regular file already occupies the rename target: renaming a
    // directory onto an existing non-directory reliably fails on POSIX.
    val oldRoot = File(root, "library-old").apply { writeText("OCCUPIED") }

    val db = openHvscSongIndexTestDb()
    db.execSQL(
            "INSERT INTO hvsc_song_index (virtual_path, file_name, updated_at_ms) " +
                    "VALUES ('/OLD/Song.sid', 'Song.sid', 0)"
    )

    try {
      var thrown: Throwable? = null
      try {
        invokePromoteBaselineLibrary(libraryRoot, stagingRoot, oldRoot, db)
      } catch (error: Throwable) {
        thrown = error
      }

      assertTrue(thrown is IllegalStateException)
      assertTrue(thrown!!.message!!.contains("Failed to rename library to old"))
      assertTrue(libraryRoot.exists())
      assertEquals("OLD", File(libraryRoot, "old.sid").readText())
      assertTrue(stagingRoot.exists())
      assertEquals("NEW", File(stagingRoot, "new.sid").readText())
      assertEquals(1, songIndexRowCount(db)) // DB never touched
    } finally {
      db.close()
      root.deleteRecursively()
    }
  }

  @Test
  fun `promoteBaselineLibrary recovers and leaves the DB untouched when the staging rename fails`() {
    val root = File(context.filesDir, "hvsc-promote-second-rename-fails")
    root.deleteRecursively()
    val libraryRoot = File(root, "library").apply { mkdirs() }
    File(libraryRoot, "old.sid").writeText("OLD")
    // stagingRoot deliberately does not exist: renameTo on a non-existent
    // source fails without ever touching libraryRoot's path, isolating the
    // "staging -> library" rename failure from the first rename.
    val stagingRoot = File(root, "library-staging")
    val oldRoot = File(root, "library-old")

    val db = openHvscSongIndexTestDb()
    db.execSQL(
            "INSERT INTO hvsc_song_index (virtual_path, file_name, updated_at_ms) " +
                    "VALUES ('/OLD/Song.sid', 'Song.sid', 0)"
    )

    try {
      var thrown: Throwable? = null
      try {
        invokePromoteBaselineLibrary(libraryRoot, stagingRoot, oldRoot, db)
      } catch (error: Throwable) {
        thrown = error
      }

      assertTrue(thrown is IllegalStateException)
      assertTrue(thrown!!.message!!.contains("Failed to promote staging directory"))
      // Recovery succeeded: the original library is back in place.
      assertTrue(libraryRoot.exists())
      assertEquals("OLD", File(libraryRoot, "old.sid").readText())
      assertTrue(!oldRoot.exists())
      // The DB rewrite runs after the swap, so a swap failure never reaches
      // it - it still matches the recovered (old) library on disk.
      assertEquals(1, songIndexRowCount(db))
    } finally {
      db.close()
      root.deleteRecursively()
    }
  }

  @Test
  fun `cleanupHvscOldRootIfLibraryPresent preserves old root when library missing regression`() {
    // This is the exact HARD9-040 data-loss scenario: a promotion failed and
    // its own recovery also failed, so libraryRoot does not exist and
    // oldRoot is the sole surviving copy of the user's library. Pre-fix,
    // the cleanup that ran here was unconditional and would have deleted it.
    val method =
            HvscIngestionPlugin::class.java.getDeclaredMethod(
                    "cleanupHvscOldRootIfLibraryPresent",
                    File::class.java,
                    File::class.java,
            )
    method.isAccessible = true

    val root = File(context.filesDir, "hvsc-cleanup-guard-missing")
    root.deleteRecursively()
    val libraryRoot = File(root, "library") // deliberately does not exist
    val oldRoot = File(root, "library-old").apply { mkdirs() }
    File(oldRoot, "surviving.sid").writeText("LAST COPY")

    try {
      method.invoke(plugin, libraryRoot, oldRoot)

      assertTrue(
              "oldRoot must survive when libraryRoot does not exist - it may be the only copy",
              oldRoot.exists(),
      )
      assertEquals("LAST COPY", File(oldRoot, "surviving.sid").readText())
    } finally {
      root.deleteRecursively()
    }
  }

  @Test
  fun `cleanupHvscOldRootIfLibraryPresent deletes the old root when the library exists`() {
    val method =
            HvscIngestionPlugin::class.java.getDeclaredMethod(
                    "cleanupHvscOldRootIfLibraryPresent",
                    File::class.java,
                    File::class.java,
            )
    method.isAccessible = true

    val root = File(context.filesDir, "hvsc-cleanup-guard-present")
    root.deleteRecursively()
    val libraryRoot = File(root, "library").apply { mkdirs() }
    val oldRoot = File(root, "library-old").apply { mkdirs() }
    File(oldRoot, "superseded.sid").writeText("STALE")

    try {
      method.invoke(plugin, libraryRoot, oldRoot)

      assertTrue(!oldRoot.exists())
    } finally {
      root.deleteRecursively()
    }
  }

  // ---------------------------------------------------------------------
  // HARD18-028: the native update path computed deletedVirtualPaths (via
  // applyDeletionFiles) but never included them in the resolved payload -
  // only a count. The JS browse-index snapshot that serves Play page
  // browsing/search had no way to learn WHICH songs to remove, so deleted
  // songs stayed listed/searchable forever. Driven through the full
  // ingestHvsc() coroutine pipeline (real SQLite + real file deletion) with
  // a fake HvscArchiveExtractor standing in for a real 7z/zip archive.
  // ---------------------------------------------------------------------

  private fun fakeExtractionResult(deletionPaths: List<String>): ExtractionResult =
          ExtractionResult(
                  profile =
                          ArchiveProfile(
                                  format = "zip",
                                  methodChain = null,
                                  dictionaryBytes = null,
                                  solid = null,
                                  blocks = null,
                                  entryCount = 1,
                                  fileCount = 1,
                                  directoryCount = 0,
                                  sidFileCount = 0,
                                  songlengthFiles = 0,
                                  encryptedEntries = 0,
                                  uncompressedSizeBytes = 0L,
                                  estimatedRequiredBytes = 0L,
                          ),
                  totalEntries = 1,
                  songsIngested = 0,
                  failedSongs = 0,
                  failedPaths = emptyList(),
                  songlengthFilesWritten = 0,
                  deletionPaths = deletionPaths,
                  extractedSongs = emptyList(),
          )

  @Test
  fun `ingestHvsc update propagates deleted virtual paths into the resolved payload`() {
    val deletionPaths = listOf("MUSICIANS/T/Tester/Old.sid")
    val testablePlugin = TestableHvscIngestionPlugin()
    injectBridge(testablePlugin, context)
    testablePlugin.fakeExtractor = FakeHvscArchiveExtractor(fakeExtractionResult(deletionPaths))

    val libraryRoot = File(context.filesDir, "hvsc/library")
    val staleSong = File(libraryRoot, "MUSICIANS/T/Tester/Old.sid")
    staleSong.parentFile?.mkdirs()
    staleSong.writeText("PSID-stale-fixture")

    val archiveFile = File(context.filesDir, "hvsc-cache/fake-update.7z")
    archiveFile.parentFile?.mkdirs()
    archiveFile.writeText("not-a-real-archive-body")

    val call = mock(PluginCall::class.java)
    `when`(call.getString("relativeArchivePath")).thenReturn("hvsc-cache/fake-update.7z")
    `when`(call.getString("mode")).thenReturn("update")
    `when`(call.getBoolean("resetLibrary", false)).thenReturn(false)
    `when`(call.getInt("progressEvery", 250)).thenReturn(250)
    `when`(call.getInt("dbBatchSize", 500)).thenReturn(500)
    `when`(call.getInt("minExpectedRows", 0)).thenReturn(0)
    `when`(call.getBoolean("debugHeapLogging", false)).thenReturn(false)

    val resolveLatch = CountDownLatch(1)
    val payloadHolder = arrayOfNulls<JSObject>(1)
    val rejectionHolder = arrayOfNulls<String>(1)
    doAnswer { invocation ->
              payloadHolder[0] = invocation.getArgument(0) as JSObject
              resolveLatch.countDown()
              null
            }
            .`when`(call)
            .resolve(any(JSObject::class.java))
    doAnswer { invocation ->
              rejectionHolder[0] = invocation.getArgument<String?>(0) ?: "(no message)"
              resolveLatch.countDown()
              null
            }
            .`when`(call)
            .reject(any(String::class.java), any(Exception::class.java))

    try {
      testablePlugin.ingestHvsc(call)

      // ingestHvsc runs its work on Dispatchers.IO (a real background thread)
      // and only hops to Dispatchers.Main to call call.resolve/reject - which
      // under Robolectric queues onto the shadow main looper instead of
      // running inline, so this thread (the JUnit runner thread, which
      // Robolectric treats as "main") must pump it explicitly. See the
      // withContext(...Dispatchers.Main) tests above for the same pattern.
      val deadline = System.currentTimeMillis() + 10_000
      while (resolveLatch.count > 0 && System.currentTimeMillis() < deadline) {
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
        Thread.sleep(10)
      }

      assertTrue(resolveLatch.await(0, TimeUnit.SECONDS))
      assertEquals(null, rejectionHolder[0])
      val payload = payloadHolder[0] ?: error("ingestHvsc never resolved a payload")

      assertEquals(1, payload.getInt("songsDeleted"))
      val deletedVirtualPaths = payload.getJSONArray("deletedVirtualPaths")
      assertEquals(1, deletedVirtualPaths.length())
      assertEquals("/MUSICIANS/T/Tester/Old.sid", deletedVirtualPaths.getString(0))
      assertTrue("deleted file must actually be removed from disk", !staleSong.exists())
    } finally {
      File(context.filesDir, "hvsc").deleteRecursively()
      File(context.filesDir, "hvsc-cache").deleteRecursively()
    }
  }

  private fun ingestUpdateResolving(
          extraction: ExtractionResult,
          progress: List<ExtractionProgress> = emptyList(),
          eventsOut: MutableList<JSObject>? = null,
  ): JSObject {
    val testablePlugin = TestableHvscIngestionPlugin()
    injectBridge(testablePlugin, context)
    testablePlugin.fakeExtractor = FakeHvscArchiveExtractor(extraction, progress)
    val archiveFile = File(context.filesDir, "hvsc-cache/fake-update.7z")
    archiveFile.parentFile?.mkdirs()
    archiveFile.writeText("not-a-real-archive-body")

    val call = mock(PluginCall::class.java)
    `when`(call.getString("relativeArchivePath")).thenReturn("hvsc-cache/fake-update.7z")
    `when`(call.getString("mode")).thenReturn("update")
    `when`(call.getBoolean("resetLibrary", false)).thenReturn(false)
    `when`(call.getInt("progressEvery", 250)).thenReturn(250)
    `when`(call.getInt("dbBatchSize", 500)).thenReturn(500)
    `when`(call.getInt("minExpectedRows", 0)).thenReturn(0)
    `when`(call.getBoolean("debugHeapLogging", false)).thenReturn(false)
    val payloadHolder = arrayOfNulls<JSObject>(1)
    doAnswer { invocation ->
              payloadHolder[0] = invocation.getArgument(0) as JSObject
              null
            }
            .`when`(call)
            .resolve(any(JSObject::class.java))

    testablePlugin.ingestHvsc(call)
    val deadline = System.currentTimeMillis() + 10_000
    while (payloadHolder[0] == null && System.currentTimeMillis() < deadline) {
      Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
      Thread.sleep(10)
    }
    eventsOut?.addAll(testablePlugin.progressEvents)
    return payloadHolder[0] ?: error("ingestHvsc never resolved a payload")
  }

  private val ingestedSongs =
          listOf(
                  ExtractedSong(
                          virtualPath = "/MUSICIANS/H/Hubbard_Rob/Stereo.sid",
                          fileName = "Stereo.sid",
                          songs = 5,
                          startSong = 3,
                          sidHeader = ByteArray(124) { (it * 7).toByte() },
                  ),
                  ExtractedSong(
                          virtualPath = "/MUSICIANS/Q/Quote\"d/Short.sid",
                          fileName = "Short.sid",
                          songs = null,
                          startSong = null,
                          sidHeader = "PSID".toByteArray(Charsets.US_ASCII),
                  ),
          )

  @Test
  fun `ingestHvsc reports an index of each ingested song's raw SID header`() {
    try {
      val payload =
              ingestUpdateResolving(fakeExtractionResult(emptyList()).copy(extractedSongs = ingestedSongs))

      assertEquals("hvsc/index/ingested-sid-headers.json", payload.getString("sidHeaderIndexPath"))
      val index = JSONObject(File(context.filesDir, payload.getString("sidHeaderIndexPath")!!).readText())
      assertEquals(ingestedSongs.size, index.length())
      ingestedSongs.forEach { song ->
        assertArrayEquals(song.sidHeader, Base64.getDecoder().decode(index.getString(song.virtualPath)))
      }
    } finally {
      File(context.filesDir, "hvsc").deleteRecursively()
      File(context.filesDir, "hvsc-cache").deleteRecursively()
    }
  }

  @Test
  fun `ingestHvsc reports the extraction of archive entries as extraction progress`() {
    // The counts are archive entries (directories and documents included), and the app shows them
    // as the unpack step. Reported as song parsing they credited the whole extraction to the song
    // details step and left unpacking with a duration of zero.
    try {
      val events = mutableListOf<JSObject>()
      ingestUpdateResolving(
              fakeExtractionResult(emptyList()),
              progress =
                      listOf(
                              ExtractionProgress(1, 1000, "/DOCUMENTS/readme.txt", 0),
                              ExtractionProgress(1000, 1000, "/MUSICIANS/A/Artist/Tiny.sid", 1),
                      ),
              eventsOut = events,
      )

      val stages = events.map { it.getString("stage") }
      assertFalse("entry progress must not be reported as parsing", stages.contains("sid_metadata_parsing"))
      val entryEvents = events.filter { it.has("totalCount") && it.getInt("totalCount") == 1000 }
      assertEquals(listOf("archive_extraction"), entryEvents.map { it.getString("stage") })

      // Once the last entry is out, the extractor copies the files into the library layout and deletes
      // its temporary tree, which took about 18 s on a Pixel 4 without an event. The next step starts
      // as soon as the last entry is reached instead of leaving the unpack step running.
      val lastEntryIndex = events.indexOfLast { it.has("totalCount") && it.getInt("totalCount") == 1000 }
      assertEquals("sid_enumeration", events[lastEntryIndex + 1].getString("stage"))
    } finally {
      File(context.filesDir, "hvsc").deleteRecursively()
      File(context.filesDir, "hvsc-cache").deleteRecursively()
    }
  }

  @Test
  fun `ingestHvsc reports organizing the extracted files as find songs progress with its own percent`() {
    // The files are moved into the library layout after the last archive entry is out. That work
    // used to be reported with no total, so the page kept showing the unpack step's 100%.
    try {
      val events = mutableListOf<JSObject>()
      ingestUpdateResolving(
              fakeExtractionResult(emptyList()),
              progress =
                      listOf(
                              ExtractionProgress(1000, 1000, "/MUSICIANS/A/Artist/Tiny.sid", 1),
                              ExtractionProgress(0, 800, null, 0, ExtractionPhase.ORGANIZING),
                              ExtractionProgress(200, 800, null, 150, ExtractionPhase.ORGANIZING),
                              ExtractionProgress(800, 800, null, 600, ExtractionPhase.ORGANIZING),
                      ),
              eventsOut = events,
      )

      val organizing =
              events.filter { it.getString("stage") == "sid_enumeration" && it.has("totalCount") }
      assertEquals(listOf(0, 200, 800), organizing.map { it.getInt("processedCount") })
      assertEquals(listOf(0, 25, 100), organizing.map { it.getInt("percent") })
      assertTrue(organizing.all { it.getInt("totalCount") == 800 })
      assertEquals(
              "organizing counts files, not archive entries",
              listOf("archive_extraction"),
              events.filter { it.has("totalCount") && it.getInt("totalCount") == 1000 }.map { it.getString("stage") },
      )
    } finally {
      File(context.filesDir, "hvsc").deleteRecursively()
      File(context.filesDir, "hvsc-cache").deleteRecursively()
    }
  }

  @Test
  fun `ingestHvsc update reports each database batch as progress`() {
    try {
      val events = mutableListOf<JSObject>()
      ingestUpdateResolving(
              fakeExtractionResult(emptyList()).copy(extractedSongs = ingestedSongs),
              eventsOut = events,
      )

      val inserts = events.filter { it.getString("stage") == "database_insertion" }
      assertEquals(0, inserts.first().getInt("processedCount"))
      assertEquals(ingestedSongs.size, inserts.last().getInt("processedCount"))
      assertEquals(ingestedSongs.size, inserts.last().getInt("totalCount"))
    } finally {
      File(context.filesDir, "hvsc").deleteRecursively()
      File(context.filesDir, "hvsc-cache").deleteRecursively()
    }
  }

  @Test
  fun `ingestHvsc still resolves without a header index when it cannot be written`() {
    try {
      File(context.filesDir, "hvsc").mkdirs()
      File(context.filesDir, "hvsc/index").writeText("a file where the index directory belongs")

      val payload =
              ingestUpdateResolving(fakeExtractionResult(emptyList()).copy(extractedSongs = ingestedSongs))

      assertFalse(payload.has("sidHeaderIndexPath"))
      assertEquals(0, payload.getInt("songsDeleted"))
    } finally {
      File(context.filesDir, "hvsc").deleteRecursively()
      File(context.filesDir, "hvsc-cache").deleteRecursively()
    }
  }
}

private class FakeHvscArchiveExtractor(
        private val result: ExtractionResult,
        private val progress: List<ExtractionProgress> = emptyList(),
) : HvscArchiveExtractor {
  override fun probe(archiveFile: File, mode: HvscArchiveMode, cancellationToken: AtomicBoolean): ArchiveProfile =
          result.profile

  override fun extract(
          archiveFile: File,
          outputDir: File,
          mode: HvscArchiveMode,
          cancellationToken: AtomicBoolean,
          memoryBudget: MemoryBudget,
          onProgress: (ExtractionProgress) -> Unit,
  ): ExtractionResult {
    progress.forEach(onProgress)
    return result
  }
}
