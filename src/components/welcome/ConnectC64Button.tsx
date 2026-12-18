/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Button, type ButtonProps } from "@/components/ui/button";
import { useConnectionState } from "@/hooks/useConnectionState";
import { openWelcome } from "@/lib/welcome/welcomeSession";

export const connectC64Label = (connected: boolean): string => (connected ? "Connect another C64" : "Connect your C64");

export type ConnectC64ButtonProps = {
  testId: string;
  variant?: ButtonProps["variant"];
  className?: string;
  /** Runs before the wizard opens, for a surface that must close first. */
  beforeOpen?: () => void;
};

/** Opens the connection wizard by hand. Every place that offers it uses this button, so the label is one thing everywhere. */
export function ConnectC64Button({ testId, variant = "outline", className, beforeOpen }: ConnectC64ButtonProps) {
  const connected = useConnectionState().state === "REAL_CONNECTED";
  return (
    <Button
      type="button"
      variant={variant}
      className={className ? `min-h-11 ${className}` : "min-h-11"}
      data-testid={testId}
      onClick={() => {
        beforeOpen?.();
        openWelcome({ mode: "manual" });
      }}
    >
      {connectC64Label(connected)}
    </Button>
  );
}
