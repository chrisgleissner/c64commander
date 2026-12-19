/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useState } from "react";
import { useCandidateInteraction } from "@/hooks/useCandidateInteraction";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { WelcomeFoundDevice } from "@/lib/welcome/welcomeDevice";

export type FoundDeviceCardProps = {
  device: WelcomeFoundDevice;
  heading: string;
  useLabel: string;
  busyLabel: string;
  busy: boolean;
  anyBusy: boolean;
  passwordLabel: string;
  onUse: (device: WelcomeFoundDevice, password?: string) => void;
};

/** A C64 the search found. The whole name is shown, wrapped, so two machines can be told apart. */
export function FoundDeviceCard({
  device,
  heading,
  useLabel,
  busyLabel,
  busy,
  anyBusy,
  passwordLabel,
  onUse,
}: FoundDeviceCardProps) {
  const [password, setPassword] = useState("");
  const [askingPassword, setAskingPassword] = useState(false);
  const idPart = device.id;
  useCandidateInteraction(`welcome-card-${device.id}`, askingPassword, [device.id]);

  const use = () => {
    if (device.requiresPassword && !askingPassword) {
      setAskingPassword(true);
      return;
    }
    onUse(device, device.requiresPassword ? password : undefined);
  };

  return (
    <section
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-lg border border-primary bg-card p-2"
      data-testid={`welcome-found-device-${idPart}`}
    >
      <div className={askingPassword ? "col-span-2" : undefined}>
        <p className="text-sm text-muted-foreground" data-guided-type="caption">
          {heading}
        </p>
        <p className="break-words text-base font-semibold" data-guided-type="body">
          {device.title}
        </p>
      </div>
      {askingPassword ? (
        <div className="space-y-1">
          <Label htmlFor={`welcome-password-${idPart}`} className="text-sm">
            {passwordLabel}
          </Label>
          <Input
            id={`welcome-password-${idPart}`}
            type="password"
            value={password}
            autoComplete="off"
            onChange={(event) => setPassword(event.target.value)}
            className="min-h-11"
            data-testid={`welcome-found-password-${idPart}`}
          />
        </div>
      ) : null}
      <Button
        type="button"
        className="min-h-11"
        disabled={anyBusy}
        onClick={use}
        data-guided-type="button"
        data-testid={`welcome-use-discovered-device-${idPart}`}
      >
        {busy ? busyLabel : useLabel}
      </Button>
    </section>
  );
}
