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

class WifiPictureDecoderTest {
  private val frame = ByteArray(VicFormat.BYTES_PER_FRAME)

  private fun hashOf(decoder: WifiPictureDecoder, code: ByteArray): String {
    decoder.decode(code, frame)
    return WifiStreamTestData.sha256(WifiStreamTestData.colorNumbers(frame))
  }

  @Test
  fun `decodes the shared vectors exactly and carries nothing from one picture to the next`() {
    val vectors = WifiStreamTestData.pictures
    assertTrue(vectors.size >= 3)
    val decoder = WifiPictureDecoder()
    for (vector in vectors + vectors.reversed()) {
      assertEquals(vector.name, vector.sha256, hashOf(decoder, vector.code))
    }
  }

  @Test
  fun `decodes any bytes to colors without reading past the code`() {
    val decoder = WifiPictureDecoder()
    for (length in intArrayOf(0, 1, 2, 3, 50, 1440)) {
      decoder.decode(ByteArray(length) { (it * 37 + length).toByte() }, frame)
    }
  }
}
