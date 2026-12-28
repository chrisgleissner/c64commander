/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { ReactNode } from "react";
import { Capacitor } from "@capacitor/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HvscControls, type HvscControlsProps } from "@/pages/playFiles/components/HvscControls";

const buildProps = (overrides: Partial<HvscControlsProps> = {}): HvscControlsProps => ({
  hvscInstalledVersion: null,
  hvscAvailable: true,
  hvscUpdating: false,
  hvscInProgress: false,
  hvscCanIngest: false,
  hvscPreparationState: "NOT_PRESENT",
  hvscPreparationStatusLabel: "Not installed",
  hvscStage: null,
  hvscStagePercent: null,
  hvscPreparationFailedPhase: null,
  hvscPreparationThroughputLabel: null,
  hvscPreparationErrorReason: null,
  hvscReadySongCount: 0,
  hvscSummaryUpdatedAt: null,
  hvscSonglengthSyntaxErrors: 0,
  onInstall: vi.fn(),
  onIngest: vi.fn(),
  onCancel: vi.fn(),
  onReindex: vi.fn(),
  onReset: vi.fn(),
  ...overrides,
});

/**
 * Renders the card and opens it. The card is closed on a first visit — it is a maintenance panel
 * (download / ingest / reindex) and the archive is prepared automatically the first time a
 * listener picks HVSC — so every assertion about its contents has to open it first.
 */
const renderOpen = (props: HvscControlsProps) => {
  const view = render(<HvscControls {...props} />);
  fireEvent.click(screen.getByTestId("play-section-toggle-hvsc"));
  return view;
};

// Framer's enter animation starts the card body at `opacity: 0`, which jest-dom reports as not
// visible, so the real library makes every assertion about the opened body fail in jsdom.
vi.mock("framer-motion", () => {
  const Motion = ({
    children,
    animate: _animate,
    initial: _initial,
    exit: _exit,
    transition: _transition,
    onAnimationComplete: _onAnimationComplete,
    ...rest
  }: Record<string, unknown> & { children?: ReactNode }) => <div {...rest}>{children}</div>;
  return {
    AnimatePresence: ({ children }: { children: ReactNode }) => <>{children}</>,
    motion: new Proxy({} as Record<string, unknown>, {
      get: (target, tag: string) => {
        target[tag] ??= (props: Record<string, unknown> & { children?: ReactNode }) => <Motion {...props} />;
        return target[tag];
      },
    }),
  };
});

describe("HvscControls", () => {
  afterEach(() => {
    // The card remembers whether it was opened, so one test's open card would be restored in the
    // next one and `renderOpen`'s click would close it.
    localStorage.clear();
  });

  it("hides Stop once work has stopped, while still showing where it got to", () => {
    // Showing the steps for more states than the old bar also kept Stop on screen after a cancel:
    // "is there something to show" and "is work running" are different questions.
    renderOpen(buildProps({ hvscPreparationState: "ERROR", hvscStage: "archive_extraction" }));

    expect(screen.queryByTestId("hvsc-stop")).toBeNull();
    expect(screen.getByTestId("hvsc-stage-steps-unpack")).toHaveAttribute("data-status", "failed");
  });

  it("shows the current update and omits a missing release date", () => {
    const props = buildProps({
      hvscInstalledVersion: 84,
      hvscPreparationState: "INGESTING",
      hvscArchiveRelease: { type: "update", version: 85, date: "2025-12-24" },
    });
    const { rerender } = renderOpen(props);
    expect(screen.getByText("Update to HVSC #85, released December 24, 2025")).toBeVisible();
    rerender(<HvscControls {...props} hvscArchiveRelease={{ type: "update", version: 86 }} />);
    expect(screen.getByText("Update to HVSC #86")).toBeVisible();
    expect(screen.queryByText(/HVSC #85/)).toBeNull();
  });

  it("shows Stop while work is actually running", () => {
    renderOpen(buildProps({ hvscPreparationState: "INGESTING", hvscStage: "archive_extraction" }));

    expect(screen.getByTestId("hvsc-stop")).toBeVisible();
  });

  it("leaves progress details to the preparation sheet while it is open", () => {
    renderOpen(
      buildProps({
        hvscPreparationState: "INGESTING",
        hvscPreparationStatusLabel: "Indexing",
        hvscStage: "sid_metadata_hydration",
        hvscStageDone: 6_000,
        hvscStageTotal: 60_000,
        preparationSheetOpen: true,
      }),
    );

    expect(screen.queryByText("Status: Indexing")).toBeNull();
    expect(screen.queryByTestId("hvsc-progress")).toBeNull();
  });

  it("holds the finished steps on screen once the library is reachable", async () => {
    // Measured on the device: the display vanished the instant preparation finished, so the
    // completion the user had been waiting for was never shown. It went 73%, then gone.
    const { rerender } = renderOpen(
      buildProps({ hvscPreparationState: "INGESTING", hvscStage: "sid_metadata_hydration" }),
    );

    rerender(<HvscControls {...buildProps({ hvscPreparationState: "READY", hvscStage: null })} />);

    for (const step of ["download", "unpack", "scan", "details", "analyze"]) {
      expect(screen.getByTestId(`hvsc-stage-steps-${step}`)).toHaveAttribute("data-status", "done");
    }
  });

  it("keeps the analysis step on screen while a ready library is still being analyzed", () => {
    // The library is browsable once it is ready, but reading every tune again starts then and runs
    // for minutes. With the state at READY the panel used to show nothing about it.
    renderOpen(
      buildProps({
        hvscPreparationState: "READY",
        hvscAnalyzing: true,
        hvscStage: "sid_metadata_hydration",
        hvscStageStep: "analyze",
        hvscStageDone: 6_000,
        hvscStageTotal: 60_000,
        hvscPreparationThroughputLabel: "600 songs/s · about 2 min left",
      }),
    );

    expect(screen.getByTestId("hvsc-stage-steps-analyze")).toHaveAttribute("data-status", "active");
    expect(screen.getByTestId("hvsc-stage-steps-details")).toHaveAttribute("data-status", "done");
    expect(screen.getByText("Analyzing songs")).toBeInTheDocument();
    expect(screen.getByTestId("hvsc-stage-steps-detail")).toHaveTextContent("6,000 / 60,000");
    expect(screen.getByTestId("hvsc-stage-steps-detail")).toHaveTextContent("600 songs/s · about 2 min left");
  });

  it("shows no analysis step for a ready library that is not being analyzed", () => {
    renderOpen(buildProps({ hvscPreparationState: "READY", hvscAnalyzing: false }));

    expect(screen.queryByTestId("hvsc-stage-steps-analyze")).toBeNull();
  });

  it("exposes stable ids for the primary and advanced actions", () => {
    renderOpen(buildProps({ hvscCanIngest: true }));

    // The card container itself no longer carries an HTML id: it renders through
    // `CollapsibleSection` now, and nothing in the app or the docs addressed `#hvsc-controls`.
    // The action ids below are the part of this contract anything external actually uses.
    expect(screen.getByTestId("hvsc-controls")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download HVSC" }).getAttribute("id")).toBe("hvsc-download");
    expect(screen.getByRole("button", { name: "Install HVSC" }).getAttribute("id")).toBe("hvsc-ingest");
    expect(screen.getByRole("button", { name: "Reindex HVSC" }).getAttribute("id")).toBe("hvsc-reindex");
    expect(screen.getByRole("button", { name: "Reset HVSC" }).getAttribute("id")).toBe("hvsc-reset");
  });

  it("restores the explicit download and ingest controls", () => {
    const onInstall = vi.fn();
    const onIngest = vi.fn();

    renderOpen(
      buildProps({
        hvscCanIngest: true,
        onInstall,
        onIngest,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Download HVSC" }));
    fireEvent.click(screen.getByRole("button", { name: "Install HVSC" }));

    expect(onInstall).toHaveBeenCalledTimes(1);
    expect(onIngest).toHaveBeenCalledTimes(1);
  });

  it("renders the ready summary and Add items browse guidance", () => {
    renderOpen(
      buildProps({
        hvscInstalledVersion: 84,
        hvscCanIngest: true,
        hvscPreparationState: "READY",
        hvscPreparationStatusLabel: "Ready",
        hvscReadySongCount: 118,
        hvscSummaryUpdatedAt: "2026-03-29T18:00:00Z",
        hvscSonglengthSyntaxErrors: 2,
      }),
    );

    expect(screen.getAllByText("Installed version 84")).not.toHaveLength(0);
    expect(screen.getByText("HVSC ready")).toBeTruthy();
    expect(screen.getByTestId("hvsc-ready-source-hint")).toHaveTextContent(
      "118 songs. Find them under Add items -> HVSC.",
    );
    expect(screen.getByText("2 songlength entries had syntax errors and were ignored.")).toBeTruthy();
    expect(screen.getByText(`Updated ${new Date("2026-03-29T18:00:00Z").toLocaleDateString()}`)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check for HVSC updates" })).toBeEnabled();
    expect(screen.getByTestId("hvsc-summary")).not.toHaveTextContent(/Status|Files extracted|Duration|indexed/);
  });

  it("shows the installed release and its date on the ready card", () => {
    renderOpen(
      buildProps({
        hvscInstalledVersion: 86,
        hvscPreparationState: "READY",
        hvscArchiveRelease: { type: "update", version: 86, date: "2025-12-24" },
      }),
    );

    expect(screen.getByTestId("hvsc-summary")).toHaveTextContent("HVSC #86, released December 24, 2025");
  });

  it("shows only the download action before anything is downloaded", () => {
    renderOpen(buildProps());

    expect(screen.getByRole("button", { name: "Download HVSC" })).toBeEnabled();
    expect(screen.queryByTestId("hvsc-summary")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset HVSC" })).toBeNull();
    expect(screen.queryByText(/^Status:/)).toBeNull();
  });

  it("renders preparation progress with throughput while indexing is active", () => {
    renderOpen(
      buildProps({
        hvscUpdating: true,
        hvscCanIngest: true,
        hvscPreparationState: "INGESTING",
        hvscPreparationStatusLabel: "Indexing",
        hvscStage: "sid_metadata_parsing",
        hvscStagePercent: 67,
        hvscPreparationThroughputLabel: "42 items/s",
      }),
    );

    expect(screen.getByTestId("hvsc-progress")).toBeTruthy();
    expect(screen.getByText("Status: Indexing")).toBeTruthy();
    // The named stage, and that stage's own figure. There is no install-wide percentage to assert:
    // two attempts at one both failed on hardware, so what is shown is which step is running.
    expect(screen.getByTestId("hvsc-stage-steps-details")).toHaveAttribute("data-status", "active");
    expect(screen.getByTestId("hvsc-stage-steps-download")).toHaveAttribute("data-status", "done");
    expect(screen.getByTestId("hvsc-stage-steps-detail")).toHaveTextContent("67% · 42 items/s");
    expect(screen.getByRole("button", { name: "Download HVSC" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Install HVSC" })).toBeDisabled();
    expect(screen.getByTestId("hvsc-stop")).toBeVisible();
    expect(screen.getByRole("button", { name: "Reindex HVSC" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reset HVSC" })).toBeDisabled();
  });

  it("renders cached-download guidance before reindexing", () => {
    renderOpen(
      buildProps({
        hvscCanIngest: true,
        hvscPreparationState: "DOWNLOADED",
        hvscPreparationStatusLabel: "Downloaded",
      }),
    );

    expect(screen.getByText("Status: Downloaded")).toBeTruthy();
    expect(screen.getByText("The download is complete. Choose Install to add the songs.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reindex HVSC" })).toBeEnabled();
  });

  it("renders error details and dispatches advanced actions", () => {
    const onInstall = vi.fn();
    const onIngest = vi.fn();
    const onCancel = vi.fn();
    const onReindex = vi.fn();
    const onReset = vi.fn();

    renderOpen(
      buildProps({
        hvscCanIngest: true,
        hvscPreparationState: "ERROR",
        hvscPreparationStatusLabel: "Indexing failed",
        hvscPreparationErrorReason: "metadata parse failed",
        onInstall,
        onIngest,
        onCancel,
        onReindex,
        onReset,
      }),
    );

    expect(screen.getByText("HVSC preparation failed")).toBeTruthy();
    expect(screen.getByText("metadata parse failed")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Download HVSC" }));
    fireEvent.click(screen.getByRole("button", { name: "Install HVSC" }));
    fireEvent.click(screen.getByRole("button", { name: "Reindex HVSC" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset HVSC" }));
    expect(onReset).not.toHaveBeenCalled();
    expect(screen.getByTestId("hvsc-reset-cancel")).toHaveFocus();
    fireEvent.click(screen.getByTestId("hvsc-reset-confirm"));

    expect(onInstall).toHaveBeenCalledTimes(1);
    expect(onIngest).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(0);
    expect(onReindex).toHaveBeenCalledTimes(1);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("closes the Reset confirmation, and cannot reset, once an HVSC operation starts", () => {
    const onReset = vi.fn();
    const props = buildProps({ onReset, hvscInstalledVersion: 86 });
    const view = renderOpen(props);
    fireEvent.click(screen.getByRole("button", { name: "Reset HVSC" }));
    expect(screen.getByTestId("hvsc-reset-dialog")).toBeInTheDocument();

    view.rerender(<HvscControls {...props} hvscUpdating />);

    expect(screen.queryByTestId("hvsc-reset-dialog")).toBeNull();
    expect(onReset).not.toHaveBeenCalled();
  });

  it("renders the web-specific unavailable guidance", () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("web");

    renderOpen(buildProps({ hvscAvailable: false }));

    expect(screen.getByText("Not installed yet")).toBeTruthy();
    expect(
      screen.getByText("HVSC is not available in web browsers. Install the Android or iOS app to use HVSC."),
    ).toBeTruthy();
  });

  it("renders the native unavailable guidance", () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");

    renderOpen(buildProps({ hvscAvailable: false }));

    expect(screen.getByText("Not installed yet")).toBeTruthy();
    expect(
      screen.getByText("HVSC controls are available on native builds or when a mock bridge is enabled."),
    ).toBeTruthy();
  });
});
