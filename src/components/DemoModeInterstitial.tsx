/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { cn } from "@/lib/utils";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OPEN_FOCUS_ATTR } from "@/components/ui/interstitialFocus";
import { variant } from "@/generated/variant";
import { useConnectionState } from "@/hooks/useConnectionState";
import { useCheckedHostSave } from "@/hooks/useCheckedHostSave";
import { useWelcomeActive } from "@/hooks/useWelcomeActive";
import { declineDemoMode } from "@/lib/connection/connectionManager";
import { hasNeverConnectedDevice } from "@/lib/connection/demoOfferMemory";
import { acceptAutomaticDemoOffer } from "@/lib/connection/demoOfferAcceptance";
import { describeHostSaveFailure } from "@/lib/connection/hostSaveMessages";
import { appDeviceName } from "@/lib/docs/deviceNames";
import { openWelcome } from "@/lib/welcome/welcomeSession";
import { resolveDeviceHostFromStorage } from "@/lib/c64api";
import { DEFAULT_DEVICE_HOST } from "@/lib/c64api/hostConfig";
import { useDisplayProfile } from "@/hooks/useDisplayProfile";

/**
 * The dialog's words, in one place.
 *
 * `DialogDescription` is sr-only in this app (see components/ui/dialog.tsx), so the same sentences
 * are rendered twice — once as the accessible description, once as visible body copy that bolds
 * the hostname. Splitting at the hostname is what lets both come from these constants instead of
 * being written out twice and drifting apart.
 *
 * An address is named only for somebody whose C64 connected before: for a first-time user it would be the
 * built-in default, which they never typed.
 */
const TITLE_NEVER_CONNECTED = "Connect your C64";
const TITLE_CONNECTED_BEFORE = "Can't reach your C64";
const NOT_FOUND_NEVER_CONNECTED =
  "Your C64 did not answer. Connect it to use it here, or continue in Demo Mode with a simulated C64.";
const NOT_FOUND_PREFIX = "Your C64 does not answer at";
const NOT_FOUND_SUFFIX = ". Connect it again, or continue in Demo Mode with a simulated C64.";
const noNetworkMessage = (phone: string) =>
  `This ${phone} has no network connection, so your C64 cannot be reached. Connect to your home network and try ` +
  "again, or continue in Demo Mode with a simulated C64.";

/*
 * Shorter copy for the compact profile, saying the same thing.
 *
 * On a 320x427 panel above a gesture bar the offer has about 330px. Five lines of prose left the
 * second button half off screen, and a tap on its hidden half reached the backdrop, which declines.
 * With the Pixel's status bar as well the dialog is 283px tall, and a third line of prose ran under
 * the buttons, which stay put while the prose scrolls: two lines is what fits.
 */
const NO_NETWORK_MESSAGE_COMPACT = "No network. Demo Mode can simulate a C64.";
const notFoundNeverConnectedCompact = (phone: string) =>
  `Your C64 did not answer. Demo Mode runs a simulated C64 on this ${phone}.`;
const notFoundSuffixCompact = (phone: string) => `. Demo Mode runs a simulated C64 on this ${phone}.`;

const COMPACT_HEADER_STYLE = { paddingTop: "0.125rem", paddingBottom: "0.125rem" };

/** A first-time user's address is the built-in default unless they typed another, and they never typed that one. */
const hostToPrefill = (storedHost: string) =>
  hasNeverConnectedDevice() && storedHost === DEFAULT_DEVICE_HOST ? "" : storedHost;

export function DemoModeInterstitial() {
  const { demoInterstitialVisible, demoInterstitialReason } = useConnectionState();
  const { profile } = useDisplayProfile();
  const welcomeActive = useWelcomeActive();
  const [deviceHostInput, setDeviceHostInput] = useState("");
  const [hostError, setHostError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const checkHostSave = useCheckedHostSave();
  const hostCheck = useRef<AbortController | null>(null);
  const dismissedBySave = useRef(false);
  const abortHostCheck = () => hostCheck.current?.abort();
  useEffect(() => () => hostCheck.current?.abort(), []);

  useEffect(() => {
    if (!demoInterstitialVisible && !dismissedBySave.current) hostCheck.current?.abort();
    dismissedBySave.current = false;
    if (demoInterstitialVisible) {
      setDeviceHostInput(hostToPrefill(resolveDeviceHostFromStorage()));
      setHostError(null);
    }
  }, [demoInterstitialVisible]);

  if (!demoInterstitialVisible) return null;

  const attemptedHost = resolveDeviceHostFromStorage();
  const phone = appDeviceName(variant.appId);
  const neverConnected = hasNeverConnectedDevice();
  // With no network there is no host to reach and no scan to repeat, so the dialog drops the
  // hostname field and Save & retry: offering either would invite the user to answer a question
  // that cannot change the outcome until they turn a network back on.
  const noNetwork = demoInterstitialReason === "no-network";
  const compact = profile === "compact";
  const title = neverConnected ? TITLE_NEVER_CONNECTED : TITLE_CONNECTED_BEFORE;
  const namesHost = !noNetwork && !neverConnected;
  const notFoundSuffix = compact ? notFoundSuffixCompact(phone) : NOT_FOUND_SUFFIX;
  const unreachableMessage = neverConnected
    ? compact
      ? notFoundNeverConnectedCompact(phone)
      : NOT_FOUND_NEVER_CONNECTED
    : `${NOT_FOUND_PREFIX} ${attemptedHost}${notFoundSuffix}`;
  const message = noNetwork ? (compact ? NO_NETWORK_MESSAGE_COMPACT : noNetworkMessage(phone)) : unreachableMessage;

  const handleSaveAndRetry = async () => {
    abortHostCheck();
    const controller = new AbortController();
    hostCheck.current = controller;
    setChecking(true);
    try {
      const outcome = await checkHostSave(deviceHostInput, attemptedHost, {
        dismissInterstitial: true,
        trigger: "settings",
        signal: controller.signal,
        onOfferDismissedBySave: () => {
          dismissedBySave.current = true;
        },
      });
      if (!controller.signal.aborted) setHostError(describeHostSaveFailure(outcome));
    } catch (error) {
      setHostError(error instanceof Error ? error.message : String(error));
    } finally {
      setChecking(false);
    }
  };

  return (
    <Dialog
      open={demoInterstitialVisible && !welcomeActive}
      // Closing the offer (×, Back, a tap outside) turns it down: the simulated device is already
      // standing in behind it, and leaving it there would accept an offer the user refused.
      onOpenChange={(open) => {
        if (!open) {
          abortHostCheck();
          void declineDemoMode();
        }
      }}
    >
      {/* Compact: the default 24 px padding and 16 px gaps took 80 of the 283 px this offer gets. */}
      <DialogContent className={cn(compact && "gap-1 px-4 py-2")}>
        <DialogHeader style={compact ? COMPACT_HEADER_STYLE : undefined}>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription data-testid="demo-interstitial-description">{message}</DialogDescription>
        </DialogHeader>
        <p
          className={cn("px-4 text-sm text-muted-foreground sm:px-6", compact ? "pt-0" : "pt-1")}
          data-testid="demo-interstitial-message"
        >
          {namesHost ? (
            <>
              {NOT_FOUND_PREFIX} <strong data-testid="demo-interstitial-hostname">{attemptedHost}</strong>
              {notFoundSuffix}
            </>
          ) : (
            message
          )}
        </p>
        {/* Connecting comes first, so it is the first action in the focus order and on screen as the offer opens. */}
        <DialogFooter
          className={
            noNetwork
              ? cn("sticky bottom-0 z-10 border-t border-border bg-background", compact ? "pt-1" : "pt-3")
              : undefined
          }
        >
          <div className={cn("flex w-full flex-col sm:flex-row-reverse sm:justify-start", compact ? "gap-1" : "gap-2")}>
            <Button
              variant="default"
              {...{ [OPEN_FOCUS_ATTR]: "" }}
              data-testid="demo-interstitial-connect"
              onClick={() => {
                abortHostCheck();
                openWelcome({ mode: "manual" });
              }}
            >
              Connect your C64
            </Button>
            <Button
              variant="secondary"
              data-testid="demo-interstitial-continue"
              onClick={() => {
                void acceptAutomaticDemoOffer();
              }}
            >
              Continue in Demo Mode
            </Button>
            {noNetwork ? (
              <Button
                variant="outline"
                data-testid="demo-interstitial-retry"
                onClick={() => {
                  void declineDemoMode({ retry: "manual" });
                }}
              >
                Try again
              </Button>
            ) : null}
          </div>
        </DialogFooter>
        {noNetwork ? null : (
          <div className="space-y-2 px-4 pb-2 sm:px-6">
            <Label htmlFor="demo-device-host">Your C64's name or address</Label>
            <Input
              id="demo-device-host"
              data-testid="demo-interstitial-host-input"
              data-t9-mode="hostname"
              value={deviceHostInput}
              onChange={(e) => {
                setDeviceHostInput(e.target.value);
                setHostError(null);
              }}
              placeholder={namesHost ? attemptedHost : ""}
            />
            {hostError ? (
              <p className="text-xs text-destructive" data-testid="demo-interstitial-host-error">
                {hostError}
              </p>
            ) : null}
            <div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-start">
              <Button
                variant="secondary"
                data-testid="demo-interstitial-save-retry"
                disabled={checking}
                onClick={() => void handleSaveAndRetry()}
              >
                Save & retry
              </Button>
              <Button
                variant="outline"
                data-testid="demo-interstitial-retry"
                onClick={() => {
                  void declineDemoMode({ retry: "manual" });
                }}
              >
                Retry connection
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
