/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Library } from "lucide-react";
import { CollapsibleSection } from "@/components/CollapsibleSection";
import { Button } from "@/components/ui/button";
import type { HvscPreparationPhase, HvscPreparationState } from "@/lib/hvsc";
import type { HvscStageId } from "@/lib/hvsc/hvscStageModel";
import { HVSC_CANCELED_STATUS_REASON } from "@/lib/hvsc/hvscCancellation";
import { useAppMode } from "@/lib/appMode/appModeStore";
import { formatHvscRelease } from "@/lib/hvsc/hvscReleaseLabel";
import type { HvscArchiveRelease } from "@/lib/hvsc/hvscTypes";
import { HvscStageSteps } from "./HvscStageSteps";
import { ConfirmDestructiveDialog } from "@/components/ConfirmDestructiveDialog";

/** How long the finished steps stay on screen, so the completion is actually seen. */
const COMPLETION_HOLD_MS = 4000;

/**
 * The card's two terminal headings. Exported because `edge-hvsc-ingest-lifecycle` waits for the
 * ready heading and `maestroFlowContracts` checks the flow's wait text against these constants,
 * so a reworded heading fails that test rather than leaving the flow waiting for text that is no
 * longer rendered.
 */
export const HVSC_READY_HEADING = "HVSC ready";
export const HVSC_FAILED_HEADING = "HVSC preparation failed";

export type HvscControlsProps = {
  hvscArchiveRelease?: HvscArchiveRelease | null;
  hvscInstalledVersion?: number | string | null;
  hvscAvailable: boolean;
  hvscUpdating: boolean;
  hvscInProgress: boolean;
  hvscCanIngest: boolean;
  hvscPreparationState: HvscPreparationState;
  preparationSheetOpen?: boolean;
  hvscPreparationStatusLabel: string;
  hvscStage: string | null;
  hvscStageStep?: HvscStageId | null;
  hvscStagePercent: number | null;
  hvscStageDone?: number | null;
  hvscStageTotal?: number | null;
  hvscPreparationFailedPhase?: HvscPreparationPhase;
  hvscPreparationThroughputLabel: string | null;
  /** Ready to use, with the pass that reads every tune again still running. */
  hvscAnalyzing?: boolean;
  hvscPreparationErrorReason: string | null;
  hvscReadySongCount: number;
  hvscSummaryFilesExtracted?: number | null;
  hvscSummaryDurationMs?: number | null;
  hvscSummaryUpdatedAt?: string | null;
  hvscMetadataProgressLabel?: string | null;
  hvscMetadataUpdatedAt?: string | null;
  hvscSonglengthSyntaxErrors: number;
  formatHvscDuration: (durationMs?: number | null) => string;
  formatHvscTimestamp: (value?: string | null) => string;
  onInstall: () => void;
  onIngest: () => void;
  onCancel: () => void;
  onReindex: () => void;
  onReset: () => void;
};

export const HvscControls = ({
  hvscArchiveRelease,
  hvscInstalledVersion,
  hvscAvailable,
  hvscUpdating,
  hvscInProgress,
  hvscCanIngest,
  hvscPreparationState,
  preparationSheetOpen = false,
  hvscPreparationStatusLabel,
  hvscStage,
  hvscStageStep = null,
  hvscStagePercent,
  hvscStageDone = null,
  hvscStageTotal = null,
  hvscPreparationFailedPhase = null,
  hvscPreparationThroughputLabel,
  hvscAnalyzing = false,
  hvscPreparationErrorReason,
  hvscReadySongCount,
  hvscSummaryFilesExtracted,
  hvscSummaryDurationMs,
  hvscSummaryUpdatedAt,
  hvscMetadataProgressLabel,
  hvscMetadataUpdatedAt,
  hvscSonglengthSyntaxErrors,
  formatHvscDuration,
  formatHvscTimestamp,
  onInstall,
  onIngest,
  onCancel,
  onReindex,
  onReset,
}: HvscControlsProps) => {
  const sidPlayer = useAppMode() === "sid-player";
  const readyToUseLabel = "Ready to use: Add items -> HVSC.";
  const isReady = hvscPreparationState === "READY";
  // In SID Player a download the person stopped is back to where it started, not a failure.
  const canceled =
    sidPlayer && hvscPreparationState === "ERROR" && hvscPreparationErrorReason === HVSC_CANCELED_STATUS_REASON;
  const isError = hvscPreparationState === "ERROR" && !canceled;
  const statusLabel = canceled ? "Not downloaded" : hvscPreparationStatusLabel;
  const working = hvscPreparationState !== "NOT_PRESENT" && hvscPreparationState !== "READY";
  // The library can be browsed once it is ready, but the pass that reads every tune again for its
  // name, composer and year starts then and runs for minutes. It is a step of the install, so its
  // progress stays on screen instead of the panel saying "ready" and going quiet.
  const analyzing = isReady && hvscAnalyzing;

  // Keep the steps up for a moment once everything is done. The bar this replaced hid itself the
  // instant the state left DOWNLOADING/INGESTING, so the completion the user had been waiting for was
  // the one frame never rendered — measured on the device, it went from 73% straight to gone.
  const [justCompleted, setJustCompleted] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  useEffect(() => {
    if (hvscUpdating) setResetConfirmOpen(false);
  }, [hvscUpdating]);
  const wasWorkingRef = useRef(false);
  useEffect(() => {
    if (working) {
      wasWorkingRef.current = true;
      setJustCompleted(false);
      return;
    }
    if (!wasWorkingRef.current || hvscPreparationState !== "READY") return;
    wasWorkingRef.current = false;
    setJustCompleted(true);
    const timer = window.setTimeout(() => setJustCompleted(false), COMPLETION_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [working, hvscPreparationState]);

  // Two different questions, which used to share one answer. The steps are shown whenever there is
  // something to show, including the moment everything finishes and after a failure; Stop belongs
  // only to work that is actually running. Conflating them left Stop on screen after a cancel.
  const isPreparing = working || justCompleted || analyzing;
  const isRunning = hvscInProgress || hvscPreparationState === "DOWNLOADING" || hvscPreparationState === "INGESTING";
  const isDownloaded = hvscPreparationState === "DOWNLOADED";
  const canDownload = hvscAvailable && !hvscUpdating;
  const canIngest = hvscAvailable && hvscCanIngest && !hvscUpdating;

  return (
    <CollapsibleSection
      scope="play"
      id="hvsc"
      title="HVSC"
      // Short, and deliberately not the "prepared automatically the first time you choose Add
      // items -> HVSC" sentence: the summary is rendered inside the toggle, so it becomes part of
      // the card's accessible name, and that sentence made the header answer to "Add items".
      summary={
        isPreparing && hvscArchiveRelease
          ? formatHvscRelease(hvscArchiveRelease)
          : hvscInstalledVersion
            ? `Installed version ${hvscInstalledVersion}`
            : "Not installed yet"
      }
      icon={Library}
      testId="hvsc-controls"
      // Closed on a first visit. The archive is prepared automatically the first time a listener
      // picks HVSC, so this card is a maintenance panel — a download, an ingest and a reindex —
      // that most visits to the Play page have no reason to open.
      defaultOpen={false}
    >
      {/* Wraps, and the status column keeps a floor. The buttons beside it are `shrink-0`, so
          when the app's own Text size setting widens them the status column was the only thing
          left to give: at Large it was squeezed to 36px and `overflow-wrap: anywhere` split
          "Status:" after "Stat". With a floor the buttons drop to their own line instead. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* The installed version is the card's summary line, so it is not repeated here. */}
        <div className="min-w-[10rem] flex-1">
          {hvscInstalledVersion || isPreparing ? null : (
            <p className="text-xs text-muted-foreground">
              {sidPlayer
                ? "Choose Download to get the free C64 music collection."
                : "HVSC will be prepared automatically the first time you choose Add items -> HVSC."}
            </p>
          )}
          {!preparationSheetOpen && !isPreparing ? (
            <p className="text-xs text-muted-foreground">Status: {statusLabel}</p>
          ) : null}
        </div>

        {/* Not `shrink-0`: at the largest Text size the three labels grow with the root, and a
            group that cannot narrow ran past the right edge of the card. It may wrap internally
            and, with the row above wrapping too, take a line of its own. */}
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          {/* "Download" and "Ingest", not "Download HVSC" and "Ingest HVSC". The heading two
              lines above says HVSC and nothing else in this block does anything else, so the
              repeat bought nothing and cost the width: on a 320px screen "Download HVSC" ran
              past the edge of its button. The accessible names keep the noun, because a
              screen reader reaching the button by name has no heading for context. */}
          <Button
            id="hvsc-download"
            variant="default"
            size="sm"
            onClick={onInstall}
            disabled={!canDownload}
            aria-label="Download HVSC"
          >
            Download
          </Button>
          <Button
            id="hvsc-ingest"
            variant="outline"
            size="sm"
            onClick={onIngest}
            disabled={!canIngest}
            aria-label="Ingest HVSC"
          >
            Ingest
          </Button>
          {isRunning ? (
            <Button id="hvsc-stop" variant="outline" size="sm" onClick={onCancel} data-testid="hvsc-stop">
              Stop
            </Button>
          ) : null}
        </div>
      </div>

      <div
        className="rounded-lg border border-border bg-muted/30 px-3 py-3 text-xs space-y-2"
        data-testid="hvsc-summary"
      >
        {isReady ? <p className="text-sm font-medium">{HVSC_READY_HEADING}</p> : null}
        {isError ? <p className="text-sm font-medium">{HVSC_FAILED_HEADING}</p> : null}
        {!isReady && !isError ? <p className="text-sm font-medium">HVSC summary</p> : null}

        {isReady ? (
          <>
            <p className="text-sm font-medium text-foreground" data-testid="hvsc-ready-source-hint">
              {readyToUseLabel}
            </p>
            <p>{hvscReadySongCount.toLocaleString()} songs indexed.</p>
          </>
        ) : null}

        {isDownloaded ? <p>The archive download is complete. Advanced reindex uses the cached archive.</p> : null}

        {isPreparing && !preparationSheetOpen ? (
          <div className="space-y-2" data-testid="hvsc-progress">
            <div className="flex items-center justify-between gap-2">
              <span>{analyzing ? "Analyzing songs" : `Status: ${statusLabel}`}</span>
            </div>
            <HvscStageSteps
              state={analyzing ? "INGESTING" : hvscPreparationState}
              stage={hvscStage}
              step={analyzing ? "analyze" : hvscStageStep}
              failedPhase={hvscPreparationFailedPhase}
              stagePercent={hvscStagePercent}
              stageDone={hvscStageDone}
              stageTotal={hvscStageTotal}
              detailLabel={hvscPreparationThroughputLabel}
            />
          </div>
        ) : null}

        {hvscPreparationErrorReason && !canceled ? (
          <p className="text-destructive">{hvscPreparationErrorReason}</p>
        ) : null}
        {hvscSonglengthSyntaxErrors > 0 ? (
          <p className="text-warning">
            {hvscSonglengthSyntaxErrors} songlength entries had syntax errors and were ignored.
          </p>
        ) : null}
        <p>Files extracted: {hvscSummaryFilesExtracted ?? "—"}</p>
        {hvscMetadataProgressLabel && !preparationSheetOpen ? <p>{hvscMetadataProgressLabel}</p> : null}
        <p>Duration: {formatHvscDuration(hvscSummaryDurationMs)}</p>
        <p>Last updated: {formatHvscTimestamp(hvscSummaryUpdatedAt)}</p>
        {hvscMetadataUpdatedAt ? <p>Song details updated: {formatHvscTimestamp(hvscMetadataUpdatedAt)}</p> : null}
      </div>

      {!hvscAvailable && (
        <p className="text-xs text-muted-foreground">
          {Capacitor.getPlatform() === "web"
            ? "HVSC is not available in web browsers. Install the Android or iOS app to use HVSC."
            : "HVSC controls are available on native builds or when a mock bridge is enabled."}
        </p>
      )}

      {hvscAvailable && !hvscInstalledVersion && !hvscUpdating && !hvscCanIngest ? (
        <p className="text-xs text-muted-foreground">Download HVSC to cache the archive set before ingesting it.</p>
      ) : null}

      {hvscAvailable ? (
        <div className="rounded-lg border border-dashed border-border p-3 space-y-2">
          <p className="text-xs font-medium text-foreground">Advanced</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              id="hvsc-reindex"
              variant="outline"
              size="sm"
              onClick={onReindex}
              disabled={hvscUpdating || !hvscCanIngest}
            >
              Reindex HVSC
            </Button>
            <Button
              id="hvsc-reset"
              variant="ghost"
              size="sm"
              onClick={() => setResetConfirmOpen(true)}
              disabled={hvscUpdating}
            >
              Reset HVSC
            </Button>
          </div>
          <ConfirmDestructiveDialog
            open={resetConfirmOpen}
            onOpenChange={setResetConfirmOpen}
            onConfirm={() => {
              if (!hvscUpdating) onReset();
            }}
            title="Reset HVSC?"
            description="This removes the HVSC library installed in the app. Downloading and preparing it again takes a while."
            confirmLabel="Reset"
            idPrefix="hvsc-reset"
          />
        </div>
      ) : null}
    </CollapsibleSection>
  );
};
