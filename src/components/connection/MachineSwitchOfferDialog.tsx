/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useRef, useSyncExternalStore } from "react";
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
import { useConnectionState } from "@/hooks/useConnectionState";
import { useSavedDeviceSwitching } from "@/hooks/useSavedDeviceSwitching";
import { useSavedDevices } from "@/hooks/useSavedDevices";
import { useWelcomeActive } from "@/hooks/useWelcomeActive";
import { useAppMode } from "@/lib/appMode/appModeStore";
import { hasLiveAvMirror, readAvMirrorRetargetState } from "@/lib/connection/deviceRetarget";
import {
  clearMachineSwitchOffer,
  declineMachineSwitchOffer,
  dismissMachineSwitchOffer,
  getMachineSwitchOffer,
  subscribeMachineSwitchOffer,
} from "@/lib/connection/machineSwitchOffer";
import { thisAppConnectionSurfaceCopy } from "@/lib/connection/connectionSurfaceCopy";
import { addLog } from "@/lib/logging";
import { isAnyPlaybackActive, subscribeActivePlayback } from "@/lib/playback/activePlaybackSession";
import { buildSavedDevicePrimaryLabel } from "@/lib/savedDevices/store";
import { avMirrorSession } from "@/lib/streams/avMirrorSession";
import { reportUserError } from "@/lib/uiErrors";

const copy = thisAppConnectionSurfaceCopy().machineSwitch;

const subscribeInterruptions = (listener: () => void) => {
  const stopPlayback = subscribeActivePlayback(listener);
  const stopMirror = avMirrorSession.subscribe(listener);
  return () => {
    stopPlayback();
    stopMirror();
  };
};

/** Switching stops playback and Live View, so the question waits until neither is running. */
const isPlaybackOrLiveViewRunning = () => isAnyPlaybackActive() || hasLiveAvMirror(readAvMirrorRetargetState());

/**
 * Asks before the app moves to a C64 that is not the one the user had selected. The selected C64 stays as
 * it is when the user stays; the question is not asked again for that machine in the same session.
 */
export function MachineSwitchOfferDialog() {
  const offer = useSyncExternalStore(subscribeMachineSwitchOffer, getMachineSwitchOffer, getMachineSwitchOffer);
  const connection = useConnectionState();
  const saved = useSavedDevices();
  const welcomeActive = useWelcomeActive();
  const sidPlayer = useAppMode() === "sid-player";
  const running = useSyncExternalStore(
    subscribeInterruptions,
    isPlaybackOrLiveViewRunning,
    isPlaybackOrLiveViewRunning,
  );
  const switchSavedDevice = useSavedDeviceSwitching();
  const switching = useRef(false);

  const target = offer ? saved.devices.find((device) => device.id === offer.deviceId) : undefined;
  const origin = offer ? saved.devices.find((device) => device.id === offer.fromDeviceId) : undefined;
  const stale =
    offer !== null &&
    (!target || saved.selectedDeviceId !== offer.fromDeviceId || connection.state === "REAL_CONNECTED");
  useEffect(() => {
    if (stale) clearMachineSwitchOffer();
  }, [stale]);

  const open =
    offer !== null && !stale && !running && !welcomeActive && !sidPlayer && connection.state !== "DISCOVERING";

  const switchNow = async () => {
    if (!offer || switching.current) return;
    switching.current = true;
    const deviceId = offer.deviceId;
    clearMachineSwitchOffer();
    try {
      const result = await switchSavedDevice(deviceId);
      if (typeof result === "object" && result !== null && "ok" in result && result.ok === false) {
        throw new Error((result as { error?: string | null }).error ?? copy.noAnswer);
      }
    } catch (error) {
      addLog("warn", "Switching to the C64 that answered failed", { deviceId, error: (error as Error).message });
      reportUserError({
        operation: "MACHINE_SWITCH_OFFER",
        title: copy.errorTitle,
        description: (error as Error).message,
        error,
      });
    } finally {
      switching.current = false;
    }
  };

  const label = (device: typeof target) => (device ? buildSavedDevicePrimaryLabel(device) : copy.fallbackLabel);

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !switching.current) dismissMachineSwitchOffer();
      }}
    >
      <AlertDialogContent data-testid="machine-switch-offer-dialog">
        <AlertDialogHeader hideClose>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription className="not-sr-only">
            {copy.body(label(origin), label(target))}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel
            id="machine-switch-offer-stay"
            data-testid="machine-switch-offer-stay"
            data-open-focus
            onClick={declineMachineSwitchOffer}
          >
            {copy.stay}
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={() => void switchNow()}
            id="machine-switch-offer-switch"
            data-testid="machine-switch-offer-switch"
          >
            {copy.switch}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
