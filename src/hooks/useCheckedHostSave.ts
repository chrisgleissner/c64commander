/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback } from "react";
import { useSavedDeviceSwitching } from "@/hooks/useSavedDeviceSwitching";
import { checkAndSaveHost, type HostSaveOptions, type HostSaveOutcome } from "@/lib/connection/checkedHostSave";
import { isUnfinishedSavedDeviceSwitch } from "@/lib/savedDevices/savedDeviceSwitchOutcome";
import { declineDemoMode, discoverConnection } from "@/lib/connection/connectionManager";
import { claimConnection } from "@/lib/connection/connectionClaim";
import { searchUntilAborted } from "@/lib/connection/searchEndedOnAbort";
import { addLog, buildErrorLogDetails } from "@/lib/logging";

/**
 * Switches to the device a saved address belongs to when the save left the selected device alone
 * (`switchRequired`), the way every other device switch does. Saving in place needs nothing more.
 * Resolves false when the switch was given up or taken over by another connection, so no caller reports it as done.
 */
export function useSwitchAfterHostSave() {
  const switchSavedDevice = useSavedDeviceSwitching();
  return useCallback(
    async (outcome: HostSaveOutcome, options: HostSaveOptions = {}): Promise<boolean> => {
      if ((outcome.status !== "saved" && outcome.status !== "needs-password") || !outcome.switchRequired) return true;
      const { signal, claim } = options;
      const stillWanted = () => !signal?.aborted && claim?.isCurrent() !== false;
      if (!stillWanted()) return false;
      if (options.dismissInterstitial) {
        options.onOfferDismissedBySave?.();
        await declineDemoMode();
        if (!stillWanted()) return false;
      }
      const result = await switchSavedDevice(outcome.deviceId, { isCurrent: stillWanted, claim });
      if (!stillWanted() || isUnfinishedSavedDeviceSwitch(result)) return false;
      // The switch does not raise the password prompt; the normal connection attempt does.
      if (outcome.status === "needs-password") {
        searchUntilAborted(signal, () => discoverConnection(options.trigger ?? "settings")).catch((error: unknown) =>
          addLog("warn", "The connection search after a typed address failed", buildErrorLogDetails(error as Error)),
        );
      }
      return true;
    },
    [switchSavedDevice],
  );
}

/** Checks a typed address and saves it, then switches to the device it belongs to when that is another one. */
export function useCheckedHostSave() {
  const switchAfterSave = useSwitchAfterHostSave();
  return useCallback(
    async (input: string, fallbackHost: string, options: HostSaveOptions = {}): Promise<HostSaveOutcome> => {
      const claim = claimConnection();
      const claimed = { ...options, claim };
      const outcome = await checkAndSaveHost(input, fallbackHost, claimed);
      if (options.signal?.aborted) return outcome;
      const finished = await switchAfterSave(outcome, claimed);
      if (!finished || options.signal?.aborted || !claim.isCurrent())
        return { status: "cancelled", host: outcome.host };
      return outcome;
    },
    [switchAfterSave],
  );
}
