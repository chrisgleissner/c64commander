/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getHttpStatusFromError, isAuthRequiredHttpStatus } from "@/lib/c64api/transportErrors";
import { StreamInUseError, WifiStreamError, isNoEthernetError, type WifiStreamRefusal } from "./streamLinkErrors";

/** The firmware's status for "No Operational Network Interface": its Ethernet port has no link or no address. */
const NO_ETHERNET_STATUS = 500;

const PASSWORD_REFUSED = "The C64 did not accept the network password. Enter it, then try again.";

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

/** The sentence the Live View card shows when the device refused to start a stream. */
export const describeStreamStartFailure = (error: unknown, stream: "audio" | "video"): string => {
  if (error instanceof StreamInUseError) {
    return `The C64 is sending its ${stream === "video" ? "picture" : "sound"} over Wi-Fi to another device (${error.receiver}), and it can send to only one at a time.`;
  }
  if (error instanceof WifiStreamError && error.endedReceiver) {
    return `The C64 ended the stream to ${error.endedReceiver}, but could not send its ${stream === "video" ? "picture" : "sound"} here. Try again.`;
  }
  if (error instanceof WifiStreamError) {
    if (error.refusal === "other")
      return `Could not tell the C64 to send its ${stream === "video" ? "picture" : "sound"} over Wi-Fi.`;
    return (error.noEthernet && WIFI_REFUSALS_WITHOUT_ETHERNET[error.refusal]) || WIFI_REFUSALS[error.refusal];
  }
  if (isAuthRequiredHttpStatus(getHttpStatusFromError(error))) return PASSWORD_REFUSED;
  if (isNoEthernetError(error) || getHttpStatusFromError(error) === NO_ETHERNET_STATUS) {
    return "The C64's Ethernet port is not connected. Connect a cable, or allow Wi-Fi in the Live View settings.";
  }
  return `Could not tell the device to start streaming ${stream}.`;
};

/** The receiver on this side failed to open, so the device was never asked to stream. The native cause goes to the log. */
export const describeReceiverOpenFailure = (stream: "audio" | "video"): string =>
  `The app could not get ready to receive the ${stream} stream. Try again, or close and reopen the app.`;
