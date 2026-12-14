/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useState } from "react";
import { logSetupJourney } from "@/lib/connection/setupJourneyLog";
import { getLifecycleState } from "@/lib/appLifecycle";
import type { SituationId } from "@/lib/connection/connectionHelp";
import { discoverConnection, getConnectionSnapshot, probeDeviceReachability } from "@/lib/connection/connectionManager";
import { startSetupWatch, type SetupWatchDeps } from "@/lib/connection/setupWatch";
import { relocateSelectedDevice } from "@/lib/connection/relocateSavedDevice";
import { startDeviceDiscovery } from "@/lib/deviceDiscovery/discoveryManager";
import { addLog } from "@/lib/logging";
import { getPlatform } from "@/lib/native/platform";

const WATCHED_SITUATIONS: ReadonlySet<SituationId> = new Set([
  "c64-not-answering",
  "c64-remote-control-off",
  "c64-forgot-settings",
  "c64-off-or-moved",
]);

const findCandidates = async () =>
  (await startDeviceDiscovery({ trigger: "manual", includeLanScan: true, timeoutMs: 8_000, silent: true })).candidates;

export const isSetupWatchSituation = (id: SituationId) => WATCHED_SITUATIONS.has(id);

const createSetupWatchDeps = (): SetupWatchDeps => ({
  probe: (deviceHost) => probeDeviceReachability({ deviceHost }),
  discover: async () => (await findCandidates()).length,
  relocate: () => relocateSelectedDevice(findCandidates),
  isBusy: () => getConnectionSnapshot().state === "DISCOVERING",
  isForeground: () => getLifecycleState() !== "background",
  canDiscover: getPlatform() === "android",
});

/** A C64 found after the user chose Demo Mode, or after the app connected by itself, changes nothing. */
const connectFoundDevice = async () => {
  const { state } = getConnectionSnapshot();
  if (state === "DEMO_ACTIVE" || state === "REAL_CONNECTED") return;
  logSetupJourney("info", "Connection setup", { step: "setup-watch-found" });
  await discoverConnection("manual");
};

/** Runs the background setup watch while a setup card for one of the watched situations is visible. */
export function useSetupWatch(situation: SituationId | null, host: string | null): boolean {
  const [watching, setWatching] = useState(false);
  const active = situation !== null && isSetupWatchSituation(situation);
  useEffect(() => {
    if (!active) return undefined;
    const watch = startSetupWatch({
      host,
      deps: createSetupWatchDeps(),
      onExpired: () => {
        setWatching(false);
        logSetupJourney("info", "Connection setup", { step: "setup-watch-expired" });
      },
      onFound: () => {
        setWatching(false);
        connectFoundDevice().catch((error) => {
          addLog("warn", "Setup watch found the C64 but could not connect", {
            error: (error as Error)?.message ?? String(error),
            stack: (error as Error)?.stack,
          });
        });
      },
    });
    setWatching(watch.active);
    return () => {
      watch.stop();
      setWatching(false);
    };
  }, [active, host]);
  return watching;
}
