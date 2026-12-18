/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

export type GuidedPanelHeaderProps = {
  titleId: string;
  title: string;
  stepNumber: number;
  stepCount: number;
  /** "tour" gives `tour-progress`, "welcome" gives `welcome-progress`. */
  testIdPrefix: string;
};

/** The title and step counter shared by the welcome and the tour, so the two read as one guide. */
export function GuidedPanelHeader({ titleId, title, stepNumber, stepCount, testIdPrefix }: GuidedPanelHeaderProps) {
  const stage = testIdPrefix === "welcome" ? "Setup" : "Tour";
  return (
    <div className="flex items-start justify-between gap-3">
      <h2 id={titleId} className="min-w-0 break-words text-lg font-semibold leading-tight" data-guided-type="title">
        {title}
      </h2>
      {stepCount > 1 ? (
        <p
          className="shrink-0 self-center whitespace-nowrap rounded-md bg-muted px-2 py-0.5 text-sm tabular-nums text-muted-foreground"
          data-guided-type="caption"
          data-testid={`${testIdPrefix}-progress`}
          data-step={stepNumber}
          data-step-count={stepCount}
        >
          <span aria-hidden="true" className="block whitespace-nowrap text-center leading-tight">
            {stage} {stepNumber}/{stepCount}
          </span>
          <span className="sr-only">
            {stage}. Step {stepNumber} of {stepCount}
          </span>
        </p>
      ) : null}
    </div>
  );
}
