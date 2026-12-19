/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useCandidateInteractionVersion } from "@/hooks/useCandidateInteraction";
import { useAutoConnect, useGoBackFromAutoConnected } from "@/hooks/useAutoConnect";
import { useConnectionState } from "@/hooks/useConnectionState";
import { useDeviceDiscovery } from "@/hooks/useDeviceDiscovery";
import { useWelcomeActive } from "@/hooks/useWelcomeActive";
import {
  getAutoConnect,
  keepAutoConnected,
  soleCandidateToAutoConnect,
  subscribeAutoConnect,
} from "@/lib/connection/autoConnectSingle";
import { isAutomaticResultOpenToConnect } from "@/lib/connection/autoConnectEligibility";
import { formatDiscoveredDeviceSubtitle, formatDiscoveredDeviceTitle } from "@/lib/deviceDiscovery/display";
import { thisAppConnectionSurfaceCopy } from "@/lib/connection/connectionSurfaceCopy";
import { addLog, buildErrorLogDetails } from "@/lib/logging";

const copy = thisAppConnectionSurfaceCopy().autoConnect;

/** How long the dialog waits for the connection before it offers a way out. */
export const AUTO_CONNECT_CLOSE_AFTER_MS = 15_000;

/**
 * Connects to the only C64 a search found, for somebody who has never connected, and shows which C64 it is.
 * "Not this one" switches back to the saved device that was selected before. The welcome starts the connection
 * itself on its connect step; this component then only shows the confirmation.
 */
export function AutoConnectSingle() {
  const discovery = useDeviceDiscovery();
  const connection = useConnectionState();
  const welcomeActive = useWelcomeActive();
  const auto = useSyncExternalStore(subscribeAutoConnect, getAutoConnect, getAutoConnect);
  const autoConnect = useAutoConnect();
  const goBack = useGoBackFromAutoConnected();
  useCandidateInteractionVersion();

  const candidate = isAutomaticResultOpenToConnect(discovery)
    ? soleCandidateToAutoConnect(discovery.candidates, discovery.phase)
    : null;
  const ready = candidate !== null && !welcomeActive && connection.state === "OFFLINE_NO_DEMO" && auto.phase === "idle";

  useEffect(() => {
    if (ready) autoConnect(candidate);
  }, [autoConnect, candidate, ready]);

  const notThisOne = () => {
    goBack().catch((error: unknown) =>
      addLog("warn", "Switching back after declining a C64 failed", buildErrorLogDetails(error as Error)),
    );
  };

  const confirming = auto.phase === "confirming";
  const useItRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) useItRef.current?.focus();
  }, [confirming]);
  const connecting = auto.phase === "connecting";
  const [waitedLongEnough, setWaitedLongEnough] = useState(false);
  useEffect(() => {
    setWaitedLongEnough(false);
    if (!connecting) return undefined;
    const timer = setTimeout(() => setWaitedLongEnough(true), AUTO_CONNECT_CLOSE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [connecting]);
  const canClose = connecting && waitedLongEnough;
  const closeWhileConnecting = () => {
    if (getAutoConnect().phase === "connecting") notThisOne();
  };
  const connectingBehindWelcome = auto.phase === "connecting" && welcomeActive;
  const shown = auto.phase === "idle" || connectingBehindWelcome ? null : auto.candidate;
  return (
    <AlertDialog
      open={shown !== null}
      onOpenChange={(next) => {
        if (next) return;
        if (confirming) keepAutoConnected();
        else if (canClose) closeWhileConnecting();
      }}
    >
      <AlertDialogContent data-testid="auto-connect-dialog">
        <AlertDialogHeader hideClose className="sticky top-0 z-10">
          <AlertDialogTitle>{confirming ? copy.title : copy.connecting}</AlertDialogTitle>
          <AlertDialogDescription className="not-sr-only">
            {shown ? (
              <>
                <span className="block font-medium" data-testid="auto-connect-device">
                  {formatDiscoveredDeviceTitle(shown)}
                </span>
                <span className="block">{formatDiscoveredDeviceSubtitle(shown)}</span>
              </>
            ) : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {confirming ? (
          <AlertDialogFooter className="sticky bottom-0 border-t border-border bg-background">
            <AlertDialogAction
              ref={useItRef}
              onClick={keepAutoConnected}
              id="auto-connect-use-it"
              data-testid="auto-connect-use-it"
              data-open-focus
            >
              {copy.useIt}
            </AlertDialogAction>
            <AlertDialogCancel
              onClick={notThisOne}
              id="auto-connect-not-this-one"
              data-testid="auto-connect-not-this-one"
            >
              {copy.notThisOne}
            </AlertDialogCancel>
          </AlertDialogFooter>
        ) : null}
        {canClose ? (
          <AlertDialogFooter className="sticky bottom-0 border-t border-border bg-background">
            <AlertDialogCancel onClick={closeWhileConnecting} id="auto-connect-close" data-testid="auto-connect-close">
              {copy.close}
            </AlertDialogCancel>
          </AlertDialogFooter>
        ) : null}
      </AlertDialogContent>
    </AlertDialog>
  );
}
