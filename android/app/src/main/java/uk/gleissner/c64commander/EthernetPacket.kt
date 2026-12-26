/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

/** Tells the packets of an Ethernet stream from those of a Wi-Fi stream. `ethernetPacket.ts` is the TypeScript twin. */
internal object EthernetPacket {
  /** Every packet of an Ethernet stream has one length. Those of a Wi-Fi stream can have it by chance. */
  const val SOUND_BYTES = 770
  const val PICTURE_BYTES = 780
  private const val PICTURE_ENCODING_AT = 10

  /**
   * A sound packet does not say what it is. One that decodes to the last bit as a block of the Wi-Fi stream is one:
   * plain sound does not do that.
   */
  fun isSound(data: ByteArray, offset: Int, length: Int): Boolean =
      length == SOUND_BYTES && WifiSoundPacket.decode(data, offset, length) == null

  /** The header of a picture packet names its encoding, which is 0 over Ethernet. */
  fun isPicture(data: ByteArray, offset: Int, length: Int): Boolean =
      length == PICTURE_BYTES && VicFormat.u16(data, offset + PICTURE_ENCODING_AT) == 0
}
