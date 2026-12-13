/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HealthCheckDetailView } from "@/components/diagnostics/HealthCheckDetailView";
import { getConnectionHelpSheet, resetConnectionHelpSheetForTests } from "@/lib/connection/connectionHelpSheet";
import {
  resetHealthCheckProbeStates,
  resetHealthCheckStateSnapshot,
  setHealthCheckStateSnapshot,
} from "@/lib/diagnostics/healthCheckState";
import type {
  HealthCheckProbeRecord,
  HealthCheckProbeType,
  HealthCheckRunResult,
} from "@/lib/diagnostics/healthCheckEngine";

const makeProbe = (
  probe: HealthCheckProbeType,
  outcome: "Success" | "Fail" | "Skipped" | "Partial",
  durationMs: number | null = 42,
  reason: string | null = null,
): HealthCheckProbeRecord => ({
  probe,
  outcome,
  durationMs,
  reason,
  startMs: Date.now(),
});

const makeResult = (overrides?: Partial<HealthCheckRunResult>): HealthCheckRunResult => ({
  runId: "test-run",
  startTimestamp: "2025-01-01T00:00:00.000Z",
  endTimestamp: "2025-01-01T00:00:01.000Z",
  totalDurationMs: 1000,
  overallHealth: "Healthy",
  probes: {
    REST: makeProbe("REST", "Success"),
    FTP: makeProbe("FTP", "Success"),
    TELNET: makeProbe("TELNET", "Success"),
    CONFIG: makeProbe("CONFIG", "Success"),
    RASTER: makeProbe("RASTER", "Success"),
    JIFFY: makeProbe("JIFFY", "Success"),
  },
  latency: { p50: 10, p90: 20, p99: 30 },
  ...overrides,
});

describe("HealthCheckDetailView", () => {
  beforeEach(() => {
    resetHealthCheckStateSnapshot();
  });

  afterEach(() => {
    resetHealthCheckStateSnapshot();
  });

  describe("empty state", () => {
    it("shows placeholder when result is null and not running", () => {
      render(<HealthCheckDetailView result={null} onBack={vi.fn()} />);
      expect(screen.getByText("Run a health check to load probe detail.")).toBeInTheDocument();
    });

    it("shows dashboard when isRunning=true and liveProbes is an empty object", () => {
      render(<HealthCheckDetailView result={null} liveProbes={{}} isRunning={true} onBack={vi.fn()} />);
      // Not placeholder — probe rows are rendered
      expect(screen.queryByText("Run a health check to load probe detail.")).not.toBeInTheDocument();
      expect(screen.getByTestId("health-check-probe-rest")).toBeInTheDocument();
    });

    it("shows placeholder when isRunning=true but liveProbes is null", () => {
      render(<HealthCheckDetailView result={null} liveProbes={null} isRunning={true} onBack={vi.fn()} />);
      expect(screen.getByText("Run a health check to load probe detail.")).toBeInTheDocument();
    });
  });

  describe("static result (not live)", () => {
    it("renders probe names and outcomes from result", () => {
      render(<HealthCheckDetailView result={makeResult()} onBack={vi.fn()} />);
      expect(screen.getByTestId("health-check-probe-rest")).toHaveTextContent("Success");
      expect(screen.getByTestId("health-check-probe-ftp")).toHaveTextContent("Success");
      expect(screen.getByTestId("health-check-probe-telnet")).toHaveTextContent("Success");
    });

    it("words a failed probe's device failure for the user", () => {
      const result = makeResult({
        probes: {
          ...makeResult().probes,
          REST: makeProbe("REST", "Fail", 42, "HTTP 503"),
          FTP: makeProbe("FTP", "Fail", 42, "Host unreachable"),
        },
      });
      render(<HealthCheckDetailView result={result} onBack={vi.fn()} />);

      expect(screen.getByTestId("health-check-probe-rest")).not.toHaveTextContent(/HTTP|503/);
      expect(screen.getByTestId("health-check-probe-ftp")).not.toHaveTextContent("Host unreachable");
      expect(screen.getByTestId("health-check-probe-ftp")).toHaveTextContent("Couldn't reach your C64");
    });

    it("does not show a fallback OK reason for successful probes", () => {
      render(<HealthCheckDetailView result={makeResult()} onBack={vi.fn()} />);

      const row = screen.getByTestId("health-check-probe-rest");
      expect(row).toHaveTextContent("Success");
      expect(row).not.toHaveTextContent("OK");
    });

    it("shows duration in ms when durationMs is non-null", () => {
      const result = makeResult();
      result.probes.REST = makeProbe("REST", "Success", 123);
      render(<HealthCheckDetailView result={result} onBack={vi.fn()} />);
      expect(screen.getByTestId("health-check-probe-rest")).toHaveTextContent("123ms");
    });

    it("shows — when durationMs is null", () => {
      const result = makeResult();
      result.probes.REST = makeProbe("REST", "Fail", null);
      render(<HealthCheckDetailView result={result} onBack={vi.fn()} />);
      const row = screen.getByTestId("health-check-probe-rest");
      // Duration column shows — (not a numeric value)
      expect(row.textContent).toContain("—");
    });

    it("shows Fail outcome in destructive colour class", () => {
      const result = makeResult();
      result.probes.JIFFY = makeProbe("JIFFY", "Fail", 5);
      render(<HealthCheckDetailView result={result} onBack={vi.fn()} />);
      expect(screen.getByTestId("health-check-probe-jiffy")).toHaveTextContent("Fail");
    });

    it("shows Skipped outcome", () => {
      const result = makeResult();
      result.probes.CONFIG = makeProbe("CONFIG", "Skipped", null);
      render(<HealthCheckDetailView result={result} onBack={vi.fn()} />);
      expect(screen.getByTestId("health-check-probe-config")).toHaveTextContent("Skipped");
    });

    it("keeps short failure reasons readable inline without the detail-row fallback", () => {
      const result = makeResult();
      result.probes.REST = makeProbe("REST", "Fail", 42, "Short mobile-safe reason");

      render(<HealthCheckDetailView result={result} onBack={vi.fn()} />);

      const row = screen.getByTestId("health-check-probe-rest");
      expect(row).toHaveTextContent("Short mobile-safe reason");
      expect(screen.queryByText("Short mobile-safe reason", { selector: "p" })).not.toBeInTheDocument();
    });

    it("moves long failure reasons into the dedicated detail row", () => {
      const result = makeResult();
      const longReason = "REST probe exceeded the compact inline reason limit during diagnostics capture";
      result.probes.REST = makeProbe("REST", "Fail", 42, longReason);

      render(<HealthCheckDetailView result={result} onBack={vi.fn()} />);

      expect(screen.getByText(longReason, { selector: "p" })).toBeInTheDocument();
    });

    it("renders latency summary when result present and not running", () => {
      render(<HealthCheckDetailView result={makeResult()} onBack={vi.fn()} />);
      expect(screen.getByText(/p50/)).toBeInTheDocument();
      expect(screen.getByText(/p90/)).toBeInTheDocument();
    });

    it("shows — for a probe with no data (probe entry missing from probes map)", () => {
      const result = makeResult();
      // Delete RASTER key to exercise the "no probe" code path
      delete (result.probes as Partial<typeof result.probes>)["RASTER"];
      render(<HealthCheckDetailView result={result} onBack={vi.fn()} />);
      const row = screen.getByTestId("health-check-probe-raster");
      expect(row.textContent).toContain("—");
    });
  });

  describe("live run (isRunning=true, liveProbes provided)", () => {
    it("shows Running for the first probe when liveProbes is empty", () => {
      render(<HealthCheckDetailView result={null} liveProbes={{}} isRunning={true} onBack={vi.fn()} />);
      const restRow = screen.getByTestId("health-check-probe-rest");
      expect(restRow).toHaveTextContent("Running");
      expect(restRow.getAttribute("data-live-status")).toBe("running");
    });

    it("shows Pending for probes after the running probe", () => {
      render(<HealthCheckDetailView result={null} liveProbes={{}} isRunning={true} onBack={vi.fn()} />);
      const ftpRow = screen.getByTestId("health-check-probe-ftp");
      expect(ftpRow).toHaveTextContent("Pending");
      expect(ftpRow.getAttribute("data-live-status")).toBe("pending");
    });

    it("shows done outcome when probe has completed in liveProbes", () => {
      render(
        <HealthCheckDetailView
          result={null}
          liveProbes={{ REST: makeProbe("REST", "Success") }}
          isRunning={true}
          onBack={vi.fn()}
        />,
      );
      const restRow = screen.getByTestId("health-check-probe-rest");
      expect(restRow.getAttribute("data-live-status")).toBe("done");
      expect(restRow).toHaveTextContent("Success");
      // FTP is now running
      const ftpRow = screen.getByTestId("health-check-probe-ftp");
      expect(ftpRow.getAttribute("data-live-status")).toBe("running");
    });

    it("hides latency summary while running", () => {
      render(<HealthCheckDetailView result={makeResult()} liveProbes={{}} isRunning={true} onBack={vi.fn()} />);
      expect(screen.queryByText(/p50/)).not.toBeInTheDocument();
    });

    it("all 6 probes show done when liveProbes has all entries", () => {
      const allProbes: Partial<Record<HealthCheckProbeType, HealthCheckProbeRecord>> = {
        REST: makeProbe("REST", "Success"),
        FTP: makeProbe("FTP", "Success"),
        TELNET: makeProbe("TELNET", "Success"),
        CONFIG: makeProbe("CONFIG", "Success"),
        RASTER: makeProbe("RASTER", "Success"),
        JIFFY: makeProbe("JIFFY", "Success"),
      };
      render(<HealthCheckDetailView result={null} liveProbes={allProbes} isRunning={true} onBack={vi.fn()} />);
      for (const name of ["rest", "ftp", "telnet", "config", "raster", "jiffy"]) {
        expect(screen.getByTestId(`health-check-probe-${name}`).getAttribute("data-live-status")).toBe("done");
      }
    });

    it("marks the first missing probe as running even when later probes finish out of order", () => {
      render(
        <HealthCheckDetailView
          result={null}
          liveProbes={{
            REST: makeProbe("REST", "Success"),
            CONFIG: makeProbe("CONFIG", "Success"),
          }}
          isRunning={true}
          onBack={vi.fn()}
        />,
      );

      expect(screen.getByTestId("health-check-probe-rest").getAttribute("data-live-status")).toBe("done");
      expect(screen.getByTestId("health-check-probe-ftp").getAttribute("data-live-status")).toBe("running");
      expect(screen.getByTestId("health-check-probe-config").getAttribute("data-live-status")).toBe("done");
      expect(screen.getByTestId("health-check-probe-telnet").getAttribute("data-live-status")).toBe("pending");
    });

    it("surfaces timeout execution state details even without a completed probe payload", () => {
      const timeoutReason = "REST probe timed out while waiting for the diagnostics endpoint";
      setHealthCheckStateSnapshot({
        probeStates: {
          REST: {
            state: "TIMEOUT",
            outcome: null,
            startedAt: "2025-01-01T00:00:00.000Z",
            endedAt: "2025-01-01T00:00:01.000Z",
            durationMs: 987,
            reason: timeoutReason,
          },
          FTP: {
            state: "PENDING",
            outcome: null,
            startedAt: null,
            endedAt: null,
            durationMs: null,
            reason: null,
          },
          TELNET: {
            state: "PENDING",
            outcome: null,
            startedAt: null,
            endedAt: null,
            durationMs: null,
            reason: null,
          },
          CONFIG: {
            state: "PENDING",
            outcome: null,
            startedAt: null,
            endedAt: null,
            durationMs: null,
            reason: null,
          },
          RASTER: {
            state: "PENDING",
            outcome: null,
            startedAt: null,
            endedAt: null,
            durationMs: null,
            reason: null,
          },
          JIFFY: {
            state: "PENDING",
            outcome: null,
            startedAt: null,
            endedAt: null,
            durationMs: null,
            reason: null,
          },
        },
      });

      render(<HealthCheckDetailView result={null} liveProbes={{}} isRunning={true} onBack={vi.fn()} />);

      const row = screen.getByTestId("health-check-probe-rest");
      expect(row.getAttribute("data-live-status")).toBe("done");
      expect(row).toHaveTextContent("Timeout");
      expect(row).toHaveTextContent("987ms");
      expect(screen.getByText(timeoutReason, { selector: "p" })).toBeInTheDocument();
    });

    it("shows a probe that had nothing to check on this device as skipped, not canceled", () => {
      const idle = { state: "PENDING", outcome: null, startedAt: null, endedAt: null, durationMs: null, reason: null };
      setHealthCheckStateSnapshot({
        probeStates: {
          REST: idle,
          FTP: idle,
          TELNET: idle,
          CONFIG: {
            state: "CANCELLED",
            outcome: "Skipped",
            startedAt: "2025-01-01T00:00:00.000Z",
            endedAt: "2025-01-01T00:00:00.100Z",
            durationMs: null,
            reason: "No suitable config roundtrip target available",
          },
          RASTER: idle,
          JIFFY: idle,
        },
      } as never);

      render(<HealthCheckDetailView result={null} liveProbes={{}} isRunning={true} onBack={vi.fn()} />);

      const row = screen.getByTestId("health-check-probe-config");
      expect(row).toHaveTextContent("Skipped");
      expect(row).not.toHaveTextContent("Canceled");
    });

    it("shows cancelled execution state with the inline reason when a live probe is aborted", () => {
      setHealthCheckStateSnapshot({
        probeStates: {
          REST: {
            state: "CANCELLED",
            outcome: null,
            startedAt: "2025-01-01T00:00:00.000Z",
            endedAt: "2025-01-01T00:00:00.500Z",
            durationMs: null,
            reason: "User aborted the probe",
          },
          FTP: {
            state: "PENDING",
            outcome: null,
            startedAt: null,
            endedAt: null,
            durationMs: null,
            reason: null,
          },
          TELNET: {
            state: "PENDING",
            outcome: null,
            startedAt: null,
            endedAt: null,
            durationMs: null,
            reason: null,
          },
          CONFIG: {
            state: "PENDING",
            outcome: null,
            startedAt: null,
            endedAt: null,
            durationMs: null,
            reason: null,
          },
          RASTER: {
            state: "PENDING",
            outcome: null,
            startedAt: null,
            endedAt: null,
            durationMs: null,
            reason: null,
          },
          JIFFY: {
            state: "PENDING",
            outcome: null,
            startedAt: null,
            endedAt: null,
            durationMs: null,
            reason: null,
          },
        },
      });

      render(<HealthCheckDetailView result={null} liveProbes={{}} isRunning={true} onBack={vi.fn()} />);

      const row = screen.getByTestId("health-check-probe-rest");
      expect(row.getAttribute("data-live-status")).toBe("done");
      expect(row).toHaveTextContent("Canceled");
      expect(row).toHaveTextContent("User aborted the probe");
      expect(row).toHaveTextContent("—");
      expect(screen.queryByText("User aborted the probe", { selector: "p" })).not.toBeInTheDocument();
    });
  });

  describe("skipped probes", () => {
    const telnetReason = "Skipped: switch-device-dialog does not probe Telnet (reduces device session churn)";
    const configReason = "Skipped: switch-device-dialog health check is read-only";

    const skippedResult = () => {
      const result = makeResult();
      result.probes.TELNET = makeProbe("TELNET", "Skipped", null, telnetReason);
      result.probes.CONFIG = makeProbe("CONFIG", "Skipped", null, configReason);
      return result;
    };

    it("shows Skipped with an info button instead of the technical reason", () => {
      render(<HealthCheckDetailView result={skippedResult()} />);

      const telnetRow = screen.getByTestId("health-check-probe-telnet");
      expect(telnetRow).toHaveTextContent("Skipped");
      expect(screen.queryByText(telnetReason)).not.toBeInTheDocument();
      expect(screen.queryByText(configReason)).not.toBeInTheDocument();
      expect(within(telnetRow).getAllByRole("button")).toHaveLength(1);
      expect(within(telnetRow).getByRole("button", { name: "Why was Telnet skipped?" })).toBeVisible();
      expect(
        within(screen.getByTestId("health-check-probe-config")).getByRole("button", {
          name: "Why was Config skipped?",
        }),
      ).toBeVisible();
    });

    it("explains a skipped probe in plain language, once, when its info button is pressed", () => {
      render(<HealthCheckDetailView result={skippedResult()} />);

      fireEvent.click(screen.getByRole("button", { name: "Why was Config skipped?" }));

      const explanation = screen.getByTestId("health-check-probe-info-config-explanation");
      expect(explanation).toHaveTextContent(
        "Not checked here, because this check changes a setting briefly and puts it back. To include it, open the status badge and choose Run health check.",
      );
      expect(screen.getAllByText(/changes a setting briefly/)).toHaveLength(1);
    });

    it("keeps an open explanation, and its info button, through the next run of the list", () => {
      const view = render(<HealthCheckDetailView result={skippedResult()} />);
      fireEvent.click(screen.getByRole("button", { name: "Why was Telnet skipped?" }));
      expect(screen.getByTestId("health-check-probe-info-telnet-explanation")).toBeVisible();

      view.rerender(
        <HealthCheckDetailView
          result={skippedResult()}
          liveProbes={{}}
          isRunning
          probeStates={resetHealthCheckProbeStates()}
        />,
      );

      expect(screen.getByTestId("health-check-probe-info-telnet-explanation")).toHaveTextContent(
        "doesn't open extra connections",
      );
      expect(screen.getByRole("button", { name: "Why was Telnet skipped?" })).toBeVisible();
      expect(screen.getByTestId("health-check-probe-config")).toHaveTextContent("Pending");

      fireEvent.keyDown(screen.getByTestId("health-check-probe-info-telnet-explanation"), { key: "Escape" });

      expect(screen.queryByTestId("health-check-probe-info-telnet-explanation")).toBeNull();
      expect(screen.getByTestId("health-check-probe-telnet")).toHaveTextContent("Pending");
    });

    it("shows a skipped probe without a reason as plain Skipped", () => {
      const result = makeResult();
      result.probes.RASTER = makeProbe("RASTER", "Skipped", null, null);
      render(<HealthCheckDetailView result={result} />);

      const row = screen.getByTestId("health-check-probe-raster");
      expect(row).toHaveTextContent("Skipped");
      expect(within(row).queryByRole("button")).toBeNull();
    });

    it("renders a long failure reason once rather than once per layout", () => {
      const result = makeResult();
      const longReason = "REST probe exceeded the compact inline reason limit during diagnostics capture";
      result.probes.REST = makeProbe("REST", "Fail", 42, longReason);
      render(<HealthCheckDetailView result={result} />);

      expect(screen.getAllByText(longReason)).toHaveLength(1);
      expect(screen.getAllByText("Fail")).toHaveLength(1);
    });
  });

  describe("header", () => {
    it("renders the title without a redundant back control", () => {
      render(<HealthCheckDetailView result={makeResult()} />);
      expect(screen.getByText("Health check detail")).toBeVisible();
      expect(screen.queryByTestId("health-check-detail-back")).toBeNull();
    });
  });
  describe("how to fix", () => {
    beforeEach(() => resetConnectionHelpSheetForTests());

    it("offers it on a failed probe and opens the connection help sheet", () => {
      const result = makeResult();
      result.probes.FTP = makeProbe("FTP", "Fail", 42, "Connection refused");
      render(<HealthCheckDetailView result={result} />);

      fireEvent.click(screen.getByTestId("health-check-how-to-fix-ftp"));

      expect(screen.getByTestId("health-check-how-to-fix-ftp")).toHaveTextContent("Show how to fix");
      expect(getConnectionHelpSheet().open).toBe(true);
    });

    it("opens the file access card for a failed FTP check and the menu access card for a failed TELNET check", () => {
      const result = makeResult();
      result.probes.FTP = makeProbe("FTP", "Fail", 42);
      result.probes.TELNET = makeProbe("TELNET", "Fail", 42);
      render(<HealthCheckDetailView result={result} />);

      fireEvent.click(screen.getByTestId("health-check-how-to-fix-ftp"));
      expect(getConnectionHelpSheet().situation).toBe("file-access-off");
      fireEvent.click(screen.getByTestId("health-check-how-to-fix-telnet"));
      expect(getConnectionHelpSheet().situation).toBe("menu-access-off");
    });

    it("opens the diagnosed card for a failed REST check, falling back to the not-answering card", () => {
      const result = makeResult();
      result.probes.REST = makeProbe("REST", "Fail", 42);
      render(<HealthCheckDetailView result={result} />);

      fireEvent.click(screen.getByTestId("health-check-how-to-fix-rest"));
      expect(getConnectionHelpSheet()).toMatchObject({ situation: null, fallback: "c64-not-answering" });
    });

    it("offers nothing on failed checks the connection help cannot fix", () => {
      const result = makeResult();
      result.probes.JIFFY = makeProbe("JIFFY", "Fail", 42);
      result.probes.RASTER = makeProbe("RASTER", "Fail", 42);
      render(<HealthCheckDetailView result={result} />);

      expect(screen.queryByTestId("health-check-how-to-fix-jiffy")).toBeNull();
      expect(screen.queryByTestId("health-check-how-to-fix-raster")).toBeNull();
    });

    it("offers it only on the failed rows", () => {
      const result = makeResult();
      result.probes.FTP = makeProbe("FTP", "Fail", 42);
      render(<HealthCheckDetailView result={result} />);

      expect(screen.getByTestId("health-check-how-to-fix-ftp")).toBeInTheDocument();
      expect(screen.queryByTestId("health-check-how-to-fix-rest")).toBeNull();
      expect(screen.queryByTestId("health-check-how-to-fix-telnet")).toBeNull();
    });

    it("does not offer it on a skipped probe or while a run is still going", () => {
      const result = makeResult();
      result.probes.TELNET = makeProbe("TELNET", "Skipped", null, "Disabled");
      const { rerender } = render(<HealthCheckDetailView result={result} />);
      expect(screen.queryByTestId("health-check-how-to-fix-telnet")).toBeNull();

      rerender(<HealthCheckDetailView result={null} liveProbes={{}} isRunning />);
      expect(screen.queryByTestId("health-check-how-to-fix-rest")).toBeNull();
    });
  });
});
