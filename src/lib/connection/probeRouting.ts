/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { NetworkRouting } from "@/lib/native/networkRouting";

/** Below the probe's own deadline of 6 s, and above the 3 s that the platform allows a lookup. */
export const LOOKUP_WAIT_MS = 4_000;
const PLATFORM_ANSWER_MARGIN_MS = 500;

type Outcome = "answered" | "cancelled" | "timeout";

const waitFor = <T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<{ outcome: Outcome; value?: T }> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve({ outcome: "cancelled" });
    const finish = (result: { outcome: Outcome; value?: T }) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => finish({ outcome: "cancelled" });
    const timer = setTimeout(() => finish({ outcome: "timeout" }), LOOKUP_WAIT_MS + PLATFORM_ANSWER_MARGIN_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    void promise.then((value) => finish({ outcome: "answered", value }));
  });

/**
 * Tells the platform the typed address and waits until it has looked the address up on the local networks and
 * bound the app to the one that holds it. Gives up after {@link LOOKUP_WAIT_MS}, and at once when [signal] aborts.
 * When no local network resolves the address the probe goes out over the current route, as it did before.
 */
export const routeProbe = async (
  host: string,
  signal?: AbortSignal,
  httpPort?: number,
  identity?: string,
): Promise<"routed" | "cancelled"> => {
  const request = NetworkRouting.setC64Wanted({
    wanted: true,
    host,
    settleWithinMs: LOOKUP_WAIT_MS,
    ...(httpPort === undefined ? {} : { httpPort }),
    ...(identity === undefined ? {} : { identity }),
  }).catch((error: unknown) => {
    addLog(
      "warn",
      "Could not route the check of a typed address to a local network",
      buildErrorLogDetails(error instanceof Error ? error : new Error(String(error))),
    );
  });
  const { outcome, value } = await waitFor(request, signal);
  if (outcome === "cancelled") return "cancelled";
  const state = outcome === "timeout" ? "pending" : (value?.state ?? "not-needed");
  if (state === "failed" || state === "pending") {
    addLog("warn", "No local network resolved the typed address; the check uses the current route", { host, state });
  }
  return "routed";
};
