/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

import android.os.Process
import android.util.Log
import java.io.Closeable
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * Receives the video stream over Wi-Fi: joins packets on the receive thread, and decodes pictures on a thread of its
 * own, because one picture takes several milliseconds in which the socket has to be read.
 *
 * When decoding falls behind, only the newest picture is decoded, so the delay stays bounded. The others are reported
 * as skipped: they arrived, so they are not lost.
 */
internal class WifiVideoReceiver(private val presenter: VideoFramePresenter) : Closeable {
  private class Pending(val picture: WifiPictureCode, val dropped: Int, val lost: Int)

  private val collector = WifiPictureCollector()
  private val lock = ReentrantLock()
  private val changed = lock.newCondition()
  private val pending = ArrayDeque<Pending>()
  private var closed = false
  private var thread: Thread? = null

  val droppedPackets: Int
    get() = collector.droppedPackets

  val lostFrames: Int
    get() = collector.lostFrames

  /** Returns whether this packet completed a picture. */
  fun ingest(data: ByteArray, offset: Int, length: Int, arrivalNanos: Long): Boolean {
    val picture = collector.ingest(data, offset, length, arrivalNanos) ?: return false
    lock.withLock {
      if (closed) return false
      pending.addLast(Pending(picture, collector.droppedPackets, collector.lostFrames))
      changed.signal()
    }
    if (thread == null) thread = Thread(::decodeLoop, "c64u-wifi-picture").apply { isDaemon = true; start() }
    return true
  }

  override fun close() =
      lock.withLock {
        closed = true
        pending.clear()
        changed.signal()
      }

  private fun decodeLoop() {
    try {
      Process.setThreadPriority(Process.THREAD_PRIORITY_DISPLAY)
    } catch (error: Exception) {
      Log.d(TAG, "setThreadPriority ignored for the Wi-Fi picture", error)
    }
    val decoder = WifiPictureDecoder()
    val decoded = ByteArray(VicFormat.BYTES_PER_FRAME)
    // Lines that the device could not store keep the content of the picture before.
    val shown = ByteArray(VicFormat.BYTES_PER_FRAME)
    while (true) {
      val batch = takeAll() ?: return
      try {
        batch.dropLast(1).forEach { presenter.skip(it.picture.height, it.picture.arrivalNanos, it.dropped, it.lost) }
        val newest = batch.last()
        val picture = newest.picture
        if (!presenter.claimNext()) {
          presenter.skip(picture.height, picture.arrivalNanos, newest.dropped, newest.lost)
          continue
        }
        decoder.decode(picture.code, decoded)
        System.arraycopy(decoded, 0, shown, 0, picture.lines * VicFormat.BYTES_PER_LINE)
        presenter.show(shown, picture.height, picture.arrivalNanos, newest.dropped, newest.lost)
      } catch (error: Exception) {
        Log.w(TAG, "A Wi-Fi picture could not be shown; continuing", error)
      }
    }
  }

  private fun takeAll(): List<Pending>? =
      lock.withLock {
        while (pending.isEmpty() && !closed) changed.await()
        if (closed) null else pending.toList().also { pending.clear() }
      }

  private companion object {
    const val TAG = "WifiVideoReceiver"
  }
}
