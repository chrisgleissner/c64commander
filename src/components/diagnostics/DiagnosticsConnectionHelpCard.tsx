/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { ConnectedHelpCard, useConnectionHelpView } from "@/components/connection/ConnectedHelpCard";
import { Button } from "@/components/ui/button";
import { useConnectionState } from "@/hooks/useConnectionState";
import { useAppMode } from "@/lib/appMode/appModeStore";
import { runConnectionHelpAction } from "@/lib/connection/connectionHelpActions";

const SET_UP_LABEL = "Set up for me";

/** The top of Diagnostics: what is wrong, or that nothing is, and the way into setup while a real C64 is connected. */
export function DiagnosticsConnectionHelpCard() {
  const connection = useConnectionState();
  const sidPlayer = useAppMode() === "sid-player";
  const { situation } = useConnectionHelpView();
  if (sidPlayer) return null;
  return (
    <div className="mb-3 shrink-0 space-y-2" data-testid="diagnostics-connection-help">
      <ConnectedHelpCard testIdPrefix="diagnostics" showAllGood />
      {connection.state === "REAL_CONNECTED" && situation !== "finish-setup" && situation !== "finish-setup-keep" ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => void runConnectionHelpAction("set-up", { situation })}
          data-testid="diagnostics-connection-help-setup"
        >
          {SET_UP_LABEL}
        </Button>
      ) : null}
    </div>
  );
}
