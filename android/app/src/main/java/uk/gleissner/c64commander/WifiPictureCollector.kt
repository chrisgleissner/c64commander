/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

/** The code of a complete picture. The device stored its first [lines] lines in time. */
internal class WifiPictureCode(val code: ByteArray, val lines: Int, val height: Int, val arrivalNanos: Long)

/**
 * Joins the packets of the Wi-Fi video stream to pictures, and counts what is missing.
 *
 * `wifiPictureCollector.ts` is the TypeScript twin. Every length and index of a packet is checked before its use.
 */
internal class WifiPictureCollector {
  /** Packets of the stream that did not arrive. */
  var droppedPackets = 0
    private set

  /** Pictures that did not arrive completely. Pictures that the device leaves out are not counted. */
  var lostFrames = 0
    private set

  /** Packets that do not follow the format. */
  var ignored = 0
    private set

  private var lastSeq = -1
  private var frame = -1
  private var frameStep = 1
  private var gapSinceFrame = false
  private var ended = false
  private var sawPal = false
  private var last = -1
  private var lines = 0
  private var arrivalNanos = 0L
  private var received = 0
  private val chunks = arrayOfNulls<ByteArray>(MAX_PACKETS_PER_PICTURE)

  fun ingest(data: ByteArray, offset: Int, length: Int, arrivalNanos: Long): WifiPictureCode? {
    val body = length - VicFormat.HEADER_BYTES
    if (body <= 0 || !followsFormat(data, offset, body)) {
      ignored++
      return null
    }
    val lineField = VicFormat.u16(data, offset + 4)
    val isLast = lineField and VicFormat.LAST_LINE_FLAG != 0
    val index = lineField and VicFormat.LAST_LINE_FLAG.inv()
    val linePairs = data[offset + 8].toInt() and 0xFF
    val late = noteSequence(VicFormat.u16(data, offset), VicFormat.u16(data, offset + 2))
    // The device could store no line of this picture. It repeats the frame number of the one before.
    if (isLast && linePairs == 0) return null

    val number = VicFormat.u16(data, offset + 2)
    if (number != frame) {
      if (frame >= 0 && !beginNextFrame(number)) return null
      frame = number
      clearPicture()
      this.arrivalNanos = arrivalNanos
    }
    if (ended || chunks[index] != null) return null
    if (late && droppedPackets > 0) droppedPackets--
    chunks[index] = data.copyOfRange(offset + VicFormat.HEADER_BYTES, offset + length)
    received++
    if (arrivalNanos < this.arrivalNanos) this.arrivalNanos = arrivalNanos
    if (isLast) {
      last = index
      lines = linePairs * 2
    }
    return if (last < 0 || received < last + 1) null else completePicture()
  }

  private fun followsFormat(data: ByteArray, offset: Int, body: Int): Boolean {
    val lineField = VicFormat.u16(data, offset + 4)
    val linePairs = data[offset + 8].toInt() and 0xFF
    return body <= PACKET_CODE_BYTES &&
        VicFormat.u16(data, offset + 10) == ENCODING &&
        VicFormat.u16(data, offset + 6) == VicFormat.WIDTH &&
        data[offset + 9].toInt() == VicFormat.BITS_PER_PIXEL &&
        lineField and VicFormat.LAST_LINE_FLAG.inv() < MAX_PACKETS_PER_PICTURE &&
        if (lineField and VicFormat.LAST_LINE_FLAG != 0) linePairs * 2 <= VicFormat.PAL_HEIGHT else body == PACKET_CODE_BYTES
  }

  /** Counts lost packets. Returns whether the packet is a late one, which was counted as lost before. */
  private fun noteSequence(seq: Int, number: Int): Boolean {
    if (lastSeq < 0) {
      lastSeq = seq
      return false
    }
    val step = (seq - lastSeq) and 0xFFFF
    val isNear = step <= MAX_PACKET_GAP || step >= 0x10000 - REORDER_WINDOW
    // A stream that starts again counts its packets from 0, while its picture numbers go on.
    val isNewer = frame >= 0 && (number - frame).toShort() > 0
    val hasRestarted = step != 1 && isNewer && seq <= MAX_PACKET_GAP && seq <= lastSeq
    if (!hasRestarted && step == 0) return false
    if (!hasRestarted && step >= 0x10000 - REORDER_WINDOW) return true
    lastSeq = seq
    val lost = if (hasRestarted) seq else if (isNear) step - 1 else 0
    if (lost > 0) {
      droppedPackets += lost
      gapSinceFrame = true
    }
    // A change between PAL and NTSC starts the stream again.
    if (hasRestarted || !isNear) sawPal = false
    return false
  }

  /** Counts the pictures lost before [next]. Returns false when [next] is a late packet of an older picture. */
  private fun beginNextFrame(next: Int): Boolean {
    val step = (next - frame).toShort().toInt()
    if (step < 0 && step >= -REORDER_WINDOW) return false
    if (!ended && received > 0) lostFrames++
    if (step in 1..MAX_PACKET_GAP) {
      if (gapSinceFrame) lostFrames += maxOf(0, Math.round(step.toDouble() / frameStep).toInt() - 1)
      else frameStep = step
    }
    gapSinceFrame = false
    return true
  }

  private fun completePicture(): WifiPictureCode? {
    ended = true
    var size = 0
    for (index in 0..last) {
      val chunk = chunks[index]
      if (chunk == null) {
        lostFrames++
        return null
      }
      size += chunk.size
    }
    val code = ByteArray(size)
    for (index in 0..last) {
      val chunk = chunks[index]!!
      System.arraycopy(chunk, 0, code, index * PACKET_CODE_BYTES, chunk.size)
    }
    if (lines > VicFormat.NTSC_HEIGHT) sawPal = true
    return WifiPictureCode(code, lines, if (sawPal) VicFormat.PAL_HEIGHT else VicFormat.NTSC_HEIGHT, arrivalNanos)
  }

  private fun clearPicture() {
    chunks.fill(null)
    received = 0
    last = -1
    lines = 0
    ended = false
  }

  companion object {
    private const val ENCODING = 2
    private const val PACKET_CODE_BYTES = 1440
    private const val PALETTE_ENCODING = 1
    private const val PALETTE_LINE = 239
    private const val PALETTE_PACKET_BYTES = 60

    /** A picture of random pixels takes about 54,000 bytes, so no picture has more packets than this. */
    private const val MAX_PACKETS_PER_PICTURE = 48

    /** A packet or a frame this far behind the newest one is late; one further away belongs to a new stream. */
    private const val REORDER_WINDOW = 8

    /** A packet number further ahead than this belongs to a new stream. */
    private const val MAX_PACKET_GAP = 1000

    fun isPicturePacket(data: ByteArray, offset: Int, length: Int): Boolean =
        length > VicFormat.HEADER_BYTES && VicFormat.u16(data, offset + 10) == ENCODING

    /** The packet beside the picture that carries the 16 colors of the device. */
    fun isPalettePacket(data: ByteArray, offset: Int, length: Int): Boolean =
        length == PALETTE_PACKET_BYTES &&
            VicFormat.u16(data, offset + 10) == PALETTE_ENCODING &&
            VicFormat.u16(data, offset + 4) == PALETTE_LINE
  }
}
