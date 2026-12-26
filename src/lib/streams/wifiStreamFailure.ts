/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { StreamInUseError, type WifiStreamError, type WifiStreamRefusal } from "./streamLinkErrors";
import { STREAM_LINK_LABELS } from "./streamLink";
import { PASSWORD_REFUSED } from "./streamStartFailure";

const WIFI_REFUSALS: Record<Exclude<WifiStreamRefusal, "other">, string> = {
  firmware: "The C64's firmware cannot send Live View over Wi-Fi yet. Update the firmware, or use an Ethernet cable.",
  hardware: "This C64 cannot send Live View over Wi-Fi. Use an Ethernet cable.",
  "not-connected": "The C64 is not on Wi-Fi. Connect it to Wi-Fi, or use an Ethernet cable.",
  unreachable:
    "The C64 did not find this device on the Wi-Fi. Check that both are on the same network, then try again.",
  password: PASSWORD_REFUSED,
  format:
    "The C64 sends the stream in a format that this app cannot read. Update the app, and then the C64's firmware.",
  "no-address":
    "The app does not know its own address on the Wi-Fi, which the C64 needs. Check the Wi-Fi of this device.",
};

const WIFI_REFUSALS_WITHOUT_ETHERNET: Partial<typeof WIFI_REFUSALS> = {
  firmware:
    "The C64 has no Ethernet connection, and its firmware cannot send Live View over Wi-Fi. Connect a cable, or update the firmware.",
  hardware: "The C64 has no Ethernet connection, and it cannot send Live View over Wi-Fi. Connect an Ethernet cable.",
  "not-connected": "The C64 has neither an Ethernet nor a Wi-Fi connection that Live View can use.",
};

const WHAT = { video: "picture", audio: "sound", debug: "debug stream" };

const describeStreamInUse = ({ stream, receiver, link, sending, details }: StreamInUseError): string => {
  const here = STREAM_LINK_LABELS[link];
  const other = STREAM_LINK_LABELS[link === "wifi" ? "ethernet" : "wifi"];
  const what = WHAT[sending];
  if (details.otherReceiver) {
    return `The C64 is sending its ${what} to other devices: over ${here} to ${receiver}, and over ${other} to ${details.otherReceiver}. Only the one over ${here} would end.`;
  }
  const limit = sending === stream ? "it can send to only one at a time" : `its ${WHAT[stream]} would end that`;
  const free = details.otherIsFree ? ` ${other} is free.` : "";
  return `The C64 is sending its ${what} over ${here} to another device (${receiver}), and ${limit}.${free}`;
};

/** What the user reads when a stream did not start because of its receiver, or did not start over Wi-Fi. */
export const describeStreamRefusal = (
  error: StreamInUseError | WifiStreamError,
  stream: "audio" | "video" = "video",
): string => {
  if (error instanceof StreamInUseError) return describeStreamInUse(error);
  const what = WHAT[stream];
  if (error.endedReceiver) {
    return `The C64 ended the stream to ${error.endedReceiver}, but could not send its ${what} here. Try again.`;
  }
  if (error.refusal === "other") return `Could not tell the C64 to send its ${what} over Wi-Fi.`;
  return (error.noEthernet && WIFI_REFUSALS_WITHOUT_ETHERNET[error.refusal]) || WIFI_REFUSALS[error.refusal];
};
