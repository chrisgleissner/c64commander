/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Who has a stream of the C64. There is one of each kind on each link, a start takes it from its receiver, and a stop
 * ends it for whoever has it. So the app looks at the list of streams first, where the C64 has one.
 */

import type { C64API } from "@/lib/c64api";
import type { StopStreamOptions } from "@/lib/c64api/streamsApi";
import type { StreamLink } from "./streamLink";
import { wifiStreamRefusal } from "./streamLinkErrors";
import type { StreamName } from "./streamReceiver";

type StreamsApi = Pick<C64API, "listStreams" | "stopStream">;

/** A stream as this app asked for it: `target` is its receiver, as `address:port`. */
export interface OwnStream {
  link: StreamLink;
  target: string;
}

const addressOf = (receiver: string): string => receiver.replace(/:\d+$/, "");

/** The Wi-Fi stream that runs, with its receiver as `address:port`. Rejects when the C64 does not list its streams. */
export const findWifiStream = async (api: StreamsApi, stream: StreamName, options?: StopStreamOptions) => {
  const running = await api.listStreams(options);
  return running.find((entry) => entry.stream === stream && entry.interface === "wifi") ?? null;
};

/** Another receiver as the user knows it: by its address, or with its port when it is on the same device as `target`. */
export const holderName = (receiver: string, target: string): string =>
  addressOf(receiver) === addressOf(target) ? receiver : addressOf(receiver);

/** Ends the Wi-Fi stream to `target`, and leaves one that another receiver has taken over since. */
export const stopOwnWifiStream = async (
  api: StreamsApi,
  stream: StreamName,
  target: string,
  options: StopStreamOptions = {},
): Promise<void> => {
  const running = await findWifiStream(api, stream, options);
  if (running?.ip === target) await api.stopStream(stream, { ...options, link: "wifi" });
};

/** Whether the error of a request for the list of streams says that this firmware has no such list. */
export const hasNoStreamList = (error: unknown): boolean => ["firmware", "hardware"].includes(wifiStreamRefusal(error));

/**
 * Ends an Ethernet stream some time after this app had it, unless it goes to another receiver by now. A C64 without a
 * list of streams is told to stop, because its stream would run on otherwise.
 */
export const stopOwnEthernetStream = async (
  api: StreamsApi,
  stream: StreamName,
  target: string,
  options: StopStreamOptions = {},
): Promise<void> => {
  try {
    const running = await api.listStreams(options);
    if (!running.some((entry) => entry.stream === stream && entry.interface === "ethernet" && entry.ip === target)) {
      return;
    }
  } catch (error) {
    if (!hasNoStreamList(error)) throw error;
  }
  await api.stopStream(stream, options);
};
