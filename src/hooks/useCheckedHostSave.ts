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
import { declineDemoMode, discoverConnection } from "@/lib/connection/connectionManager";

/**
 * Checks a typed address and saves it. When the address belongs to another saved device, or is saved as a new
 * one, this also switches to that device the way every other device switch does.
 */
export function useCheckedHostSave() {
  const switchSavedDevice = useSavedDeviceSwitching();
  return useCallback(
    async (input: string, fallbackHost: string, options: HostSaveOptions = {}): Promise<HostSaveOutcome> => {
      const outcome = await checkAndSaveHost(input, fallbackHost, options);
      if ((outcome.status === "saved" || outcome.status === "needs-password") && outcome.switchRequired) {
        if (options.dismissInterstitial) await declineDemoMode();
        await switchSavedDevice(outcome.deviceId);
        // The switch does not raise the password prompt; the normal connection attempt does.
        if (outcome.status === "needs-password") void discoverConnection(options.trigger ?? "settings");
      }
      return outcome;
    },
    [switchSavedDevice],
  );
}
