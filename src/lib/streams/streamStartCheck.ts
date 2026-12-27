/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** The questions around the start of a stream: where it has to go, who has it now and who sends it. */

import { getC64API } from "@/lib/c64api";
import { addLog } from "@/lib/logging";
import { isNativePlatform } from "@/lib/native/platform";
import { StreamInUseError, WifiStreamError, isNoEthernetError, logDetails } from "./streamLinkErrors";
import type { StreamName } from "./streamReceiver";
import { wifiStreamDestination } from "./wifiStreamDestination";
import { findHolder, findStreams, hasNoStreamList, holderName, listStreams } from "./streamHolder";
import type { StreamLink } from "./streamLink";
import { isMulticastDestination } from "./unicastStart";

export const findDestination = async (destination: string, noEthernet: boolean): Promise<string> => {
  let cause: unknown = null;
  try {
    const target = await wifiStreamDestination(destination, getC64API().getDeviceHost());
    if (target) return target;
  } catch (error) {
    cause = error;
    addLog("warn", "Live View: could not find out which address the C64 has to send to", logDetails(error));
  }
  throw new WifiStreamError("no-address", noEthernet, cause);
};

/** A start as the app is about to send it. `own` is the receiver of the stream that this app has there already. */
export interface WantedStream {
  stream: StreamName | "debug";
  link: StreamLink;
  target: string;
  own?: string;
  /** The receiver that the user agreed to cut off. */
  mayEnd?: string | null;
  /** The receiver is this app, which must not get the packets of two streams at one port. */
  isReceivedHere?: boolean;
}

/** An app that was closed can leave a stream running to a port that the next start would use on the other link. */
export class PortStillUsedError extends Error {}

/** What a start would do on a C64: end the stream of `ends`, or nothing new, because the group gets the stream already. */
export interface StartEffect {
  ends: string | null;
  isRunning: boolean;
  /** The firmware cannot tell who has its streams, and has Ethernet streams only. */
  isUnknown?: boolean;
}

/**
 * Asks who has the stream, directly before a start of it. Throws unless it is free, belongs to this app, or the user
 * agreed to end it for its receiver. Firmware without a list of streams cannot tell, and has no Wi-Fi streams. A C64
 * that does not answer is not asked to start, because nobody knows whose stream the start would end.
 */
export const checkStart = async ({
  stream,
  link,
  target,
  own,
  mayEnd,
  isReceivedHere = false,
}: WantedStream): Promise<StartEffect> => {
  const nothing: StartEffect = { ends: null, isRunning: false };
  let streams: Awaited<ReturnType<typeof listStreams>>;
  try {
    streams = await listStreams(getC64API());
  } catch (error) {
    if (link === "ethernet" && hasNoStreamList(error)) return { ...nothing, isUnknown: true };
    throw error;
  }
  if (isReceivedHere && streams.some((other) => other.interface !== link && other.ip === target)) {
    throw new PortStillUsedError("Another stream of the C64 still comes to this port");
  }
  const holder = findHolder(streams, stream, link);
  if (!holder) return nothing;
  if (holder.stream === stream && (holder.ip === target || holder.ip === own)) {
    // Somebody else asked for the stream to this group or to the web server, which receives for all of its browsers. A
    // new start and a later stop would disturb them. A phone receives for itself, so an earlier run of the app asked.
    const isShared = isMulticastDestination(target) || (isReceivedHere && !isNativePlatform());
    return { ends: null, isRunning: own === undefined && isShared };
  }
  const name = holderName(holder.ip, target);
  if (name !== mayEnd) {
    const otherLink = link === "wifi" ? "ethernet" : "wifi";
    const otherIsFree = stream !== "debug" && !findHolder(streams, stream, otherLink);
    throw new StreamInUseError(stream, name, link, { sending: holder.stream, otherIsFree });
  }
  return { ends: holder.ip, isRunning: false };
};

/** Whether the C64 ended a stream for a start that then failed, which it does for some failures only. */
export const hasEnded = async (stream: StreamName, receiver: string): Promise<boolean> => {
  try {
    const streams = await findStreams(getC64API());
    return streams !== null && findHolder(streams, stream, "wifi")?.ip !== receiver;
  } catch (error) {
    addLog("info", "Live View: the C64 did not list its streams", { ...logDetails(error), stack: undefined });
    return false;
  }
};

/** The formats that this app can read. Another one, or none, is not played. */
const ENCODINGS = { ethernet: { video: "raw", audio: "pcm" }, wifi: { video: "context", audio: "rice" } } as const;

const CONFIRM_ATTEMPTS = 3;
const CONFIRM_DELAY_MS = 300;

/**
 * Looks after a start whether the C64 sends to this app, because another start can have come between the question and
 * the start. Returns the address that the packets come from, which differs between the links, or null from firmware that
 * cannot tell. That has Ethernet streams only.
 */
export const confirmStart = async ({ stream, link, target }: WantedStream): Promise<string | null> => {
  let cause: unknown;
  for (let attempt = 0; attempt < CONFIRM_ATTEMPTS; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, CONFIRM_DELAY_MS));
    try {
      const streams = await findStreams(getC64API());
      if (streams === null) return null;
      const holder = findHolder(streams, stream, link);
      if (holder && holder.ip !== target) {
        throw new StreamInUseError(stream, holderName(holder.ip, target), link, { sending: holder.stream });
      }
      if (holder) {
        if (stream !== "debug" && (holder.encoding !== ENCODINGS[link][stream] || !holder.source_ip)) {
          throw new WifiStreamError("format", false, new Error(`${stream} over ${link} is ${holder.encoding}`));
        }
        return holder.source_ip;
      }
      cause = new Error("The C64 does not list the stream that it was told to start");
    } catch (error) {
      if (error instanceof StreamInUseError || error instanceof WifiStreamError) throw error;
      cause = error;
    }
  }
  throw cause;
};

/**
 * What the user has to know when Wi-Fi was only the second try. If the Ethernet port could not find the receiver and the
 * C64 refuses Wi-Fi too, the first answer helps: the C64 has a cable, so it needs neither one nor new firmware. If
 * another receiver has the Ethernet stream, the user is asked about that one.
 */
export const firstAnswer = (ethernetError: unknown, wifiError: unknown): unknown => {
  if (ethernetError instanceof StreamInUseError) {
    const { stream, receiver, link, sending } = ethernetError;
    const otherReceiver = wifiError instanceof StreamInUseError ? wifiError.receiver : undefined;
    return new StreamInUseError(stream, receiver, link, { sending, otherReceiver });
  }
  return !isNoEthernetError(ethernetError) &&
    wifiError instanceof WifiStreamError &&
    wifiError.c64uHttpStatus !== undefined
    ? ethernetError
    : wifiError;
};
