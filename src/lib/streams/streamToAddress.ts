/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getC64API } from "@/lib/c64api";
import { loadStreamLinkMode, loadWifiStreamOptions } from "@/lib/config/streamLinkSettings";
import { wifiTargetOfLiveView } from "./leftoverDeviceStreams";
import type { StreamLink } from "./streamLink";
import {
  StreamInUseError,
  WifiStreamError,
  firstAnswer,
  isNoEthernetError,
  wifiStreamRefusal,
} from "./streamLinkErrors";
import { isHostResolveError, isMulticastDestination } from "./unicastStart";
import { findWifiStream, holderName } from "./wifiStreamHolder";

/**
 * Sends a stream of the C64 to an address that the user typed in, over the link that Live View would take. The debug
 * stream exists over Ethernet only. Returns the link that the stream took.
 */
export const startStreamTo = async (stream: "video" | "audio" | "debug", destination: string): Promise<StreamLink> => {
  const mode = stream === "debug" ? "ethernet" : loadStreamLinkMode();
  let ethernetError: unknown = null;
  if (mode !== "wifi") {
    try {
      await getC64API().startStream(stream, destination);
      return "ethernet";
    } catch (error) {
      if (mode === "ethernet" || !(isNoEthernetError(error) || isHostResolveError(error))) throw error;
      ethernetError = error;
    }
  }
  if (stream !== "debug") {
    try {
      await startOverWifi(stream, destination, isNoEthernetError(ethernetError));
    } catch (error) {
      throw ethernetError ? firstAnswer(ethernetError, error) : error;
    }
  }
  return "wifi";
};

const startOverWifi = async (stream: "video" | "audio", destination: string, noEthernet: boolean) => {
  if (isMulticastDestination(destination)) {
    throw new Error("Over Wi-Fi the C64 sends to one receiver only. Enter the address of the receiver.");
  }
  try {
    const receiver = await findReceiver(stream);
    if (receiver && receiver !== destination) throw new StreamInUseError(stream, holderName(receiver, destination));
    await getC64API().startWifiStream(stream, destination, loadWifiStreamOptions());
  } catch (error) {
    if (error instanceof StreamInUseError) throw error;
    throw new WifiStreamError(wifiStreamRefusal(error), noEthernet, error);
  }
};

/**
 * Stops a stream to `destination` on the link that it runs over, or on both. A Wi-Fi stream of another receiver goes on,
 * and is reported with a {@link StreamInUseError}, unless it is the receiver `mayEnd` that the user was told about.
 */
export const stopStreamOnEveryLink = async (
  stream: "video" | "audio" | "debug",
  destination: string,
  mayEnd: string | null = null,
): Promise<void> => {
  await getC64API().stopStream(stream);
  if (stream === "debug") return;
  const receiver = await findReceiver(stream);
  if (receiver === null) return;
  const name = holderName(receiver, destination);
  const isOurs = receiver === destination || receiver === wifiTargetOfLiveView(stream);
  if (!isOurs && name !== mayEnd) throw new StreamInUseError(stream, name);
  await getC64API().stopStream(stream, { link: "wifi" });
};

/** The receiver of a Wi-Fi stream, or null when there is none or the C64 has no such streams. */
const findReceiver = async (stream: "video" | "audio"): Promise<string | null> => {
  try {
    return (await findWifiStream(getC64API(), stream))?.ip ?? null;
  } catch (error) {
    if (!["firmware", "hardware"].includes(wifiStreamRefusal(error))) throw error;
    return null;
  }
};
