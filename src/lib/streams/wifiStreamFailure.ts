/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { StreamInUseError, type WifiStreamError, type WifiStreamRefusal } from "./streamLinkErrors";
import { PASSWORD_REFUSED } from "./streamStartFailure";

const WIFI_REFUSALS: Record<Exclude<WifiStreamRefusal, "other">, string> = {
  firmware: "The C64's firmware cannot send Live View over Wi-Fi yet. Update the firmware, or use an Ethernet cable.",
  hardware: "This C64 cannot send Live View over Wi-Fi. Use an Ethernet cable.",
  "not-connected": "The C64 is not on Wi-Fi. Connect it to Wi-Fi, or use an Ethernet cable.",
  unreachable:
    "The C64 did not find this device on the Wi-Fi. Check that both are on the same network, then try again.",
  password: PASSWORD_REFUSED,
  "no-address":
    "The app does not know its own address on the Wi-Fi, which the C64 needs. Check the Wi-Fi of this device.",
};

const WIFI_REFUSALS_WITHOUT_ETHERNET: Partial<typeof WIFI_REFUSALS> = {
  firmware:
    "The C64 has no Ethernet connection, and its firmware cannot send Live View over Wi-Fi. Connect a cable, or update the firmware.",
  hardware: "The C64 has no Ethernet connection, and it cannot send Live View over Wi-Fi. Connect an Ethernet cable.",
  "not-connected": "The C64 has neither an Ethernet nor a Wi-Fi connection that Live View can use.",
};

/** What the user reads when a stream over Wi-Fi did not start. */
export const describeWifiStreamFailure = (
  error: StreamInUseError | WifiStreamError,
  stream: "audio" | "video",
): string => {
  const what = stream === "video" ? "picture" : "sound";
  if (error instanceof StreamInUseError) {
    return `The C64 is sending its ${what} over Wi-Fi to another device (${error.receiver}), and it can send to only one at a time.`;
  }
  if (error.endedReceiver) {
    return `The C64 ended the stream to ${error.endedReceiver}, but could not send its ${what} here. Try again.`;
  }
  if (error.refusal === "other") return `Could not tell the C64 to send its ${what} over Wi-Fi.`;
  return (error.noEthernet && WIFI_REFUSALS_WITHOUT_ETHERNET[error.refusal]) || WIFI_REFUSALS[error.refusal];
};
