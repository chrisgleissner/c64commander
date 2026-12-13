/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { resolveAppBarHeightPx } from "@/components/ui/interstitialStyles";
import { useConnectionState } from "@/hooks/useConnectionState";
import { useDeviceDiscovery } from "@/hooks/useDeviceDiscovery";
import { useAppMode } from "@/lib/appMode/appModeStore";
import { SETUP_HINT } from "@/lib/connection/connectionDoctorCopy";
import { openConnectionDoctor } from "@/lib/connection/connectionDoctorSheet";
import { hasNeverConnectedDevice } from "@/lib/connection/demoOfferMemory";
import { isAutomaticDiscoveryTrigger } from "@/lib/deviceDiscovery/types";

/** While the very first search runs, a new C64 owner is told right away what usually stands in the way. */
export function FirstLaunchSetupHint() {
  const discovery = useDeviceDiscovery();
  const connection = useConnectionState();
  const sidPlayer = useAppMode() === "sid-player";
  const visible =
    !sidPlayer &&
    discovery.phase === "scanning" &&
    isAutomaticDiscoveryTrigger(discovery.trigger) &&
    (connection.state === "UNKNOWN" || connection.state === "DISCOVERING" || connection.state === "OFFLINE_NO_DEMO") &&
    hasNeverConnectedDevice();
  if (!visible || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-x-2 z-[60] flex flex-col gap-2 rounded-lg border border-border bg-background p-3 text-base text-foreground shadow-[var(--interstitial-shadow)]"
      style={{ top: `calc(var(--safe-area-inset-top, 0px) + ${resolveAppBarHeightPx()}px)` }}
      role="status"
      data-testid="connection-doctor-setup-hint-panel"
    >
      <p>{SETUP_HINT.text}</p>
      <Button
        type="button"
        variant="outline"
        className="self-start"
        onClick={() => openConnectionDoctor("c64-not-answering")}
        data-testid="connection-doctor-setup-hint"
      >
        {SETUP_HINT.action}
      </Button>
    </div>,
    document.body,
  );
}
