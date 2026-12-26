/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Repeats a stop that failed, because the C64 streams on until a stop reaches it. The attempts end after about a
 * minute, so a C64 that was switched off costs a few requests and no more.
 */

import { getHttpStatusFromError } from "@/lib/c64api/transportErrors";
import { addLog } from "@/lib/logging";
import { stopStreamAtHost } from "./foreignSenderStop";
import type { StreamLink } from "./streamLink";
import type { StreamName } from "./streamReceiver";

const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000];

export interface FailedStop {
  host: string;
  stream: StreamName;
  /** The receiver of a stream over Wi-Fi, undefined for one over Ethernet. */
  wifiTarget?: string;
  onStopped?: () => void;
}

const pending = new Map<string, ReturnType<typeof setTimeout>>();

const keyOf = (host: string, stream: StreamName, link: StreamLink) => `${host}/${stream}/${link}`;

/** A start on the same link replaces the stream, and a stop that still waits would end the new one. */
export const cancelStopRetry = (host: string, stream: StreamName, link: StreamLink): void => {
  const key = keyOf(host, stream, link);
  clearTimeout(pending.get(key));
  pending.delete(key);
};

/** A refusal with a 4xx status is an answer, for example to a wrong password, that a repetition does not change. */
const mayPass = (error: unknown): boolean => {
  const status = getHttpStatusFromError(error);
  return status === null || status >= 500;
};

export const retryStop = (failed: FailedStop, error: unknown, attempt = 0): void => {
  const { host, stream, wifiTarget, onStopped } = failed;
  const link = wifiTarget === undefined ? "ethernet" : "wifi";
  cancelStopRetry(host, stream, link);
  if (attempt >= RETRY_DELAYS_MS.length || !mayPass(error)) {
    addLog("warn", `Live View: gave up stopping the ${stream} stream`, { service: "streams", host, link, attempt });
    return;
  }
  const key = keyOf(host, stream, link);
  const timer = setTimeout(async () => {
    try {
      await (wifiTarget === undefined ? stopStreamAtHost(host, stream) : stopStreamAtHost(host, stream, wifiTarget));
    } catch (nextError) {
      if (pending.get(key) === timer) retryStop(failed, nextError, attempt + 1);
      return;
    }
    if (pending.get(key) !== timer) return;
    pending.delete(key);
    onStopped?.();
  }, RETRY_DELAYS_MS[attempt]);
  pending.set(key, timer);
};
