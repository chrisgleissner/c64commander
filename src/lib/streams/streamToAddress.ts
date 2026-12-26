/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getC64API } from "@/lib/c64api";
import { loadStreamLinkMode, loadWifiStreamOptions } from "@/lib/config/streamLinkSettings";
import { addLog } from "@/lib/logging";
import type { StreamLink } from "./streamLink";
import {
  StreamInUseError,
  WifiStreamError,
  firstAnswer,
  isNoEthernetError,
  wifiStreamRefusal,
} from "./streamLinkErrors";
import { isHostResolveError, isMulticastDestination } from "./unicastStart";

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
  const holder = (await listWifiStreams(stream))[0]?.ip.replace(/:\d+$/, "");
  if (holder && holder !== destination.replace(/:\d+$/, "")) throw new StreamInUseError(stream, holder);
  try {
    await getC64API().startWifiStream(stream, destination, loadWifiStreamOptions());
  } catch (error) {
    throw new WifiStreamError(wifiStreamRefusal(error), noEthernet, error);
  }
};

/** Stops a stream on the link that it runs over, or on both. */
export const stopStreamOnEveryLink = async (stream: "video" | "audio" | "debug"): Promise<void> => {
  const overWifi = stream === "debug" ? [] : await listWifiStreams(stream);
  if (overWifi.length > 0) await getC64API().stopStream(stream, { link: "wifi" });
  await getC64API().stopStream(stream);
};

const listWifiStreams = async (stream: "video" | "audio") => {
  try {
    const running = await getC64API().listStreams();
    return running.filter((entry) => entry.stream === stream && entry.interface === "wifi");
  } catch (error) {
    addLog("info", "Streams: the C64 did not list its streams", {
      stream,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
};
