/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { cn } from "@/lib/utils";
import { useEffect, useState } from "react";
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
import { useConnectionState } from "@/hooks/useConnectionState";
import { declineDemoMode } from "@/lib/connection/connectionManager";
import { acceptAutomaticDemoOffer } from "@/lib/connection/demoOfferAcceptance";
import { resolveDeviceHostFromStorage } from "@/lib/c64api";
import { checkAndSaveHost } from "@/lib/connection/checkedHostSave";
import { useDisplayProfile } from "@/hooks/useDisplayProfile";

/**
 * The dialog's words, in one place.
 *
 * `DialogDescription` is sr-only in this app (see components/ui/dialog.tsx), so the same sentences
 * are rendered twice — once as the accessible description, once as visible body copy that bolds
 * the hostname. Splitting at the hostname is what lets both come from these constants instead of
 * being written out twice and drifting apart.
 */
const NOT_FOUND_PREFIX = "No C64U was found at";
const NOT_FOUND_SUFFIX =
  ". You can continue in Demo Mode using the built-in simulated device, or retry connecting to real hardware.";
const NO_NETWORK_MESSAGE =
  "This device has no network connection, so no C64U can be reached. You can continue in Demo Mode using the " +
  "built-in simulated device, or connect to a network and try again.";

/*
 * Shorter copy for the compact profile, saying the same thing.
 *
 * On a 320x427 panel above a gesture bar the offer has about 330px. Five lines of prose left the
 * second button half off screen, and a tap on its hidden half reached the backdrop, which declines.
 * With the Pixel's status bar as well the dialog is 283px tall, and a third line of prose ran under
 * the buttons, which stay put while the prose scrolls: two lines is what fits.
 */
const NO_NETWORK_MESSAGE_COMPACT = "No network. Demo Mode can simulate a C64.";
const NOT_FOUND_SUFFIX_COMPACT = ". Demo Mode runs the app against a simulated device on this phone.";

export function DemoModeInterstitial() {
  const { demoInterstitialVisible, demoInterstitialReason } = useConnectionState();
  const { profile } = useDisplayProfile();
  const [deviceHostInput, setDeviceHostInput] = useState("");
  const [hostError, setHostError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (demoInterstitialVisible) {
      setDeviceHostInput(resolveDeviceHostFromStorage());
      setHostError(null);
    }
  }, [demoInterstitialVisible]);

  if (!demoInterstitialVisible) return null;

  const attemptedHost = resolveDeviceHostFromStorage();
  // With no network there is no host to reach and no scan to repeat, so the dialog drops the
  // hostname field and Save & retry: offering either would invite the user to answer a question
  // that cannot change the outcome until they turn a network back on.
  const noNetwork = demoInterstitialReason === "no-network";
  const compact = profile === "compact";
  const notFoundSuffix = compact ? NOT_FOUND_SUFFIX_COMPACT : NOT_FOUND_SUFFIX;
  const noNetworkMessage = compact ? NO_NETWORK_MESSAGE_COMPACT : NO_NETWORK_MESSAGE;
  const message = noNetwork ? noNetworkMessage : `${NOT_FOUND_PREFIX} ${attemptedHost}${notFoundSuffix}`;

  const handleSaveAndRetry = async () => {
    setChecking(true);
    try {
      const outcome = await checkAndSaveHost(deviceHostInput, attemptedHost, {
        dismissInterstitial: true,
        trigger: "settings",
      });
      if (outcome.status === "no-answer") setHostError(`Nothing answered at ${outcome.host}.`);
      else if (outcome.status === "not-a-c64")
        setHostError(`Something answered at ${outcome.host}, but it is not a C64.`);
      else setHostError(null);
    } catch (error) {
      setHostError(error instanceof Error ? error.message : String(error));
    } finally {
      setChecking(false);
    }
  };

  return (
    <Dialog
      open={demoInterstitialVisible}
      // Closing the offer (×, Back, a tap outside) turns it down: the simulated device is already
      // standing in behind it, and leaving it there would accept an offer the user refused.
      onOpenChange={(open) => {
        if (!open) void declineDemoMode();
      }}
    >
      {/* Compact: the default 24 px padding and 16 px gaps took 80 of the 283 px this offer gets. */}
      <DialogContent className={cn(compact && "gap-2 p-4")}>
        <DialogHeader>
          <DialogTitle>Demo Mode</DialogTitle>
          <DialogDescription data-testid="demo-interstitial-description">{message}</DialogDescription>
        </DialogHeader>
        <div className="contents" data-testid="demo-interstitial-scroll">
          <p className="px-4 pt-1 text-sm text-muted-foreground sm:px-6" data-testid="demo-interstitial-message">
            {noNetwork ? (
              noNetworkMessage
            ) : (
              <>
                {NOT_FOUND_PREFIX} <strong data-testid="demo-interstitial-hostname">{attemptedHost}</strong>
                {notFoundSuffix}
              </>
            )}
          </p>
          {noNetwork ? null : (
            <div className="space-y-2 px-4 py-2 sm:px-6">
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
                placeholder={attemptedHost}
              />
              {hostError ? (
                <p className="text-xs text-destructive" data-testid="demo-interstitial-host-error">
                  {hostError}
                </p>
              ) : null}
            </div>
          )}
        </div>
        {/* No field to type into, so the buttons can stay put while prose that wraps further scrolls under them. */}
        <DialogFooter
          className={noNetwork ? "sticky bottom-0 z-10 border-t border-border bg-background pt-3" : undefined}
        >
          {/* Primary first: stacked on a phone it is the one action sure to be on screen when the offer opens. */}
          <div className="flex flex-col gap-2 w-full sm:flex-row-reverse sm:justify-start">
            <Button
              variant="default"
              data-testid="demo-interstitial-continue"
              onClick={() => {
                void acceptAutomaticDemoOffer();
              }}
            >
              Continue in Demo Mode
            </Button>
            {noNetwork ? null : (
              <Button
                variant="secondary"
                data-testid="demo-interstitial-save-retry"
                disabled={checking}
                onClick={() => void handleSaveAndRetry()}
              >
                Save & retry
              </Button>
            )}
            <Button
              variant="outline"
              data-testid="demo-interstitial-retry"
              onClick={() => {
                void declineDemoMode({ retry: "manual" });
              }}
            >
              {noNetwork ? "Try again" : "Retry connection"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
