/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useRef, useState } from "react";
import { useForegroundBudget } from "@/hooks/useForegroundBudget";
import { logSetupJourney } from "@/lib/connection/setupJourneyLog";
import { getLifecycleState } from "@/lib/appLifecycle";
import { getConnectionHelpSheet, subscribeConnectionHelpSheet } from "@/lib/connection/connectionHelpSheet";
import { subscribeNetworkEdges, subscribeNetworkTransport } from "@/lib/connection/networkStatusWatch";
import type { SituationId } from "@/lib/connection/connectionHelp";
import {
  discoverConnection,
  getConnectionSnapshot,
  probeDeviceReachability,
  type DiscoveryTrigger,
} from "@/lib/connection/connectionManager";
import { startSetupWatch, type SetupWatchDeps } from "@/lib/connection/setupWatch";
import { relocateSelectedDevice } from "@/lib/connection/relocateSavedDevice";
import {
  isChoiceOutstanding,
  waitForConnectionSearchToEnd,
  waitForOutstandingChoiceToEnd,
} from "@/lib/connection/searchSettled";
import {
  discardUserStartedDeviceDiscovery,
  getDeviceDiscoveryState,
  startDeviceDiscovery,
} from "@/lib/deviceDiscovery/discoveryManager";
import { isCandidateInteractionActive } from "@/lib/deviceDiscovery/candidateInteraction";
import { addLog } from "@/lib/logging";
import { getPlatform } from "@/lib/native/platform";

const WATCHED_SITUATIONS: ReadonlySet<SituationId> = new Set([
  "c64-not-answering",
  "c64-remote-control-off",
  "c64-forgot-settings",
  "c64-off-or-moved",
]);

/** A search that publishes shows what it finds to whoever listens to the discovery state; a silent one does not. */
const findCandidates = async (publish: boolean) =>
  (await startDeviceDiscovery({ trigger: "manual", timeoutMs: 8_000, silent: !publish })).candidates;

export const isSetupWatchSituation = (id: SituationId) => WATCHED_SITUATIONS.has(id);

type WatchMode = {
  publishDiscovery: boolean;
  restartOnExpiry: boolean;
  /** Watch again once a find has been handed to the connection; a find the user may still be choosing from is not. */
  restartAfterFind: boolean;
  /** Watch again when the discovery that follows a find ends without connecting and without any C64 to choose from. */
  restartWhenFindLeadsNowhere?: boolean;
  /** What counts as the user being active: it gives a watch that used up its foreground time another budget. */
  subscribeRestarts?: (restart: () => void) => () => void;
  /** Treat any C64 the search finds as the one to connect to, although the saved entry has no identity to match. */
  searchWithoutIdentity: boolean;
  /** The discovery that follows a find; the search that opens the picker lets the user choose among several. */
  connectWith: Extract<DiscoveryTrigger, "manual" | "resume">;
  /** The welcome's connect step is where the user asked to connect, so it leaves Demo Mode for a C64 that answers. */
  connectFromDemoMode: boolean;
  /** Stops watching once the app has been in the foreground this long; undefined keeps watching without a limit. */
  foregroundBudgetMs?: number;
};

/** Stops the never-connected watch after this much foreground time, so an idle phone does not search for ever. */
export const FIRST_SETUP_WATCH_FOREGROUND_BUDGET_MS = 15 * 60_000;

/** Stops the welcome's watch after this much foreground time without the user doing anything. */
export const WELCOME_WATCH_FOREGROUND_BUDGET_MS = 15 * 60_000;

/**
 * Delays before the never-connected watch looks again after a find whose connection led nowhere, one per such find
 * in a row. A saved C64 that answers but cannot be connected would otherwise be probed and searched for in a loop.
 */
export const FIRST_SETUP_RESTART_DELAYS_MS = [10_000, 20_000, 40_000, 80_000, 160_000, 300_000] as const;

/** A new network, or help the user opened, is a reason to look again after the watch gave up. */
const subscribeSetupWatchRestarts = (restart: () => void) => {
  const unsubscribers = [
    subscribeNetworkEdges((edge) => {
      if (edge === "online") restart();
    }),
    subscribeNetworkTransport(restart),
    subscribeConnectionHelpSheet(() => {
      if (getConnectionHelpSheet().open) restart();
    }),
  ];
  return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
};

const USER_ACTIVITY_EVENTS = ["pointerdown", "keydown"] as const;

/** The restarts of every watch, and the user touching or pressing a key in the app. */
const subscribeSetupWatchRestartsAndActivity = (restart: () => void) => {
  const unsubscribe = subscribeSetupWatchRestarts(restart);
  USER_ACTIVITY_EVENTS.forEach((type) => document.addEventListener(type, restart, true));
  return () => {
    unsubscribe();
    USER_ACTIVITY_EVENTS.forEach((type) => document.removeEventListener(type, restart, true));
  };
};

const findLeadsNowhere = () =>
  getConnectionSnapshot().state !== "REAL_CONNECTED" &&
  getDeviceDiscoveryState().phase !== "scanning" &&
  !isChoiceOutstanding();

const createSetupWatchDeps = ({ publishDiscovery, searchWithoutIdentity }: WatchMode): SetupWatchDeps => ({
  probe: (deviceHost) => probeDeviceReachability({ deviceHost, recordOutcome: false }),
  discover: async () => (await findCandidates(publishDiscovery)).length,
  relocate: async (isCurrent) => {
    if (searchWithoutIdentity) return (await findCandidates(false)).length > 0 && isCurrent();
    if (!publishDiscovery) return relocateSelectedDevice(() => findCandidates(false), isCurrent);
    // Publish candidates even without a saved target. Capture the selected device before the scan resolves.
    const search = findCandidates(true);
    const [relocated] = await Promise.all([relocateSelectedDevice(() => search, isCurrent), search]);
    return relocated;
  },
  isBusy: () => getConnectionSnapshot().state === "DISCOVERING" || isCandidateInteractionActive(),
  isForeground: () => getLifecycleState() !== "background",
  canDiscover: getPlatform() === "android",
});

/** A C64 found after the user chose Demo Mode, or after the app connected by itself, changes nothing. */
const connectFoundDevice = async ({ connectWith, connectFromDemoMode }: WatchMode) => {
  const { state } = getConnectionSnapshot();
  if (state === "REAL_CONNECTED" || state === "DISCOVERING") return;
  if (state === "DEMO_ACTIVE" && !connectFromDemoMode) return;
  logSetupJourney("info", "Connection setup", { step: "setup-watch-found" });
  await discoverConnection(connectWith);
};

/**
 * `active` runs the watch. `ownsResults` says the flow that started the watch is still open: the watch's unfinished
 * scan may publish while it is, even when `active` is off because the user is choosing among the results.
 */
function useWatch(active: boolean, host: string | null, mode: WatchMode, ownsResults: boolean = active): boolean {
  const { publishDiscovery, restartOnExpiry, restartAfterFind, foregroundBudgetMs, restartWhenFindLeadsNowhere } = mode;
  const [watching, setWatching] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const findsLeadingNowhere = useRef(0);
  const budgetUsedUp = useForegroundBudget(
    active && foregroundBudgetMs !== undefined,
    foregroundBudgetMs ?? 0,
    mode.subscribeRestarts ?? subscribeSetupWatchRestarts,
  );
  const mayWatch = active && !budgetUsedUp;
  const mayPublish = ownsResults && !budgetUsedUp;
  useEffect(() => {
    findsLeadingNowhere.current = 0;
  }, [mayWatch]);
  useEffect(() => {
    if (!mayPublish || !publishDiscovery) return undefined;
    return () => discardUserStartedDeviceDiscovery();
  }, [mayPublish, publishDiscovery]);
  useEffect(() => {
    if (!mayWatch) return undefined;
    const abort = new AbortController();
    let restartTimer: ReturnType<typeof setTimeout> | null = null;
    const watch = startSetupWatch({
      host,
      deps: createSetupWatchDeps(mode),
      onExpired: () => {
        setWatching(false);
        logSetupJourney("info", "Connection setup", { step: "setup-watch-expired" });
        if (restartOnExpiry) setEpoch((current) => current + 1);
      },
      onFound: ({ authRequired }) => {
        setWatching(false);
        if (publishDiscovery && !host) return;
        void connectFoundDevice(mode)
          .catch((error) => {
            addLog("warn", "Setup watch found the C64 but could not connect", {
              error: (error as Error)?.message ?? String(error),
              stack: (error as Error)?.stack,
            });
          })
          .then(() => waitForConnectionSearchToEnd(abort.signal))
          .then((searchEnded) => searchEnded && waitForOutstandingChoiceToEnd(abort.signal))
          .then((settled) => {
            if (!settled || authRequired) return;
            const restart = () => setEpoch((current) => current + 1);
            if (restartAfterFind) restart();
            else if (restartWhenFindLeadsNowhere && findLeadsNowhere()) {
              const delays = FIRST_SETUP_RESTART_DELAYS_MS;
              const delay = delays[Math.min(findsLeadingNowhere.current, delays.length - 1)];
              findsLeadingNowhere.current += 1;
              restartTimer = setTimeout(restart, delay);
            } else findsLeadingNowhere.current = 0;
          });
      },
    });
    setWatching(watch.active);
    return () => {
      abort.abort();
      if (restartTimer) clearTimeout(restartTimer);
      watch.stop();
      setWatching(false);
    };
  }, [mayWatch, host, mode, epoch]);
  return watching;
}

const SETUP_CARD_WATCH: WatchMode = {
  publishDiscovery: false,
  restartOnExpiry: false,
  restartAfterFind: false,
  searchWithoutIdentity: false,
  connectWith: "manual",
  connectFromDemoMode: false,
};
const WELCOME_WATCH: WatchMode = {
  publishDiscovery: true,
  restartOnExpiry: true,
  restartAfterFind: true,
  searchWithoutIdentity: false,
  connectWith: "manual",
  connectFromDemoMode: true,
  foregroundBudgetMs: WELCOME_WATCH_FOREGROUND_BUDGET_MS,
  subscribeRestarts: subscribeSetupWatchRestartsAndActivity,
};
const FIRST_SETUP_WATCH: WatchMode = {
  publishDiscovery: false,
  restartOnExpiry: true,
  restartAfterFind: false,
  searchWithoutIdentity: true,
  connectWith: "resume",
  connectFromDemoMode: false,
  foregroundBudgetMs: FIRST_SETUP_WATCH_FOREGROUND_BUDGET_MS,
  restartWhenFindLeadsNowhere: true,
};

/** Runs the background setup watch while a setup card for one of the watched situations is visible. */
export function useSetupWatch(situation: SituationId | null, host: string | null): boolean {
  return useWatch(situation !== null && isSetupWatchSituation(situation), host, SETUP_CARD_WATCH);
}

/**
 * The watch for the welcome's connect step: it runs in every situation while the step is open, shows what
 * its searches find as "Found your C64" cards, and starts over when its time limit is reached.
 */
export function useWelcomeConnectWatch(open: boolean, host: string | null, choosing: boolean = false): boolean {
  return useWatch(open && !choosing, host, WELCOME_WATCH, open);
}

/**
 * The welcome's check for a user who never reached a C64 and sees connection help outside the welcome. It
 * keeps searching past the time limit and takes any C64 it finds, because the saved entry has no identity yet
 * to recognize it by. A find opens the usual search, which connects or lets the user choose.
 */
export function useFirstSetupWatch(situation: SituationId | null, host: string | null): boolean {
  return useWatch(situation !== null && isSetupWatchSituation(situation), host, FIRST_SETUP_WATCH);
}
