/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

/** The layout of a VIC frame, whichever link it comes over (see `src/lib/streams/vicDecode.ts`). */
internal object VicFormat {
  const val HEADER_BYTES = 12
  const val WIDTH = 384
  const val BYTES_PER_LINE = WIDTH / 2
  const val PAL_HEIGHT = 272
  const val NTSC_HEIGHT = 240
  const val BYTES_PER_FRAME = BYTES_PER_LINE * PAL_HEIGHT
  const val LINES_PER_PACKET = 4
  const val BITS_PER_PIXEL = 4
  const val LAST_LINE_FLAG = 0x8000

  /** Little-endian. The caller has checked the length. */
  fun u16(data: ByteArray, index: Int): Int =
      (data[index].toInt() and 0xFF) or ((data[index + 1].toInt() and 0xFF) shl 8)
}
