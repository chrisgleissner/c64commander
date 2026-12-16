/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { ProbeInfoResult } from "@/lib/connection/probeInfo";
import { addLog } from "@/lib/logging";

export const SETUP_WATCH_PROBE_INTERVAL_MS = 5_000;
export const SETUP_WATCH_DISCOVERY_INTERVAL_MS = 30_000;
export const SETUP_WATCH_MAX_MS = 10 * 60_000;

export type SetupWatchDeps = {
  probe: (host: string) => Promise<ProbeInfoResult>;
  /** Resolves to the number of C64s found. */
  discover: () => Promise<number>;
  /** True while the connection manager runs its own probes, which the watch must not overlap. */
  isBusy: () => boolean;
  isForeground: () => boolean;
  canDiscover: boolean;
  /** Searches for the saved C64 at another address and moves its saved entry there; true when it did. */
  relocate?: (isCurrent: () => boolean) => Promise<boolean>;
};

export type SetupWatch = { stop: () => void; active: boolean };

/**
 * Watches for the C64 to come online while a setup card is open, so the user can switch the setting
 * on at the C64 and simply look back at the phone. One request at a time: the next is scheduled only
 * once the previous one has finished.
 */
export const startSetupWatch = (options: {
  host: string | null;
  onFound: (found: { host: string | null; authRequired: boolean }) => void;
  onExpired?: () => void;
  deps: SetupWatchDeps;
}): SetupWatch => {
  const { host, onFound, onExpired, deps } = options;
  const intervalMs = host ? SETUP_WATCH_PROBE_INTERVAL_MS : SETUP_WATCH_DISCOVERY_INTERVAL_MS;
  const ticksPerSearch = Math.round(SETUP_WATCH_DISCOVERY_INTERVAL_MS / SETUP_WATCH_PROBE_INTERVAL_MS);
  let ticks = 0;
  let stopped = false;
  let tickTimer: ReturnType<typeof setTimeout> | null = null;
  let limitTimer: ReturnType<typeof setTimeout> | null = null;

  const stop = () => {
    stopped = true;
    if (tickTimer) clearTimeout(tickTimer);
    if (limitTimer) clearTimeout(limitTimer);
    tickTimer = null;
    limitTimer = null;
  };

  if (!host && !deps.canDiscover) return { stop, active: false };

  const lookOnce = async (): Promise<"reachable" | "auth" | null> => {
    if (!host) return (await deps.discover()) > 0 ? "reachable" : null;
    ticks += 1;
    if (deps.relocate && deps.canDiscover && ticks % ticksPerSearch === 0) {
      return (await deps.relocate(() => !stopped && deps.isForeground())) ? "reachable" : null;
    }
    const probe = await deps.probe(host);
    if (probe.restOutcome === "auth") return "auth";
    return probe.ok ? "reachable" : null;
  };

  const tick = async () => {
    tickTimer = null;
    let found: Awaited<ReturnType<typeof lookOnce>> = null;
    try {
      if (!deps.isBusy() && deps.isForeground()) found = await lookOnce();
    } catch (error) {
      addLog("warn", "Setup watch could not check for the C64", {
        mode: host ? "probe" : "discovery",
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
    } finally {
      if (!stopped && found && deps.isForeground() && !deps.isBusy()) {
        stop();
        onFound({ host, authRequired: found === "auth" });
      } else if (!stopped) {
        tickTimer = setTimeout(() => void tick(), intervalMs);
      }
    }
  };

  tickTimer = setTimeout(() => void tick(), intervalMs);
  limitTimer = setTimeout(() => {
    stop();
    onExpired?.();
  }, SETUP_WATCH_MAX_MS);
  return { stop, active: true };
};
