/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useMemo, useRef } from "react";
import { ToastAction } from "@/components/ui/toast";
import { toast } from "@/hooks/use-toast";
import { useConnectDiscoveredDevice } from "@/hooks/useConnectDiscoveredDevice";
import { discoverConnection, type ConnectionState } from "@/lib/connection/connectionManager";
import { addLog } from "@/lib/logging";
import { forgetAcceptedDemoOffer, isDemoModeChosenDeliberately } from "@/lib/connection/demoOfferAcceptance";
import { createDemoModeSearch } from "@/lib/connection/demoModeSearch";
import { subscribeNetworkTypeSettled } from "@/lib/connection/networkTypeRecovery";
import { getDeviceDiscoveryState, startDeviceDiscovery } from "@/lib/deviceDiscovery/discoveryManager";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";
import { getSavedDevicesSnapshot } from "@/lib/savedDevices/store";

const FOUND_NOTICE_TITLE = "Found your C64. Connect?";
const FOUND_NOTICE_DURATION_MS = 30_000;
const DEMO_SEARCH_TIMEOUT_MS = 8_000;

const hasSavedPassword = (candidate: DeviceDiscoveryCandidate) =>
  getSavedDevicesSnapshot().devices.some(
    (device) => device.id === candidate.alreadySavedDeviceId && device.hasPassword,
  );

const isShownByPicker = (candidate: DeviceDiscoveryCandidate) => {
  const discovery = getDeviceDiscoveryState();
  return (
    discovery.phase === "complete" &&
    !discovery.acknowledged &&
    discovery.candidates.some((shown) => shown.id === candidate.id)
  );
};

/**
 * While Demo Mode is active, looks for a C64 now and then and offers one quiet notice when it finds one.
 * Connecting is always the user's decision: one C64 that needs no new password is connected to directly;
 * anything else goes through the search that opens the picker or the password prompt.
 */
export function useDemoModeSearch(state: ConnectionState, options: { enabled: boolean; mayRun: () => boolean }) {
  const { connectCandidate } = useConnectDiscoveredDevice(() => undefined);
  const connectRef = useRef(connectCandidate);
  connectRef.current = connectCandidate;
  const mayRunRef = useRef(options.mayRun);
  mayRunRef.current = options.mayRun;

  const search = useMemo(
    () =>
      createDemoModeSearch({
        chosenDeliberately: isDemoModeChosenDeliberately,
        mayRun: () => mayRunRef.current(),
        isShownElsewhere: isShownByPicker,
        search: async () =>
          (
            await startDeviceDiscovery({
              trigger: "resume",
              includeLanScan: true,
              timeoutMs: DEMO_SEARCH_TIMEOUT_MS,
              silent: true,
            })
          ).candidates,
        announce: (found) => {
          addLog("info", "A C64 was found during Demo Mode", { count: found.length });
          const [only] = found;
          const connect = () => {
            if (found.length === 1 && !(only.requiresPassword && !hasSavedPassword(only))) {
              void connectRef.current(only);
              return;
            }
            void discoverConnection("resume");
          };
          toast({
            title: FOUND_NOTICE_TITLE,
            alwaysVisible: true,
            duration: FOUND_NOTICE_DURATION_MS,
            action: (
              <ToastAction
                altText="Connect to the C64 that was found"
                data-testid="demo-found-connect"
                onClick={connect}
              >
                Connect
              </ToastAction>
            ),
          });
        },
      }),
    [],
  );

  useEffect(() => {
    if (state === "REAL_CONNECTED" || state === "OFFLINE_NO_DEMO") forgetAcceptedDemoOffer();
    if (state !== "DEMO_ACTIVE" || !options.enabled) return undefined;
    search.enter();
    const unsubscribe = subscribeNetworkTypeSettled(({ atHomeNetwork }) => {
      if (atHomeNetwork) search.searchNow();
    });
    return () => {
      unsubscribe();
      search.leave();
    };
  }, [options.enabled, search, state]);
}
