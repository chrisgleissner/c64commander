/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { ReactNode, Ref } from "react";
import { Button } from "@/components/ui/button";

export type GuidedPanelFooterProps = {
  /** "tour" gives `tour-skip`, `tour-back` and `tour-next`; "welcome" gives the `welcome-` ones. */
  testIdPrefix: string;
  onSkip: () => void;
  /** "Skip" by default; the wizard opened by hand says "Close", because it leaves everything as it was. */
  skipLabel?: string;
  onBack: () => void;
  backDisabled: boolean;
  backHidden?: boolean;
  primaryLabel: string;
  primaryVariant?: "default" | "outline";
  onPrimary: () => void;
  primaryDisabled?: boolean;
  primaryRef?: Ref<HTMLButtonElement>;
  /** A control that belongs only to one of the two, placed before Skip. */
  leading?: ReactNode;
};

/** Skip on the left, then Back and the step's primary button, as the welcome and the tour both show them. */
export function GuidedPanelFooter({
  testIdPrefix,
  onSkip,
  skipLabel = "Skip",
  onBack,
  backDisabled,
  backHidden = false,
  primaryLabel,
  primaryVariant,
  onPrimary,
  primaryDisabled,
  primaryRef,
  leading,
}: GuidedPanelFooterProps) {
  return (
    <div className="flex items-center gap-2 pt-1">
      {leading}
      <Button
        variant="ghost"
        aria-label={testIdPrefix === "tour" ? "Skip tour" : undefined}
        onClick={onSkip}
        className="mr-auto min-h-11"
        data-guided-type="button"
        data-testid={`${testIdPrefix}-skip`}
      >
        {skipLabel}
      </Button>
      {backHidden ? null : (
        <Button
          variant="outline"
          onClick={onBack}
          disabled={backDisabled}
          className="min-h-11"
          data-guided-type="button"
          data-testid={`${testIdPrefix}-back`}
        >
          Back
        </Button>
      )}
      <Button
        ref={primaryRef}
        variant={primaryVariant}
        onClick={onPrimary}
        disabled={primaryDisabled}
        className="min-h-11"
        data-guided-type="button"
        data-testid={`${testIdPrefix}-next`}
      >
        {primaryLabel}
      </Button>
    </div>
  );
}
