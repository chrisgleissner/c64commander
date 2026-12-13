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
  /** Keeps test ids unique when two cards are on one page. */
  testIdPrefix?: string;
  /** Diagnostics shows the healthy state; everywhere else the card is absent when nothing is wrong. */
  showAllGood?: boolean;
  /** A surface that already shows the title in its own header turns this off. */
  showTitle?: boolean;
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
  testIdPrefix,
  showAllGood = false,
  showTitle = true,
  className,
}: ConnectionHelpCardProps) {
  if (situation === "all-good" && !showAllGood) return null;
  const testId = (name: string) => (testIdPrefix ? `${testIdPrefix}-${name}` : name);
  const renderButton = (action: ConnectionHelpAction, variant: "default" | "outline", name: string) => (
    <Button type="button" variant={variant} onClick={() => onAction(action.id)} data-testid={testId(name)}>
      {action.label}
    </Button>
  );

  return (
    <section
      className={cn("space-y-3 rounded-lg border border-border/70 bg-card p-4 text-base text-foreground", className)}
      data-testid={testId("connection-help-card")}
      data-situation={situation}
    >
      {showTitle ? <h3 className="text-base font-semibold leading-tight">{copy.title}</h3> : null}
      <p>{copy.lead}</p>
      {copy.steps.length > 0 ? (
        <ol className="list-decimal space-y-2 pl-6">
          {copy.steps.map((step, index) => (
            <li key={step} data-testid={testId(`connection-help-step-${index + 1}`)}>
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
