/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Wifi } from "lucide-react";

import { CollapsibleSection } from "@/components/CollapsibleSection";
import { ConnectC64Button } from "@/components/welcome/ConnectC64Button";
import { useConnectionState } from "@/hooks/useConnectionState";

/** Demo Mode hides the card for a C64 that does not answer, so it gets its own way out to a real one. */
export const DemoConnectCard = () => {
  const demoActive = useConnectionState().state === "DEMO_ACTIVE";
  if (!demoActive) return null;
  return (
    <CollapsibleSection
      scope="home"
      id="connect-c64-demo"
      title="Connect your C64"
      summary="Leave the simulated C64 for your own"
      icon={Wifi}
      defaultOpen
      testId="home-connect-c64-demo"
    >
      <div className="space-y-3 p-4 pt-0">
        <p className="text-sm text-muted-foreground">This is a simulated C64. Connect your own to control it.</p>
        <ConnectC64Button testId="home-connect-c64-demo-wizard" variant="default" />
      </div>
    </CollapsibleSection>
  );
};
