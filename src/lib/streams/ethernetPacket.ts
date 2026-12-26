/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** Wi-Fi sound reserves this length for Ethernet PCM. */
export const ETHERNET_SOUND_BYTES = 770;

/** The last two bytes of the header of a picture packet name its encoding, which is 0 over Ethernet. */
const PICTURE_ENCODING_AT = 10;

/** `EthernetPacket.kt` has the native twin. */
export const isEthernetPicture = (packet: Uint8Array): boolean =>
  packet.length === 780 && packet[PICTURE_ENCODING_AT] === 0 && packet[PICTURE_ENCODING_AT + 1] === 0;
