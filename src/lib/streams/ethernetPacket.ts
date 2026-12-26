/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { decodeWifiSoundPacket } from "./wifiSoundStream";

/** Every packet of an Ethernet stream has this length. Those of a Wi-Fi stream can have it by chance. */
const PACKET_BYTES = { audio: 770, video: 780 };

/** The last two bytes of the header of a picture packet name its encoding, which is 0 over Ethernet. */
const PICTURE_ENCODING_AT = 10;

/**
 * Whether a packet belongs to an Ethernet stream. `EthernetPacket.kt` is the native twin.
 *
 * A sound packet does not say what it is. One that decodes to the last bit as a block of the Wi-Fi stream is one:
 * plain sound does not do that.
 */
export const isEthernetPacket = (name: "audio" | "video", packet: Uint8Array): boolean => {
  if (packet.length !== PACKET_BYTES[name]) return false;
  if (name === "audio") return decodeWifiSoundPacket(packet) === null;
  return packet[PICTURE_ENCODING_AT] === 0 && packet[PICTURE_ENCODING_AT + 1] === 0;
};
