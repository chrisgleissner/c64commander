/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import {
  getFirmwareErrorsFromError,
  getHttpStatusFromError,
  isAuthRequiredHttpStatus,
} from "@/lib/c64api/transportErrors";
import type { StreamLink } from "./streamLink";
import type { StreamName } from "./streamReceiver";
import { isHostResolveError } from "./unicastStart";

export const logDetails = (error: unknown) => ({
  service: "streams",
  error: error instanceof Error ? error.message : String(error),
  stack: error instanceof Error ? error.stack : undefined,
});

const NO_ETHERNET_ERRORS = [/No Operational Network Interface/i, /Wired Ethernet link is down/i];

/** The C64 refused an Ethernet stream because its Ethernet port has no link or no address. */
export const isNoEthernetError = (error: unknown): boolean => {
  const status = getHttpStatusFromError(error);
  return (
    (status === 500 || status === 503) &&
    getFirmwareErrorsFromError(error).some((message) => NO_ETHERNET_ERRORS.some((pattern) => pattern.test(message)))
  );
};

/** What else is known about a stream that another receiver has. */
interface StreamInUseDetails {
  /** What the C64 sends to the receiver: over Ethernet, picture and debug data exclude each other. */
  sending?: StreamName | "debug";
  /** Nobody has the stream on the other link. */
  otherIsFree?: boolean;
  /** Who has the stream on the other link, when the app looked for a free one. */
  otherReceiver?: string;
}

/** Another receiver has the stream, and the C64 has only one of each kind to give on each link. */
export class StreamInUseError extends Error {
  readonly sending: StreamName | "debug";

  constructor(
    readonly stream: StreamName | "debug",
    /** The address of the other receiver, with its port when it is on the same device as this app. */
    readonly receiver: string,
    readonly link: StreamLink,
    readonly details: StreamInUseDetails = {},
  ) {
    super(`The ${details.sending ?? stream} stream over ${link === "wifi" ? "Wi-Fi" : "Ethernet"} goes to ${receiver}`);
    this.name = "StreamInUseError";
    this.sending = details.sending ?? stream;
  }
}

/**
 * Why a stream over Wi-Fi could not start: the firmware has no such stream, the hardware image has none, the C64 is
 * not on Wi-Fi, it cannot reach this app, this app does not know its own address, the network password is wrong, or the
 * C64 sends a format that this app cannot read, which can happen over Ethernet as well.
 */
export type WifiStreamRefusal =
  "firmware" | "hardware" | "not-connected" | "unreachable" | "no-address" | "password" | "format" | "other";

export class WifiStreamError extends Error {
  /** Read by the connection help, which looks at the status of the refusal. */
  readonly c64uHttpStatus?: number;
  readonly c64uFirmwareErrors?: string[];

  constructor(
    readonly refusal: WifiStreamRefusal,
    /** Ethernet was tried first and the C64 has none. */
    readonly noEthernet: boolean,
    cause: unknown,
    /** The receiver whose stream the C64 ended for this start. */
    readonly endedReceiver: string | null = null,
  ) {
    super(`The stream over Wi-Fi did not start (${refusal})`, { cause });
    this.name = "WifiStreamError";
    this.c64uHttpStatus = getHttpStatusFromError(cause) ?? undefined;
    this.c64uFirmwareErrors = getFirmwareErrorsFromError(cause);
  }
}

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

export const wifiStreamRefusal = (error: unknown): WifiStreamRefusal => {
  const status = getHttpStatusFromError(error);
  if (isHostResolveError(error)) return "unreachable";
  if (isAuthRequiredHttpStatus(status)) return "password";
  if (status === 404) return "firmware";
  if (status === 501) return "hardware";
  if (getFirmwareErrorsFromError(error).some((message) => /WiFi link is down/i.test(message))) return "not-connected";
  return "other";
};
