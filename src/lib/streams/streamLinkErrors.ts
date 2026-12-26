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

/** Another receiver has the Wi-Fi stream, and the C64 has only one stream of each kind to give. */
export class StreamInUseError extends Error {
  constructor(
    readonly stream: StreamName,
    /** The address of the other receiver, with its port when it is on the same device as this app. */
    readonly receiver: string,
  ) {
    super(`The ${stream} stream over Wi-Fi goes to ${receiver}`);
    this.name = "StreamInUseError";
  }
}

/**
 * Why a stream over Wi-Fi could not start: the firmware has no such stream, the hardware image has none, the C64 is
 * not on Wi-Fi, it cannot reach this app, this app does not know its own address, or the network password is wrong.
 */
export type WifiStreamRefusal =
  "firmware" | "hardware" | "not-connected" | "unreachable" | "no-address" | "password" | "other";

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
 * Wi-Fi was only the second try, because the Ethernet port could not find the receiver. If the C64 refuses Wi-Fi too,
 * the first answer is the one that helps: the C64 has a cable, so it needs neither one nor new firmware.
 */
export const firstAnswer = (ethernetError: unknown, wifiError: unknown): unknown =>
  !isNoEthernetError(ethernetError) && wifiError instanceof WifiStreamError && wifiError.c64uHttpStatus !== undefined
    ? ethernetError
    : wifiError;

export const wifiStreamRefusal = (error: unknown): WifiStreamRefusal => {
  const status = getHttpStatusFromError(error);
  if (isHostResolveError(error)) return "unreachable";
  if (isAuthRequiredHttpStatus(status)) return "password";
  if (status === 404) return "firmware";
  if (status === 501) return "hardware";
  if (getFirmwareErrorsFromError(error).some((message) => /WiFi link is down/i.test(message))) return "not-connected";
  return "other";
};
