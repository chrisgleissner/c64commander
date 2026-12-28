/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

import android.app.Activity
import android.content.ComponentName
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.test.core.app.ApplicationProvider
import com.getcapacitor.Bridge
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import java.io.File
import java.io.FileNotFoundException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentMatchers.any
import org.mockito.ArgumentMatchers.anyString
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.mock
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
class GalleryPluginTest {
  /** Stands for the gallery, and for the document that the user chose. */
  class FakeProvider : ContentProvider() {
    val inserted = mutableListOf<ContentValues>()
    val updated = mutableListOf<ContentValues>()
    var deleted = 0
    var refuseInsert = false
    var refuseWrite = false
    var refusePublish = false
    lateinit var file: File

    override fun onCreate() = true
    override fun query(uri: Uri, p: Array<String>?, s: String?, a: Array<String>?, o: String?): Cursor? = null
    override fun getType(uri: Uri) = "image/png"
    override fun insert(uri: Uri, values: ContentValues?): Uri? {
      if (refuseInsert) return null
      inserted += ContentValues(values)
      return Uri.withAppendedPath(uri, "1")
    }
    override fun update(uri: Uri, values: ContentValues?, s: String?, a: Array<String>?): Int {
      updated += ContentValues(values)
      return if (refusePublish) 0 else 1
    }
    override fun delete(uri: Uri, s: String?, a: Array<String>?): Int = 1.also { deleted++ }
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
      if (refuseWrite) throw FileNotFoundException("disk full")
      return ParcelFileDescriptor.open(file, ParcelFileDescriptor.parseMode("rwt"))
    }
  }

  private val png = byteArrayOf(1, 2, 3, 4)
  private val plugin = GalleryPlugin()
  private val context: Context = ApplicationProvider.getApplicationContext()
  private lateinit var gallery: FakeProvider

  @Before
  fun setUp() {
    val bridge = mock(Bridge::class.java)
    `when`(bridge.context).thenReturn(context)
    Plugin::class.java.getDeclaredField("bridge").apply { isAccessible = true }.set(plugin, bridge)
    gallery = provider(MediaStore.AUTHORITY)
  }

  private fun provider(authority: String): FakeProvider =
      Robolectric.buildContentProvider(FakeProvider::class.java).create(authority).get().also {
        it.file = File.createTempFile("picture", ".png", context.cacheDir)
      }

  private class Call(val call: PluginCall, private val done: CountDownLatch, val resolved: () -> JSObject?, val error: () -> String?) {
    fun await() = assertTrue("the call did not finish", done.await(5, TimeUnit.SECONDS))
  }

  private fun call(vararg strings: Pair<String, String>): Call {
    val call = mock(PluginCall::class.java)
    strings.forEach { (key, value) -> `when`(call.getString(key)).thenReturn(value) }
    val done = CountDownLatch(1)
    var resolved: JSObject? = null
    var error: String? = null
    doAnswer { resolved = it.getArgument(0); done.countDown() }.`when`(call).resolve(any())
    doAnswer { error = it.getArgument(0); done.countDown() }.`when`(call).reject(anyString(), any(Exception::class.java))
    return Call(call, done, { resolved }, { error })
  }

  private fun saveCall() =
      call("filename" to "shot.png", "album" to "C64 Commander", "data" to Base64.encodeToString(png, Base64.NO_WRAP))

  @Test
  fun `adds the picture to the album of the app and shows it once it is complete`() {
    val save = saveCall()
    plugin.savePng(save.call)
    save.await()
    assertTrue(save.resolved()!!.getBoolean("saved") && save.resolved()!!.getBoolean("album"))
    val entry = gallery.inserted.single()
    assertEquals("shot.png", entry.getAsString(MediaStore.Images.Media.DISPLAY_NAME))
    assertEquals("image/png", entry.getAsString(MediaStore.Images.Media.MIME_TYPE))
    assertEquals("Pictures/C64 Commander", entry.getAsString(MediaStore.Images.Media.RELATIVE_PATH))
    assertEquals(1, entry.getAsInteger(MediaStore.Images.Media.IS_PENDING))
    assertEquals(0, gallery.updated.single().getAsInteger(MediaStore.Images.Media.IS_PENDING))
    assertArrayEquals(png, gallery.file.readBytes())
  }

  @Test
  fun `leaves no empty entry behind when writing fails`() {
    gallery.refuseWrite = true
    val save = saveCall()
    plugin.savePng(save.call)
    save.await()
    assertTrue(save.error()!!.contains("disk full"))
    assertEquals(1, gallery.deleted)
    assertTrue(gallery.updated.isEmpty())
  }

  @Test
  fun `rejects the save and deletes the pending entry when publishing updates no rows`() {
    gallery.refusePublish = true
    val save = saveCall()
    plugin.savePng(save.call)
    save.await()
    assertTrue(save.error()?.contains("did not publish") == true)
    assertEquals(1, gallery.deleted)
  }

  @Test
  fun `reports a gallery that takes no picture`() {
    gallery.refuseInsert = true
    val save = saveCall()
    plugin.savePng(save.call)
    save.await()
    assertTrue(save.error()!!.contains("did not accept"))
  }

  @Test
  fun `says so when an older phone has no way to choose a place`() {
    plugin.sdkInt = 28
    val save = saveCall()
    plugin.savePng(save.call)
    verify(save.call).reject("NO_PICKER_AVAILABLE")
    assertTrue(gallery.inserted.isEmpty())
  }

  @Test
  fun `asks an older phone where to save the picture`() {
    plugin.sdkInt = 28
    val picker = ComponentName("picker", "picker.Main")
    shadowOf(context.packageManager).run {
      addActivityIfNotPresent(picker)
      addIntentFilterForActivity(picker, IntentFilter(Intent.ACTION_CREATE_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        addCategory(Intent.CATEGORY_DEFAULT)
        addDataType("image/png")
      })
    }
    var asked: Intent? = null
    plugin.askWhere = { _, intent -> asked = intent }
    plugin.savePng(saveCall().call)
    assertEquals("shot.png", asked!!.getStringExtra(Intent.EXTRA_TITLE))
    assertTrue(gallery.inserted.isEmpty())
  }

  @Test
  fun `writes the document that the user chose`() {
    val documents = provider("documents")
    val save = saveCall()
    plugin.documentCreated(save.call, ActivityResult(Activity.RESULT_OK, Intent().setData(Uri.parse("content://documents/1"))))
    save.await()
    assertTrue(save.resolved()!!.getBoolean("saved"))
    assertFalse(save.resolved()!!.getBoolean("album"))
    assertArrayEquals(png, documents.file.readBytes())
  }

  @Test
  fun `a closed question is no failure`() {
    val save = saveCall()
    plugin.documentCreated(save.call, ActivityResult(Activity.RESULT_CANCELED, null))
    save.await()
    assertFalse(save.resolved()!!.getBoolean("saved"))
    plugin.documentCreated(null, ActivityResult(Activity.RESULT_CANCELED, null))
  }

  @Test
  fun savePngRejectsMissingFields() {
    for ((given, missing) in listOf(emptyList<String>() to "filename", listOf("filename") to "album", listOf("filename", "album") to "data")) {
      val save = call(*given.map { it to "x" }.toTypedArray())
      plugin.savePng(save.call)
      verify(save.call).reject("$missing is required")
    }
  }
}
