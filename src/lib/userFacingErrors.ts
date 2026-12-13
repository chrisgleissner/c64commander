/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import {
  getHttpStatusFromError,
  getTransportClassFromError,
  isAuthRequiredHttpStatus,
  normalizeTransportError,
  transportUserMessage,
} from "@/lib/c64api/transportErrors";
import { isMissingRouteError } from "@/lib/connection/connectionFacts";
import { getConnectionHelpCopy } from "@/lib/connection/connectionHelpCopy";
import { variant } from "@/generated/variant";
import { DEVICE_NO_ANSWER_PHRASE } from "@/lib/c64api/requestFailureMessage";

const connectionHelpLead = (id: "password-needed" | "needs-newer-firmware") =>
  getConnectionHelpCopy(id, { variant: variant.appId, platform: "web" }).lead;

const NOT_FOUND = "Your C64 could not find that. It may have been moved or deleted.";
const SERVER_FAILED = "Your C64 could not do that right now. Try again.";
const REQUEST_REFUSED = "Your C64 did not accept that request.";

const FLATTENED_TRANSPORT_MESSAGE = new RegExp(
  `^(Host unreachable|The C64 ${DEVICE_NO_ANSWER_PHRASE}|Failed to fetch)`,
  "i",
);

const messageOf = (error: unknown) =>
  typeof error === "string" ? error : (((error as { message?: unknown } | null)?.message as string | undefined) ?? "");

const describeHttpStatus = (error: unknown, status: number) => {
  if (isAuthRequiredHttpStatus(status)) return connectionHelpLead("password-needed");
  if (status === 404) return isMissingRouteError(error) ? connectionHelpLead("needs-newer-firmware") : NOT_FOUND;
  return status >= 500 ? SERVER_FAILED : REQUEST_REFUSED;
};

/**
 * The text a user sees for a failed device call: friendly words for transport and HTTP failures,
 * and any other message unchanged. The raw message stays in the log.
 */
export const describeForUser = (error: unknown): string => {
  const transportClass = getTransportClassFromError(error);
  if (transportClass) return transportUserMessage(transportClass);
  const status = getHttpStatusFromError(error);
  if (status !== null) return describeHttpStatus(error, status);
  const message = messageOf(error);
  if (FLATTENED_TRANSPORT_MESSAGE.test(message)) {
    if (message.includes(DEVICE_NO_ANSWER_PHRASE)) return transportUserMessage("timeout");
    const flattenedClass = normalizeTransportError(message).class;
    return transportUserMessage(flattenedClass === "unknown" ? "no-route" : flattenedClass);
  }
  return message;
};
