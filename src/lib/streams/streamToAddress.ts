/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getC64API } from "@/lib/c64api";
import { loadStreamLinkMode, loadWifiStreamOptions } from "@/lib/config/streamLinkSettings";
import { targetOfLiveView } from "./leftoverDeviceStreams";
import { findHolder, findStreams, holderName } from "./streamHolder";
import type { StreamLink } from "./streamLink";
import {
  StreamInUseError,
  WifiStreamError,
  firstAnswer,
  isNoEthernetError,
  wifiStreamRefusal,
} from "./streamLinkErrors";
import { checkStart, confirmStart } from "./streamStartCheck";
import { isHostResolveError, isMulticastDestination } from "./unicastStart";

type AnyStream = "video" | "audio" | "debug";

/**
 * Sends a stream of the C64 to an address that the user typed in, over the link that Live View would take. The debug
 * stream exists over Ethernet only. Returns the link that the stream took.
 */
export const startStreamTo = async (stream: AnyStream, destination: string): Promise<StreamLink> => {
  const mode = stream === "debug" ? "ethernet" : loadStreamLinkMode();
  let ethernetError: unknown = null;
  if (mode !== "wifi") {
    try {
      const wanted = { stream, link: "ethernet" as const, target: destination };
      const { isRunning } = await checkStart(wanted);
      if (!isRunning) {
        await getC64API().startStream(stream, destination);
        await confirmStart(wanted);
      }
      return "ethernet";
    } catch (error) {
      const wifiMayHelp = isNoEthernetError(error) || isHostResolveError(error) || error instanceof StreamInUseError;
      if (mode === "ethernet" || !wifiMayHelp) throw error;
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
    throw new Error("Over Wi-Fi the C64 sends to one device only. Enter the address of that device.");
  }
  try {
    await checkStart({ stream, link: "wifi", target: destination });
    await getC64API().startWifiStream(stream, destination, loadWifiStreamOptions());
    await confirmStart({ stream, link: "wifi", target: destination });
  } catch (error) {
    if (error instanceof StreamInUseError) throw error;
    throw new WifiStreamError(wifiStreamRefusal(error), noEthernet, error);
  }
};

/** A receiver that a message has named, on the link that it was named for. */
export interface NamedReceiver {
  receiver: string;
  link: StreamLink;
}

/**
 * Stops a stream to `destination` on every link that it runs over. A stream of another receiver goes on, and is reported
 * with a {@link StreamInUseError}, unless it is the one that the user was told about. Firmware without a list of streams
 * gets the stop of its Ethernet stream.
 */
export const stopStreamOnEveryLink = async (
  stream: AnyStream,
  destination: string,
  mayEnd: NamedReceiver | null = null,
): Promise<void> => {
  const api = getC64API();
  const streams = await findStreams(api);
  if (streams === null) {
    await api.stopStream(stream);
    return;
  }
  let inUse: StreamInUseError | null = null;
  for (const link of ["ethernet", "wifi"] as const) {
    const holder = findHolder(streams, stream, link);
    if (!holder) continue;
    const name = holderName(holder.ip, destination);
    const wasNamed = mayEnd?.link === link && mayEnd.receiver === name;
    const isOurs =
      holder.stream === stream &&
      (holder.ip === destination || (stream !== "debug" && holder.ip === targetOfLiveView(stream, link)));
    if (isOurs || wasNamed) await api.stopStream(holder.stream, link === "wifi" ? { link } : {});
    else if (holder.stream === stream) inUse ??= new StreamInUseError(stream, name, link);
  }
  if (inUse) throw inUse;
};
