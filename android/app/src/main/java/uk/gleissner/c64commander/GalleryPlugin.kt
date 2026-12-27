/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.util.Log
import androidx.activity.result.ActivityResult
import androidx.annotation.RequiresApi
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.IOException
import java.util.concurrent.Executors

/**
 * Saves a picture of the app where the user finds it, without a storage permission.
 *
 * From Android 10 on an app may add pictures of its own to the gallery. Before that it would need access to the whole
 * storage, so there the system asks the user where to save the file.
 */
@CapacitorPlugin(name = "Gallery")
class GalleryPlugin : Plugin() {
  private val executor = Executors.newSingleThreadExecutor()

  // Test seams.
  internal var sdkInt = Build.VERSION.SDK_INT
  internal var askWhere: (PluginCall, Intent) -> Unit = { call, intent ->
    startActivityForResult(call, intent, "documentCreated")
  }

  @PluginMethod
  fun savePng(call: PluginCall) {
    val filename = call.getString("filename") ?: return call.reject("filename is required")
    val album = call.getString("album") ?: return call.reject("album is required")
    if (call.getString("data") == null) return call.reject("data is required")
    if (sdkInt < Build.VERSION_CODES.Q) {
      val intent =
        Intent(Intent.ACTION_CREATE_DOCUMENT)
          .addCategory(Intent.CATEGORY_OPENABLE)
          .setType(PNG)
          .putExtra(Intent.EXTRA_TITLE, filename)
      // A handset may have no document picker, and starting one that is missing ends the process.
      if (intent.resolveActivity(context.packageManager) == null) return call.reject("NO_PICKER_AVAILABLE")
      askWhere(call, intent)
      return
    }
    finish(call, album = true) { bytes -> addToGallery(filename, album, bytes) }
  }

  @ActivityCallback
  fun documentCreated(call: PluginCall?, result: ActivityResult) {
    if (call == null) return
    val target = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || target == null) {
      call.resolve(JSObject().put("saved", false).put("album", false))
      return
    }
    finish(call, album = false) { bytes -> write(target, bytes) }
  }

  private fun finish(call: PluginCall, album: Boolean, save: (ByteArray) -> Unit) =
    executor.execute {
      try {
        save(Base64.decode(call.getString("data"), Base64.DEFAULT))
        call.resolve(JSObject().put("saved", true).put("album", album))
      } catch (error: Exception) {
        Log.w(TAG, "Saving the picture failed", error)
        call.reject("Saving the picture failed: ${error.message}", error)
      }
    }

  @RequiresApi(Build.VERSION_CODES.Q)
  private fun addToGallery(filename: String, album: String, bytes: ByteArray) {
    val resolver = context.contentResolver
    val values =
      ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, filename)
        put(MediaStore.Images.Media.MIME_TYPE, PNG)
        put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/$album")
        put(MediaStore.Images.Media.IS_PENDING, 1)
      }
    val target =
      resolver.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values)
        ?: throw IOException("The gallery did not accept a new picture")
    try {
      write(target, bytes)
      val published =
        resolver.update(target, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
      if (published == 0) throw IOException("The gallery did not publish the picture at $target")
    } catch (error: Exception) {
      // An entry without a picture would stay behind, hidden from the user.
      resolver.delete(target, null, null)
      throw error
    }
  }

  private fun write(target: Uri, bytes: ByteArray) {
    val output = context.contentResolver.openOutputStream(target) ?: throw IOException("The file could not be opened")
    output.use { it.write(bytes) }
  }

  override fun handleOnDestroy() {
    super.handleOnDestroy()
    // A save that has begun is completed; only new ones are refused.
    executor.shutdown()
  }

  private companion object {
    const val TAG = "GalleryPlugin"
    const val PNG = "image/png"
  }
}
