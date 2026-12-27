/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

/** The two packet formats of an Ethernet stream. `ethernetPacket.ts` is the TypeScript twin. */
internal object EthernetPacket {
  /** Wi-Fi sound reserves this length for Ethernet PCM. */
  const val SOUND_BYTES = 770
  const val PICTURE_BYTES = 780
  private const val PICTURE_ENCODING_AT = 10

  /** The header of a picture packet names its encoding, which is 0 over Ethernet. */
  fun isPicture(data: ByteArray, offset: Int, length: Int): Boolean =
      length == PICTURE_BYTES && VicFormat.u16(data, offset + PICTURE_ENCODING_AT) == 0
}
