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
import { getConnectionSnapshot } from "@/lib/connection/connectionManager";
import type { StreamLink } from "./streamLink";
import { wifiStreamRefusal } from "./streamLinkErrors";
import type { StreamName } from "./streamReceiver";

type StreamsApi = Pick<C64API, "listStreams" | "stopStream" | "getDeviceHost">;

/** A stream as this app asked for it: `target` is its receiver, as `address:port`. */
export interface OwnStream {
  link: StreamLink;
  target: string;
  /** Set for a repeated stop, which older firmware does not get, because nobody knows whose stream it would end. */
  onlyIfListed?: boolean;
}

const addressOf = (receiver: string): string => receiver.replace(/:\d+$/, "");

export const sameAddress = (receiver: string, other: string): boolean => addressOf(receiver) === addressOf(other);

/** Whether each C64 has a list of streams: null, or the refusal of firmware without one. */
const lists = new Map<string, { of: string; refusal: unknown }>();
/** The first request to each C64. Others wait for it, so that two streams do not ask older firmware twice. */
const firstRequests = new Map<string, Promise<unknown>>();

/** The C64s that have listed their streams since the app was opened, with the firmware that did it. */
const listed = new Map<string, string | undefined>();

export const forgetStreamListsForTests = (): void => {
  listed.clear();
  lists.clear();
  firstRequests.clear();
};

/** Changes with an outage, after which the C64 can have other firmware, and with the firmware itself. */
const stateOfC64 = (): string => {
  const { lastTransitionAtMs, deviceInfo } = getConnectionSnapshot();
  return `${lastTransitionAtMs} ${deviceInfo?.firmware_version}`;
};

const firmware = (): string | undefined => getConnectionSnapshot().deviceInfo?.firmware_version;

/** Whether the C64 has listed its streams since the app was opened, so that it can have Wi-Fi streams. */
export const hasListedStreams = (host: string): boolean => listed.has(host);

/**
 * The streams that run. A C64 without such a list is asked once, and its refusal is thrown again after that. A list that
 * was there before cannot be missing because of old firmware, so that is a failed request and not an answer.
 */
export const listStreams = async (api: StreamsApi, options?: StopStreamOptions) => {
  const host = api.getDeviceHost();
  const first = firstRequests.get(host);
  if (first && lists.get(host)?.of !== stateOfC64()) await first;
  const known = lists.get(host);
  if (known?.of === stateOfC64() && known.refusal) throw known.refusal;
  const request = api.listStreams(options);
  const answered = request.then(
    () => {
      listed.set(host, firmware());
      lists.set(host, { of: stateOfC64(), refusal: null });
    },
    (error) => {
      if (!hasNoStreamList(error)) return;
      if (listed.has(host) && listed.get(host) === firmware()) {
        throw new Error("The C64 did not list its streams", { cause: error });
      }
      listed.delete(host);
      lists.set(host, { of: stateOfC64(), refusal: error });
    },
  );
  if (known?.of !== stateOfC64())
    firstRequests.set(
      host,
      answered.catch(() => undefined),
    );
  await answered;
  return request;
};

/** Whether the C64 has answered with a list of its streams since the last outage, so that nothing has to be guessed. */
export const tellsItsStreams = (host: string): boolean => {
  const known = lists.get(host);
  return known?.of === stateOfC64() && known.refusal === null;
};

/** False for firmware without a list of streams, which has no Wi-Fi streams either. */
export const hasStreamList = async (api: StreamsApi): Promise<boolean> => {
  try {
    await listStreams(api);
    return true;
  } catch (error) {
    return !hasNoStreamList(error);
  }
};

type Streams = Awaited<ReturnType<C64API["listStreams"]>>;
type AnyStream = Streams[number]["stream"];

/** The streams that run, or null from firmware that cannot tell. */
export const findStreams = async (api: StreamsApi, options?: StopStreamOptions): Promise<Streams | null> => {
  try {
    return await listStreams(api, options);
  } catch (error) {
    if (hasNoStreamList(error)) return null;
    throw error;
  }
};

/** The entry that a start of `stream` over `link` replaces. Over Ethernet the C64 sends either picture or debug data. */
export const findHolder = (streams: Streams, stream: AnyStream, link: StreamLink): Streams[number] | null =>
  streams.find(
    (entry) =>
      entry.interface === link &&
      (entry.stream === stream || (link === "ethernet" && entry.stream !== "audio" && stream !== "audio")),
  ) ?? null;

/** Another receiver as the user knows it: by its address, or with its port when it is on the same device as `target`. */
export const holderName = (receiver: string, target: string): string =>
  sameAddress(receiver, target) ? receiver : addressOf(receiver);

/** Whether the error of a request for the list of streams says that this firmware has no such list. */
export const hasNoStreamList = (error: unknown): boolean => ["firmware", "hardware"].includes(wifiStreamRefusal(error));

/**
 * Ends a stream of this app, and leaves one that another receiver has by now. A C64 without a list of streams is told
 * to stop its Ethernet stream, because that would run on otherwise.
 */
export const stopOwnStream = async (
  api: StreamsApi,
  stream: StreamName,
  { link, target, onlyIfListed }: OwnStream,
  options: StopStreamOptions = {},
): Promise<void> => {
  try {
    const running = await listStreams(api, options);
    if (!running.some((entry) => entry.stream === stream && entry.interface === link && entry.ip === target)) return;
  } catch (error) {
    if (link === "wifi" || onlyIfListed || !hasNoStreamList(error)) throw error;
  }
  await api.stopStream(stream, link === "wifi" ? { ...options, link } : options);
};
