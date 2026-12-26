/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getHttpStatusFromError, isAuthRequiredHttpStatus } from "@/lib/c64api/transportErrors";
import { addLog } from "@/lib/logging";
import { StreamInUseError, WifiStreamError, isNoEthernetError, logDetails } from "./streamLinkErrors";

/** The firmware's status for "No Operational Network Interface": its Ethernet port has no link or no address. */
const NO_ETHERNET_STATUS = 500;

export const PASSWORD_REFUSED = "The C64 did not accept the network password. Enter it, then try again.";

const describeWifiFailure = async (
  error: StreamInUseError | WifiStreamError,
  stream: "audio" | "video",
): Promise<string> => {
  try {
    return (await import("./wifiStreamFailure")).describeWifiStreamFailure(error, stream);
  } catch (loadError) {
    // A failure to load the text must not hide that the stream did not start.
    addLog("warn", "Live View: could not load the text for a refused Wi-Fi stream", logDetails(loadError));
    return `Could not tell the C64 to send its ${stream === "video" ? "picture" : "sound"} over Wi-Fi.`;
  }
};

/** The sentence the Live View card shows when the device refused to start a stream. */
export const describeStreamStartFailure = async (error: unknown, stream: "audio" | "video"): Promise<string> => {
  if (error instanceof StreamInUseError || error instanceof WifiStreamError) return describeWifiFailure(error, stream);
  if (isAuthRequiredHttpStatus(getHttpStatusFromError(error))) return PASSWORD_REFUSED;
  if (isNoEthernetError(error) || getHttpStatusFromError(error) === NO_ETHERNET_STATUS) {
    return "The C64's Ethernet port is not connected. Connect a cable, or allow Wi-Fi in the Live View settings.";
  }
  return `Could not tell the device to start streaming ${stream}.`;
};

/** The receiver on this side failed to open, so the device was never asked to stream. The native cause goes to the log. */
export const describeReceiverOpenFailure = (stream: "audio" | "video"): string =>
  `The app could not get ready to receive the ${stream} stream. Try again, or close and reopen the app.`;
