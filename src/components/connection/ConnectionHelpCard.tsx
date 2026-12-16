/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Fragment } from "react";
import { Button } from "@/components/ui/button";
import type { SituationId } from "@/lib/connection/connectionHelp";
import type {
  ConnectionHelpAction,
  ConnectionHelpActionId,
  ConnectionHelpCopy,
} from "@/lib/connection/connectionHelpCopy";
import { cn } from "@/lib/utils";

export type ConnectionHelpCardProps = {
  situation: SituationId;
  copy: ConnectionHelpCopy;
  onAction: (actionId: ConnectionHelpActionId) => void;
  /** A line under the buttons while something runs in the background, such as the setup watch. */
  waiting?: string;
  repairing?: boolean;
  /** Keeps test ids unique when two cards are on one page. */
  testIdPrefix?: string;
  /** Diagnostics shows the healthy state; everywhere else the card is absent when nothing is wrong. */
  showAllGood?: boolean;
  /** A surface that already shows the title in its own header turns this off. */
  showTitle?: boolean;
  /** Diagnostics matches the size and spacing of its own panels. */
  density?: "comfortable" | "compact";
  className?: string;
};

const EMPHASIS = /\*\*(.+?)\*\*/g;

/** Only `**word**` is emphasis. Nothing else is interpreted. */
export const renderEmphasis = (text: string) => {
  const parts = text.split(EMPHASIS);
  return parts.map((part, index) =>
    index % 2 === 1 ? <strong key={index}>{part}</strong> : <Fragment key={index}>{part}</Fragment>,
  );
};

export function ConnectionHelpCard({
  situation,
  copy,
  onAction,
  waiting,
  repairing = false,
  testIdPrefix,
  showAllGood = false,
  showTitle = true,
  density = "comfortable",
  className,
}: ConnectionHelpCardProps) {
  const compact = density === "compact";
  if (situation === "all-good" && !showAllGood) return null;
  const testId = (name: string) => (testIdPrefix ? `${testIdPrefix}-${name}` : name);
  const renderButton = (action: ConnectionHelpAction, variant: "default" | "outline", name: string) => (
    <Button
      type="button"
      variant={variant}
      disabled={repairing}
      onClick={() => onAction(action.id)}
      data-testid={testId(name)}
      className="h-auto max-w-full whitespace-normal py-2 text-center"
    >
      {action.label}
    </Button>
  );

  return (
    <section
      className={cn(
        "border border-border/70 bg-card text-foreground",
        compact ? "space-y-2 rounded-panel px-3 py-2 text-sm" : "space-y-3 rounded-lg p-4 text-base",
        className,
      )}
      data-testid={testId("connection-help-card")}
      data-situation={situation}
    >
      {showTitle ? (
        <h3 className={cn("font-semibold leading-tight", compact ? "text-sm" : "text-base")}>{copy.title}</h3>
      ) : null}
      <p>{copy.lead}</p>
      {copy.steps.length > 0 ? (
        <ol className={cn("list-decimal pl-6", compact ? "space-y-1" : "space-y-2")}>
          {copy.steps.map((step, index) => (
            <li key={step} className="whitespace-pre-line" data-testid={testId(`connection-help-step-${index + 1}`)}>
              {renderEmphasis(step)}
            </li>
          ))}
        </ol>
      ) : null}
      {copy.notes.map((note) => (
        <p key={note} className="text-sm text-muted-foreground">
          {note}
        </p>
      ))}
      {copy.primary || copy.secondary ? (
        <div className="flex flex-wrap gap-2">
          {copy.primary ? renderButton(copy.primary, "default", "connection-help-primary") : null}
          {copy.secondary ? renderButton(copy.secondary, "outline", "connection-help-secondary") : null}
        </div>
      ) : null}
      {waiting ? (
        <p role="status" className="text-sm text-muted-foreground" data-testid={testId("connection-help-waiting")}>
          {waiting}
        </p>
      ) : null}
    </section>
  );
}
