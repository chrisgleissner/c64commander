/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useStableNavigate } from "@/hooks/useStableNavigate";
import { Wifi } from "lucide-react";

import { Button } from "@/components/ui/button";
import { HomeConnectionHelpCard } from "@/components/connection/HomeConnectionHelpCard";
import { ConnectC64Button } from "@/components/welcome/ConnectC64Button";
import { CollapsibleSection } from "@/components/CollapsibleSection";
import { useSavedDevices } from "@/hooks/useSavedDevices";
import { t } from "@/lib/i18n";
import { thisAppConnectionSurfaceCopy } from "@/lib/connection/connectionSurfaceCopy";
import { MODE_COPY } from "@/lib/appMode/copy";
import { requestModeDialog } from "@/lib/appMode/modeDialogRequests";
import { requestSectionOpen } from "@/lib/ui/collapsibleSectionStore";

/**
 * What stands where the machine Quick actions do while nothing is connected (spec.md section 6.1).
 *
 * A wall of "Not available" reads as an app that is broken rather than one waiting for hardware, so
 * the offline arrangement puts the one thing there is to do in its place.
 */
export const ConnectC64Card = () => {
  const navigate = useStableNavigate();
  const { devices, selectedDeviceId } = useSavedDevices();
  // A device that has connected before is out of reach, not missing; the app connects to it again by itself.
  const knownDevice = Boolean(devices.find((device) => device.id === selectedDeviceId)?.lastSuccessfulConnectionAt);
  const copy = thisAppConnectionSurfaceCopy().homeCard;
  const title = knownDevice ? t("home.connect.awayTitle", copy.awayTitle) : t("home.connect.title", copy.title);

  return (
    <CollapsibleSection
      scope="home"
      id="connect-c64"
      title={title}
      summary={copy.summary}
      icon={Wifi}
      defaultOpen
      testId="home-connect-c64"
    >
      <div className="space-y-3 p-4 pt-0">
        <HomeConnectionHelpCard
          allGood={
            <>
              <p className="text-sm text-muted-foreground">
                {knownDevice ? t("home.connect.awayBody", copy.awayBody) : t("home.connect.body", copy.body)}
              </p>
              <p className="text-sm text-muted-foreground">{copy.reach}</p>
            </>
          }
        />
        <div className="flex flex-wrap gap-2">
          <ConnectC64Button testId="home-connect-c64-wizard" variant={knownDevice ? "outline" : "default"} />
          {knownDevice ? (
            <Button
              onClick={() => {
                navigate("/settings");
                requestSectionOpen("settings", "connection");
              }}
              data-testid="home-connect-c64-setup"
              variant="outline"
              className="min-h-11"
            >
              {t("home.connect.settings", copy.settings)}
            </Button>
          ) : null}
          <Button
            onClick={() => requestModeDialog("enter")}
            data-testid="home-connect-c64-use-sid-player"
            variant="outline"
            className="min-h-11"
          >
            {MODE_COPY.menu.use}
          </Button>
        </div>
      </div>
    </CollapsibleSection>
  );
};
