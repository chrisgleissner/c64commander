/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { cn } from "@/lib/utils";

export type WelcomeChoiceCardProps = {
  testId: string;
  title: string;
  line: string;
  selected: boolean;
  initialFocus?: boolean;
  onChoose: () => void;
};

/** One of the three ways to start. All three look the same, so none reads as the default. */
export function WelcomeChoiceCard({ testId, title, line, selected, initialFocus, onChoose }: WelcomeChoiceCardProps) {
  return (
    <button
      type="button"
      onClick={onChoose}
      aria-pressed={selected}
      data-testid={testId}
      data-welcome-initial-focus={initialFocus ? "" : undefined}
      className={cn(
        "flex min-h-11 w-full flex-col items-start justify-center rounded-lg border bg-card px-2 py-0.5 text-left",
        selected ? "border-primary" : "border-border",
      )}
    >
      <span className="text-base font-semibold leading-[1.2]" data-guided-type="body">
        {title}
      </span>
      <span className="text-sm leading-tight text-muted-foreground" data-guided-type="caption">
        {line}
      </span>
    </button>
  );
}
