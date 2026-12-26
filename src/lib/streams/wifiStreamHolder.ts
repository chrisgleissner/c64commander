/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Who has a Wi-Fi stream of the C64. There is one of each kind, a start takes it from its receiver, and a stop ends it
 * for whoever has it. So the app looks at the list of streams before both.
 */

import type { C64API } from "@/lib/c64api";
import type { StopStreamOptions } from "@/lib/c64api/streamsApi";
import type { StreamName } from "./streamReceiver";

type StreamsApi = Pick<C64API, "listStreams" | "stopStream">;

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
