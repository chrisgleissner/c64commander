/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { ConnectedHelpCard, useConnectionHelpView } from "@/components/connection/ConnectedHelpCard";
import { Button } from "@/components/ui/button";
import { ConnectC64Button } from "@/components/welcome/ConnectC64Button";
import { useConnectionState } from "@/hooks/useConnectionState";
import { useAppMode } from "@/lib/appMode/appModeStore";
import { runConnectionHelpAction } from "@/lib/connection/connectionHelpActions";
import { servicesOffFrom, type ConnectionHelpActionId } from "@/lib/connection/connectionHelpCopy";

type ServiceOffer = { message: string; label: string; action: ConnectionHelpActionId };

const serviceOffer = (off: ReturnType<typeof servicesOffFrom>): ServiceOffer | null => {
  if (off?.ftp && off.telnet) {
    return {
      message: "File and menu access are switched off.",
      label: "Turn on file and menu access",
      action: "set-up",
    };
  }
  if (off?.ftp)
    return { message: "File access is switched off.", label: "Turn on file access", action: "turn-on-files" };
  if (off?.telnet)
    return { message: "Menu access is switched off.", label: "Turn on menu access", action: "turn-on-menu" };
  return null;
};

/** What is wrong with the connection, or a named offer when the C64 is connected with a service off. Nothing when all is well. */
export function DiagnosticsConnectionHelpCard({ onBeforeConnect }: { onBeforeConnect: () => void }) {
  const connection = useConnectionState();
  const sidPlayer = useAppMode() === "sid-player";
  const { situation, facts } = useConnectionHelpView();
  if (sidPlayer) return null;
  const nothingConnected = connection.state !== "REAL_CONNECTED";
  if (situation !== "all-good") {
    return (
      <div className="mb-3 shrink-0 space-y-2" data-testid="diagnostics-connection-help">
        <ConnectedHelpCard testIdPrefix="diagnostics" density="compact" />
        {nothingConnected ? <ConnectC64Button testId="diagnostics-connect-c64" beforeOpen={onBeforeConnect} /> : null}
      </div>
    );
  }
  if (nothingConnected) {
    return (
      <div className="mb-3 shrink-0" data-testid="diagnostics-connection-help">
        <ConnectC64Button testId="diagnostics-connect-c64" beforeOpen={onBeforeConnect} />
      </div>
    );
  }
  const offer = connection.state === "REAL_CONNECTED" ? serviceOffer(servicesOffFrom(facts.servicesFromConfig)) : null;
  if (!offer) return null;
  return (
    <section
      className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-panel border border-border/70 bg-card px-3 py-2"
      data-testid="diagnostics-connection-help"
    >
      <p className="text-sm">{offer.message}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void runConnectionHelpAction(offer.action, { situation })}
        data-testid="diagnostics-connection-help-setup"
      >
        {offer.label}
      </Button>
    </section>
  );
}
