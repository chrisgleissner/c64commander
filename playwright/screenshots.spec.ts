import { assertPlaybackModeLayout } from "./playbackModeLayout";
/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Runs on the default appearance style only; see appearanceGeometryInvariance.spec.ts, which proves
 * switching style changes zero geometry so this coverage holds for all twelve generated palettes.
 * The style gallery in appStylesGallery.spec.ts is the separate, fixed-size corpus that documents
 * a palette as a picture — this corpus is not multiplied per style.
 */

import { test, expect } from "@playwright/test";
import { openAllCards } from "./cards";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { saveCoverageFromPage } from "./withCoverage";
import { execFile as execFileCb } from "node:child_process";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { promisify } from "node:util";
import sharp from "sharp";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { variant } from "../src/generated/variant";
// Load full YAML config for tests
import "../tests/mocks/setupMockConfigForTests";
import { seedUiMocks } from "./uiMocks";
import { TOUR_STATE_KEY, WELCOME_STATE_KEY } from "./tourState";
import { installAudioFxMock, installLiveViewAudioStub, startPhoneSoundAndOpenPlay } from "./audioFxMock";
import { seedFtpConfig, startFtpTestServers } from "./ftpTestUtils";
import {
  allowVisualOverflow,
  allowWarnings,
  assertNoUiIssues,
  attachStepScreenshot,
  finalizeEvidence,
  startStrictUiMonitoring,
} from "./testArtifacts";
import { disableTraceAssertions } from "./traceUtils";
import {
  DISPLAY_PROFILE_VIEWPORT_SEQUENCE,
  MANUAL_PROFILE_SEQUENCE,
  DISPLAY_PROFILE_VIEWPORTS,
  type DisplayProfileViewportId,
} from "./displayProfileViewports";
import { getScreenshotFraming, type ScreenshotFramingSurface } from "./screenshotFraming";
import { describeCaptureBudgetViolation, findCaptureBudgetViolation, toCssPixels } from "./screenshotViewportBudget";
import { registerScreenshotSections, sanitizeSegment } from "./screenshotCatalog";
import { planHomeScreenshotSlices } from "./homeScreenshotLayout";
import { shouldSkipFuzzyScreenshotPrune } from "../scripts/screenshotPrunePolicy.js";
import { PLAYBACK_SESSION_KEY, SHARED_PLAYLIST_STORAGE_KEY } from "../src/pages/playFiles/playFilesUtils";
import {
  decideMetadataScreenshotAction,
  decideTrackedScreenshotAction,
  parseGitLsTreeBlobCatalog,
} from "../scripts/screenshotMetadataDedupe.js";
import {
  installFixedClock,
  installInstantLaunchSequence,
  installListPreviewLimit,
  seedBadgeHealthTraceState,
  installStableStorage,
  seedDiagnosticsAnalytics,
  seedDiagnosticsLogs,
  seedDiagnosticsTracesForAction,
  seedDiagnosticsTraces,
} from "./visualSeeds";

const SCREENSHOT_ROOT = path.resolve("docs/img/app");
const FORCE_REGENERATE_SCREENSHOTS = process.env.SCREENSHOT_FORCE_REGEN === "1";
const execFile = promisify(execFileCb);
const CURRENT_DEVICE_HOST_KEY = `${variant.id}:device_host`;

const screenshotPath = (relativePath: string) => path.resolve(SCREENSHOT_ROOT, relativePath);

const screenshotLabel = (relativePath: string) => relativePath.replace(/\.[^.]+$/, "").replace(/[\\/]/g, "-");
const screenshotRepoPath = (relativePath: string) => path.posix.join("docs/img/app", relativePath);
const profileScreenshotPath = (pageId: string, profileId: DisplayProfileViewportId, fileName: string) =>
  `${pageId}/profiles/${profileId}/${fileName}`;
const diagnosticsProfileScreenshotPath = (profileId: DisplayProfileViewportId, fileName: string) =>
  `profiles/${profileId}/${fileName}`;
const SCREENSHOT_ARCHIVE_HOST = "archive.test";
const SCREENSHOT_ARCHIVE_QUERY = '(name:"joyride") & (category:apps)';
const SCREENSHOT_ARCHIVE_PRESETS = [
  { type: "category", description: "Category", values: [{ aqlKey: "apps", name: "Apps" }] },
  { type: "type", description: "Type", values: [{ aqlKey: "prg", name: "PRG" }] },
  { type: "sort", description: "Sort", values: [{ aqlKey: "name", name: "Name" }] },
  { type: "order", description: "Order", values: [{ aqlKey: "asc", name: "Ascending" }] },
  { type: "date", description: "Date", values: [{ aqlKey: "2024", name: "2024" }] },
];
const SCREENSHOT_ARCHIVE_RESULTS = [
  { id: "100", category: 40, name: "Joyride", group: "Padua", year: 2024, updated: "2024-03-14" },
  { id: "101", category: 40, name: "Joyride Plus", group: "Onslaught", year: 2025, updated: "2025-01-11" },
];
const SCREENSHOT_HVSC_MODE_KEY = "c64u_hvsc_screenshot_mode";

const installHvscScreenshotMock = async (page: Page) => {
  await page.addInitScript((modeKey: string) => {
    type HvscScreenshotMode = "download-pending" | "ready";
    type HvscSongEntry = {
      id: number;
      virtualPath: string;
      fileName: string;
      durationSeconds: number;
    };

    const listeners: Array<(event: Record<string, unknown>) => void> = [];
    const cancelTokens = new Set<string>();
    const folders = ["/MUSICIANS", "/MUSICIANS/A"];
    const songs: HvscSongEntry[] = [
      {
        id: 1,
        virtualPath: "/MUSICIANS/A/Agemixer/First_Step.sid",
        fileName: "First_Step.sid",
        durationSeconds: 143,
      },
      {
        id: 2,
        virtualPath: "/MUSICIANS/A/Agemixer/Second_Wave.sid",
        fileName: "Second_Wave.sid",
        durationSeconds: 201,
      },
    ];

    const state = {
      installedBaselineVersion: null as number | null,
      installedVersion: 0,
      ingestionState: "idle" as "idle" | "installing" | "ready" | "error",
      ingestionError: null as string | null,
      lastUpdateCheckUtcMs: null as number | null,
      totalSongs: songs.length,
    };

    const readMode = (): HvscScreenshotMode => {
      try {
        return localStorage.getItem(modeKey) === "ready" ? "ready" : "download-pending";
      } catch {
        return "download-pending";
      }
    };

    const emit = (event: Record<string, unknown>) => {
      listeners.forEach((listener) => listener(event));
    };

    const buildStatus = () => ({
      installedBaselineVersion: state.installedBaselineVersion,
      installedVersion: state.installedVersion,
      ingestionState: state.ingestionState,
      lastUpdateCheckUtcMs: state.lastUpdateCheckUtcMs,
      ingestionError: state.ingestionError,
      ingestionSummary:
        state.installedVersion > 0
          ? {
              totalSongs: state.totalSongs,
              ingestedSongs: state.totalSongs,
              failedSongs: 0,
              songlengthSyntaxErrors: 0,
            }
          : null,
    });

    const emitDownloadStart = (ingestionId: string, startedAt: number) => {
      emit({
        ingestionId,
        stage: "download",
        message: "Downloading HVSC archive…",
        percent: 28,
        downloadedBytes: 7340032,
        totalBytes: 26214400,
        elapsedTimeMs: Date.now() - startedAt,
      });
    };

    const emitIngestSuccess = (ingestionId: string, startedAt: number) => {
      emit({
        ingestionId,
        stage: "archive_extraction",
        message: "Extracting SID metadata…",
        processedCount: 1,
        totalCount: songs.length,
        percent: 72,
        elapsedTimeMs: Date.now() - startedAt,
      });
      emit({
        ingestionId,
        stage: "sid_metadata_hydration",
        message: "Hydrating song metadata…",
        processedCount: songs.length,
        totalCount: songs.length,
        percent: 94,
        elapsedTimeMs: Date.now() - startedAt,
      });
      emit({
        ingestionId,
        stage: "complete",
        message: "HVSC ingestion complete",
        percent: 100,
        elapsedTimeMs: Date.now() - startedAt,
      });
    };

    const ensureNotCancelled = (cancelToken?: string) => {
      if (cancelToken && cancelTokens.has(cancelToken)) {
        state.ingestionState = "idle";
        state.ingestionError = "Canceled";
        throw new Error("HVSC update cancelled");
      }
    };

    window.__hvscMock__ = {
      addListener: (_event: string, listener: (event: Record<string, unknown>) => void) => {
        listeners.push(listener);
        return { remove: async () => {} };
      },
      getHvscStatus: async () => buildStatus(),
      getHvscCacheStatus: async () => ({
        baselineVersion: null,
        updateVersions: [],
      }),
      checkForHvscUpdates: async () => {
        state.lastUpdateCheckUtcMs = Date.now();
        return {
          latestVersion: 84,
          installedVersion: state.installedVersion,
          baselineVersion: null,
          requiredUpdates: state.installedVersion > 0 ? [] : [84],
        };
      },
      installOrUpdateHvsc: async ({ cancelToken }: { cancelToken?: string } = {}) => {
        const mode = readMode();
        const startedAt = Date.now();
        const ingestionId = `screenshot-${startedAt}`;
        state.ingestionState = "installing";
        state.ingestionError = null;
        emit({ ingestionId, stage: "start", message: "HVSC ingestion started", percent: 0, elapsedTimeMs: 0 });
        emitDownloadStart(ingestionId, startedAt);

        if (mode === "download-pending") {
          for (let index = 0; index < 60; index += 1) {
            ensureNotCancelled(cancelToken);
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        }

        ensureNotCancelled(cancelToken);
        await new Promise((resolve) => setTimeout(resolve, mode === "ready" ? 80 : 0));
        ensureNotCancelled(cancelToken);

        state.installedBaselineVersion = 84;
        state.installedVersion = 84;
        state.ingestionState = "ready";
        state.ingestionError = null;
        emitIngestSuccess(ingestionId, startedAt);
        return buildStatus();
      },
      cancelHvscInstall: async ({ cancelToken }: { cancelToken?: string } = {}) => {
        if (cancelToken) {
          cancelTokens.add(cancelToken);
        }
        state.ingestionState = "idle";
        state.ingestionError = "Canceled";
      },
      ingestCachedHvsc: async () => buildStatus(),
      getHvscFolderListing: async ({ path }: { path: string }) => {
        const normalized = path || "/";
        if (normalized === "/") {
          return {
            path: "/",
            folders: ["/MUSICIANS"],
            songs: [],
          };
        }
        if (normalized === "/MUSICIANS") {
          return {
            path: normalized,
            folders: ["/MUSICIANS/A"],
            songs: [],
          };
        }
        if (normalized === "/MUSICIANS/A") {
          return {
            path: normalized,
            folders,
            songs: songs.map((song) => ({
              id: song.id,
              virtualPath: song.virtualPath,
              fileName: song.fileName,
              durationSeconds: song.durationSeconds,
            })),
          };
        }
        return {
          path: normalized,
          folders: [],
          songs: [],
        };
      },
      getHvscSong: async ({ id, virtualPath }: { id?: number; virtualPath?: string } = {}) => {
        const match = songs.find((song) => song.id === id || song.virtualPath === virtualPath);
        if (!match) {
          throw new Error("Song not found");
        }
        return {
          ...match,
          dataBase64: "",
        };
      },
      getHvscDurationByMd5: async () => ({ durationSeconds: 143 }),
    };
  }, SCREENSHOT_HVSC_MODE_KEY);
};

const seedLiveDiagnosticsHealthProgress = async (page: Page) => {
  await page.waitForFunction(() => typeof window.__c64uDiagnosticsTestBridge?.seedOverlayState === "function");
  await page.evaluate(() => {
    window.__c64uDiagnosticsTestBridge?.seedOverlayState({
      healthCheckRunning: true,
      lastHealthCheckResult: null,
      liveHealthCheckProbes: {
        REST: {
          probe: "REST",
          outcome: "Success",
          durationMs: 54,
          reason: null,
          startMs: Date.now() - 420,
        },
        FTP: {
          probe: "FTP",
          outcome: "Success",
          durationMs: 128,
          reason: null,
          startMs: Date.now() - 280,
        },
      },
    });
  });
};

const clearLiveDiagnosticsHealthProgress = async (page: Page) => {
  await page.evaluate(() => {
    window.__c64uDiagnosticsTestBridge?.seedOverlayState({
      healthCheckRunning: false,
      liveHealthCheckProbes: null,
    });
  });
};

const seedSwitchDeviceHealthSnapshot = async (page: Page, scenario: "progress" | "all-healthy" | "mixed-unhealthy") => {
  await page.waitForFunction(() => typeof window.__c64uDiagnosticsTestBridge?.seedSavedDeviceHealth === "function");
  await page.evaluate((selectedScenario) => {
    const bridge = window.__c64uDiagnosticsTestBridge;
    const probeOrder = ["REST", "FTP", "TELNET", "CONFIG", "RASTER", "JIFFY"] as const;
    const startedAt = new Date(Date.now() - 7_000).toISOString();
    const cycleStartedAt = new Date(Date.now() - 9_000).toISOString();
    const lastCompletedAt = new Date(Date.now() - 19_000).toISOString();
    const completedStartedAt = new Date(Date.now() - 42_000).toISOString();
    const completedEndedAt = new Date(Date.now() - 38_000).toISOString();

    const buildPendingProbeStates = () =>
      Object.fromEntries(
        probeOrder.map((probe) => [
          probe,
          {
            state: "PENDING",
            outcome: null,
            startedAt: null,
            endedAt: null,
            durationMs: null,
            reason: null,
          },
        ]),
      );

    const buildProbeStates = (
      completed: Partial<
        Record<
          (typeof probeOrder)[number],
          { outcome: "Success" | "Skipped"; durationMs: number | null; reason: string | null }
        >
      >,
      runningProbe: (typeof probeOrder)[number],
    ) => {
      return Object.fromEntries(
        probeOrder.map((probe, index) => {
          const completedProbe = completed[probe];
          if (completedProbe) {
            return [
              probe,
              {
                state: completedProbe.outcome === "Skipped" ? "CANCELLED" : "SUCCESS",
                outcome: completedProbe.outcome,
                startedAt,
                endedAt: startedAt,
                durationMs: completedProbe.durationMs,
                reason: completedProbe.reason,
              },
            ];
          }
          if (probe === runningProbe) {
            return [
              probe,
              {
                state: "RUNNING",
                outcome: null,
                startedAt,
                endedAt: null,
                durationMs: null,
                reason: null,
              },
            ];
          }
          return [
            probe,
            {
              state: "PENDING",
              outcome: null,
              startedAt: null,
              endedAt: null,
              durationMs: null,
              reason: null,
            },
          ];
        }),
      );
    };

    const buildLiveProbes = (
      completed: Partial<
        Record<
          (typeof probeOrder)[number],
          { outcome: "Success" | "Skipped"; durationMs: number | null; reason: string | null }
        >
      >,
    ) => {
      return Object.fromEntries(
        Object.entries(completed).map(([probe, record], index) => [
          probe,
          {
            probe,
            outcome: record.outcome,
            durationMs: record.durationMs,
            reason: record.reason,
            startMs: Date.now() - 1_000 + index * 40,
          },
        ]),
      );
    };

    const buildCompletedResult = ({
      runId,
      overallHealth,
      product,
      probes,
    }: {
      runId: string;
      overallHealth: "Healthy" | "Degraded" | "Unhealthy" | "Unavailable";
      product: string;
      probes: Record<
        (typeof probeOrder)[number],
        { outcome: "Success" | "Skipped" | "Fail"; durationMs: number | null; reason: string | null }
      >;
    }) => ({
      runId,
      startTimestamp: completedStartedAt,
      endTimestamp: completedEndedAt,
      totalDurationMs: 4_000,
      overallHealth,
      connectivity: "Online",
      probes: Object.fromEntries(
        probeOrder.map((probe, index) => [
          probe,
          {
            probe,
            outcome: probes[probe].outcome,
            durationMs: probes[probe].durationMs,
            reason: probes[probe].reason,
            startMs: Date.now() - 8_000 + index * 30,
          },
        ]),
      ),
      latency: { p50: 62, p90: 118, p99: 181 },
      deviceInfo: {
        firmware: "3.11",
        fpga: "1.42",
        core: "C64",
        uptimeSeconds: 256,
        product,
      },
    });

    const buildHealthyResult = (runId: string, product: string) =>
      buildCompletedResult({
        runId,
        overallHealth: "Healthy",
        product,
        probes: {
          REST: { outcome: "Success", durationMs: 54, reason: null },
          FTP: { outcome: "Success", durationMs: 88, reason: null },
          TELNET: { outcome: "Success", durationMs: 119, reason: null },
          CONFIG: { outcome: "Skipped", durationMs: null, reason: "Passive" },
          RASTER: { outcome: "Success", durationMs: 35, reason: null },
          JIFFY: { outcome: "Success", durationMs: 41, reason: null },
        },
      });

    const buildUnhealthyResult = (runId: string, product: string) =>
      buildCompletedResult({
        runId,
        overallHealth: "Unhealthy",
        product,
        probes: {
          REST: { outcome: "Success", durationMs: 61, reason: null },
          FTP: { outcome: "Fail", durationMs: 240, reason: "FTP timeout" },
          TELNET: { outcome: "Success", durationMs: 122, reason: null },
          CONFIG: { outcome: "Skipped", durationMs: null, reason: "Passive" },
          RASTER: { outcome: "Fail", durationMs: 211, reason: "Raster probe mismatch" },
          JIFFY: { outcome: "Success", durationMs: 48, reason: null },
        },
      });

    if (selectedScenario === "all-healthy") {
      bridge?.seedSavedDeviceHealth({
        cycle: {
          running: false,
          lastStartedAt: completedStartedAt,
          lastCompletedAt: completedEndedAt,
        },
        byDeviceId: {
          "device-c64u-primary": {
            running: false,
            latestResult: buildHealthyResult("hcr-picker-healthy-1", "Commodore 64 Ultimate"),
            liveProbes: null,
            probeStates: buildPendingProbeStates(),
            lastStartedAt: completedStartedAt,
            lastCompletedAt: completedEndedAt,
            error: null,
          },
          "device-c64u-secondary": {
            running: false,
            latestResult: buildHealthyResult("hcr-picker-healthy-2", "Commodore 64 Ultimate"),
            liveProbes: null,
            probeStates: buildPendingProbeStates(),
            lastStartedAt: completedStartedAt,
            lastCompletedAt: completedEndedAt,
            error: null,
          },
          "device-c64u-custom": {
            running: false,
            latestResult: buildHealthyResult("hcr-picker-healthy-3", "Commodore 64 Ultimate"),
            liveProbes: null,
            probeStates: buildPendingProbeStates(),
            lastStartedAt: completedStartedAt,
            lastCompletedAt: completedEndedAt,
            error: null,
          },
        },
      });
      return;
    }

    if (selectedScenario === "mixed-unhealthy") {
      bridge?.seedSavedDeviceHealth({
        cycle: {
          running: false,
          lastStartedAt: completedStartedAt,
          lastCompletedAt: completedEndedAt,
        },
        byDeviceId: {
          "device-c64u-primary": {
            running: false,
            latestResult: buildHealthyResult("hcr-picker-mixed-1", "Commodore 64 Ultimate"),
            liveProbes: null,
            probeStates: buildPendingProbeStates(),
            lastStartedAt: completedStartedAt,
            lastCompletedAt: completedEndedAt,
            error: null,
          },
          "device-c64u-secondary": {
            running: false,
            latestResult: buildHealthyResult("hcr-picker-mixed-2", "Commodore 64 Ultimate"),
            liveProbes: null,
            probeStates: buildPendingProbeStates(),
            lastStartedAt: completedStartedAt,
            lastCompletedAt: completedEndedAt,
            error: null,
          },
          "device-c64u-custom": {
            running: false,
            latestResult: buildUnhealthyResult("hcr-picker-mixed-3", "Commodore 64 Ultimate"),
            liveProbes: null,
            probeStates: buildPendingProbeStates(),
            lastStartedAt: completedStartedAt,
            lastCompletedAt: completedEndedAt,
            error: null,
          },
        },
      });
      return;
    }

    bridge?.seedSavedDeviceHealth({
      cycle: {
        running: true,
        lastStartedAt: cycleStartedAt,
        lastCompletedAt,
      },
      byDeviceId: {
        "device-c64u-primary": {
          running: true,
          latestResult: null,
          liveProbes: buildLiveProbes({
            REST: { outcome: "Success", durationMs: 54, reason: null },
          }),
          probeStates: buildProbeStates(
            {
              REST: { outcome: "Success", durationMs: 54, reason: null },
            },
            "FTP",
          ),
          lastStartedAt: startedAt,
          lastCompletedAt: null,
          error: null,
        },
        "device-c64u-secondary": {
          running: true,
          latestResult: null,
          liveProbes: buildLiveProbes({
            REST: { outcome: "Success", durationMs: 48, reason: null },
            FTP: { outcome: "Success", durationMs: 83, reason: null },
            TELNET: { outcome: "Success", durationMs: 121, reason: null },
          }),
          probeStates: buildProbeStates(
            {
              REST: { outcome: "Success", durationMs: 48, reason: null },
              FTP: { outcome: "Success", durationMs: 83, reason: null },
              TELNET: { outcome: "Success", durationMs: 121, reason: null },
            },
            "CONFIG",
          ),
          lastStartedAt: startedAt,
          lastCompletedAt: null,
          error: null,
        },
        "device-c64u-custom": {
          running: true,
          latestResult: null,
          liveProbes: buildLiveProbes({
            REST: { outcome: "Success", durationMs: 50, reason: null },
            FTP: { outcome: "Success", durationMs: 72, reason: null },
            TELNET: { outcome: "Success", durationMs: 118, reason: null },
            CONFIG: { outcome: "Skipped", durationMs: null, reason: "Passive" },
            RASTER: { outcome: "Success", durationMs: 37, reason: null },
          }),
          probeStates: buildProbeStates(
            {
              REST: { outcome: "Success", durationMs: 50, reason: null },
              FTP: { outcome: "Success", durationMs: 72, reason: null },
              TELNET: { outcome: "Success", durationMs: 118, reason: null },
              CONFIG: { outcome: "Skipped", durationMs: null, reason: "Passive" },
              RASTER: { outcome: "Success", durationMs: 37, reason: null },
            },
            "JIFFY",
          ),
          lastStartedAt: startedAt,
          lastCompletedAt: null,
          error: null,
        },
      },
    });
  }, scenario);
};

const seedSwitchDeviceHealthProgress = async (page: Page) => {
  await seedSwitchDeviceHealthSnapshot(page, "progress");
};

const seedSwitchDeviceHealthAllHealthy = async (page: Page) => {
  await seedSwitchDeviceHealthSnapshot(page, "all-healthy");
};

const seedSwitchDeviceHealthMixedUnhealthy = async (page: Page) => {
  await seedSwitchDeviceHealthSnapshot(page, "mixed-unhealthy");
};

const ensureScreenshotDir = async (filePath: string) => {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
};

interface HeadScreenshotCatalog {
  blobIdsToPaths: Map<string, string[]>;
  pathBlobIds: Map<string, string>;
  trackedPaths: Set<string>;
}

let headScreenshotCatalogPromise: Promise<HeadScreenshotCatalog> | null = null;
const headScreenshotBufferPromises = new Map<string, Promise<Buffer | null>>();

const loadHeadScreenshotCatalog = async (): Promise<HeadScreenshotCatalog> => {
  if (!headScreenshotCatalogPromise) {
    headScreenshotCatalogPromise = (async () => {
      try {
        const { stdout } = await execFile("git", ["ls-tree", "-r", "HEAD", "--", "docs/img/app"], {
          maxBuffer: 8 * 1024 * 1024,
        });
        return parseGitLsTreeBlobCatalog(stdout);
      } catch (error) {
        console.warn("Failed to build tracked screenshot catalog from HEAD.", error);
        return {
          blobIdsToPaths: new Map<string, string[]>(),
          pathBlobIds: new Map<string, string>(),
          trackedPaths: new Set<string>(),
        };
      }
    })();
  }

  return headScreenshotCatalogPromise;
};

const hashScreenshotFile = async (filePath: string) => {
  const { stdout } = await execFile("git", ["hash-object", filePath], {
    maxBuffer: 1024 * 1024,
  });
  return stdout.trim();
};

const loadHeadScreenshotBuffer = async (repoPath: string) => {
  let pending = headScreenshotBufferPromises.get(repoPath);
  if (!pending) {
    pending = execFile("git", ["show", `HEAD:${repoPath}`], {
      encoding: "buffer",
      maxBuffer: 64 * 1024 * 1024,
    })
      .then(({ stdout }) => stdout)
      .catch((error) => {
        console.warn(`Failed to load tracked screenshot ${repoPath} from HEAD.`, error);
        return null;
      });
    headScreenshotBufferPromises.set(repoPath, pending);
  }
  return pending;
};

const waitForStableRender = async (page: Page) => {
  await page.waitForFunction(() => document.readyState === "complete");
  await page.waitForLoadState("domcontentloaded");
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => (document as any).fonts?.ready ?? true);
  await page.waitForFunction(() => {
    const runway = document.querySelector('[data-testid="swipe-navigation-runway"]');
    if (!(runway instanceof HTMLElement)) return true;
    return runway.dataset.runwayPhase !== "transitioning";
  });
  // A click that starts a CollapsibleSection reveal (framer-motion, height/opacity, 0.2s) does
  // not necessarily have registered with the Web Animations API by the very next task - the
  // check below saw zero running animations because none had started yet, not because none were
  // needed, and captured mid-reveal as a result. This gives a just-triggered animation one frame
  // to register before asking whether anything is still running.
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await page.waitForFunction(() => {
    const animations = document.getAnimations();
    return animations.every((animation) => {
      if (animation.playState !== "running") return true;
      const timing = animation.effect?.getComputedTiming();
      return timing?.iterations === Infinity;
    });
  });
  await page.evaluate(async () => {
    const readVisualState = () => {
      const activeSlot = document.querySelector('[data-slot-active="true"]');
      const slot = activeSlot instanceof HTMLElement ? activeSlot : null;
      const scroller =
        slot ??
        (document.scrollingElement instanceof HTMLElement
          ? document.scrollingElement
          : document.documentElement instanceof HTMLElement
            ? document.documentElement
            : null);
      const rect = slot?.getBoundingClientRect() ?? null;
      return {
        runwayPhase:
          document.querySelector('[data-testid="swipe-navigation-runway"]') instanceof HTMLElement
            ? ((document.querySelector('[data-testid="swipe-navigation-runway"]') as HTMLElement).dataset.runwayPhase ??
              "idle")
            : "idle",
        scrollTop: scroller?.scrollTop ?? window.scrollY,
        scrollLeft: scroller?.scrollLeft ?? window.scrollX,
        rectTop: rect?.top ?? 0,
        rectLeft: rect?.left ?? 0,
        rectWidth: rect?.width ?? window.innerWidth,
        rectHeight: rect?.height ?? window.innerHeight,
      };
    };

    const isStable = (previous: ReturnType<typeof readVisualState>, next: ReturnType<typeof readVisualState>) =>
      previous.runwayPhase === "idle" &&
      next.runwayPhase === "idle" &&
      previous.scrollTop === next.scrollTop &&
      previous.scrollLeft === next.scrollLeft &&
      previous.rectTop === next.rectTop &&
      previous.rectLeft === next.rectLeft &&
      previous.rectWidth === next.rectWidth &&
      previous.rectHeight === next.rectHeight;

    let stableFrames = 0;
    let previous = readVisualState();

    while (stableFrames < 4) {
      await new Promise<void>(requestAnimationFrame);
      const next = readVisualState();
      stableFrames = isStable(previous, next) ? stableFrames + 1 : 0;
      previous = next;
    }
  });
  // Let the compositor finish any residual cross-fade/transform cleanup after the
  // DOM, animation, and scroll state have already settled.
  await page.waitForTimeout(200);
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await page.evaluate(() => new Promise(requestAnimationFrame));
  // The scroll position thumb appears for 600 ms after any scroll, including the one that framed
  // this capture. Its travel is a scroll-driven animation, which `animations: "disabled"` cancels,
  // so a capture taken while it shows draws it at the top-left corner over the app bar.
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="scroll-position-indicator"][data-visible="true"]').length === 0,
    undefined,
    { timeout: 5000 },
  );
};

const applyDisplayProfileViewport = async (page: Page, profileId: DisplayProfileViewportId) => {
  const profile = DISPLAY_PROFILE_VIEWPORTS[profileId];
  await page.setViewportSize(profile.viewport);
  const applyOverride = async () => {
    await page.evaluate((override) => {
      localStorage.setItem("c64u_display_profile_override", override);
      window.dispatchEvent(
        new CustomEvent("c64u-ui-preferences-changed", {
          detail: { displayProfileOverride: override },
        }),
      );
    }, profile.override);
  };

  await applyOverride();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.displayProfile), { timeout: 3000 })
    .toBe(profile.expectedProfile)
    .catch(async () => {
      await page.reload({ waitUntil: "domcontentloaded" });
      await applyOverride();
    });
  await waitForStableRender(page);
};

const openViewAllIfPresent = async (page: Page) => {
  const viewAllButton = getActiveMain(page).getByRole("button", { name: /View all|Show all|See all/i });
  if ((await viewAllButton.count()) === 0) {
    return null;
  }
  const firstButton = viewAllButton.first();
  if (!(await firstButton.isVisible().catch(() => false))) {
    return null;
  }
  await firstButton.click();
  const dialog = page.getByRole("dialog");
  if (!(await dialog.isVisible().catch(() => false))) {
    return null;
  }
  return dialog;
};

const openImportDialog = async (page: Page) => {
  await getActiveMain(page)
    .getByRole("button", { name: /Add items|Add more items/i })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  if (!(await dialog.isVisible().catch(() => false))) {
    return null;
  }
  return dialog;
};

const waitForImportInterstitial = async (dialog: ReturnType<Page["getByRole"]>) => {
  const interstitial = dialog.getByTestId("import-selection-interstitial");
  await interstitial.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
  if (await interstitial.isVisible().catch(() => false)) {
    return interstitial;
  }
  return null;
};

const seedArchiveSearchMock = async (page: Page) => {
  await page.addInitScript((archiveHost: string) => {
    localStorage.setItem("c64u_archive_host_override", archiveHost);
  }, SCREENSHOT_ARCHIVE_HOST);

  await page.route(`http://${SCREENSHOT_ARCHIVE_HOST}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "*",
    };

    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers, body: "" });
      return;
    }

    if (request.method() === "GET" && url.pathname === "/leet/search/aql/presets") {
      await route.fulfill({
        status: 200,
        headers,
        contentType: "application/json",
        body: JSON.stringify(SCREENSHOT_ARCHIVE_PRESETS),
      });
      return;
    }

    if (request.method() === "GET" && url.pathname === "/leet/search/aql") {
      const query = url.searchParams.get("query") ?? "";
      await route.fulfill({
        status: 200,
        headers,
        contentType: "application/json",
        body: JSON.stringify(query === SCREENSHOT_ARCHIVE_QUERY ? SCREENSHOT_ARCHIVE_RESULTS : []),
      });
      return;
    }

    await route.fulfill({ status: 404, headers, body: "not found" });
  });
};

const setHvscScreenshotMode = async (page: Page, mode: "download-pending" | "ready") => {
  await page.addInitScript(
    ({ key, value }) => {
      localStorage.setItem(key, value);
    },
    { key: SCREENSHOT_HVSC_MODE_KEY, value: mode },
  );
};

/**
 * Seed the HVSC browse index so a search has something to find.
 *
 * The whole-archive search reads the persisted compact index — the same file a real install comes
 * back from — so seeding that is what makes the screenshot show the feature rather than its empty
 * state. The entries carry hydrated titles and authors because that is what the search is for: HVSC
 * files tunes by composer, and finding one by name is the thing browsing cannot do.
 */
type SeededHvscTune = {
  path: string;
  title: string;
  author: string;
  released: string;
  /**
   * One length per tune in the file, in seconds, in the order the file numbers them.
   *
   * Taken verbatim from `DOCUMENTS/Songlengths.md5`, which is where the archive records them and
   * which is keyed by the MD5 of the SID file. This is the only source of a per-tune length: the
   * file's own header says how many tunes it holds and nothing about how long any of them run.
   */
  durations: number[];
};

/**
 * Five real files from the archive, with their real titles, credits and lengths.
 *
 * Every value here was read off the archive itself — the title, author and release line from each
 * file's SID header, the lengths from `DOCUMENTS/Songlengths.md5`. Nothing is invented, because a
 * screenshot of a list of lengths is a claim about what the app shows and an invented number makes
 * that claim false. Two entries that used to be here, `Daglish_Ben/Commando_Remix.sid` and
 * `DEMOS/A-F/Commando_Tribute.sid`, are not files the archive holds; they have been replaced with
 * two remixes that are.
 *
 * Monty on the Run is the file the SID Radio captures play, and its nineteen lengths are why the
 * tune list can show one against every row. They are also a good illustration of what a SID file is:
 * a five-fifty main theme, a two-forty-four second piece, and seventeen jingles of a second or two.
 */
const SEEDED_HVSC_TUNES: SeededHvscTune[] = [
  {
    path: "/MUSICIANS/H/Hubbard_Rob/Commando.sid",
    title: "Commando",
    author: "Rob Hubbard",
    released: "1985 Elite",
    durations: [
      235.594, 61.288, 6, 1.124, 0.645, 0.964, 4.435, 1.882, 3.518, 5.592, 3.5, 1.922, 2.879, 0.804, 1.124, 2.7, 2.281,
      1.503, 0.824,
    ],
  },
  {
    path: "/MUSICIANS/H/Hubbard_Rob/Monty_on_the_Run.sid",
    title: "Monty on the Run",
    author: "Rob Hubbard",
    released: "1985 Gremlin Graphics",
    durations: [350, 12, 164, 1, 2, 1, 4, 2, 2, 10, 1, 1, 2, 1, 1, 2, 1, 1, 1],
  },
  {
    path: "/MUSICIANS/S/Swallow/Commando_Remix.sid",
    title: "Commando Remix",
    author: "Fredrik Ternell (Swallow)",
    released: "1990 Censor Design",
    durations: [236],
  },
  {
    path: "/MUSICIANS/G/Galway_Martin/Wizball.sid",
    title: "Wizball",
    author: "Martin Galway",
    released: "1987 Ocean",
    durations: [6, 100, 3, 215, 181, 6, 136, 6, 67],
  },
  {
    path: "/MUSICIANS/L/LMan/Commando_Remake.sid",
    title: "Commando Remake",
    author: "Markus Klein (LMan)",
    released: "1991 LMan",
    durations: [200],
  },
];

const seedHvscBrowseIndex = async (page: Page) => {
  await page.addInitScript((rows: SeededHvscTune[]) => {
    localStorage.setItem(
      "c64u_media_index:v1",
      JSON.stringify({
        version: 2,
        updatedAt: new Date().toISOString(),
        entries: rows.map((row) => ({
          path: row.path,
          name: row.path.split("/").pop(),
          type: "sid",
          durationSeconds: row.durations[0],
          title: row.title,
          author: row.author,
          released: row.released,
          // Only written for files that hold more than one tune, which is the shape the persisted
          // index uses: a single-tune file is described by `durationSeconds` alone.
          ...(row.durations.length > 1 ? { durations: row.durations } : {}),
          hydrated: true,
        })),
      }),
    );
  }, SEEDED_HVSC_TUNES);
};

/**
 * The real STIL entry for the tune the SID Radio captures are taken with, verbatim from
 * `DOCUMENTS/STIL.txt` v85.
 *
 * Supplied rather than downloaded: the store is filled by parsing 3.7 MB of the archive, which a
 * screenshot run cannot do offline and has no reason to do at all. Monty on the Run illustrates
 * what STIL is for — its SID header credits Rob Hubbard, who wrote the C64 version, and STIL
 * records that the music is Charles Williams's, from a 1940s radio serial.
 */
const seedStil = async (page: Page) => {
  await page.addInitScript(() => {
    (window as unknown as { __stilMock__: unknown }).__stilMock__ = {
      "/MUSICIANS/H/Hubbard_Rob/Monty_on_the_Run.sid": {
        subsongs: {
          1: {
            credits: [{ title: "The Devil's Gallop [from the Dick Barton radio show]", artist: "Charles Williams" }],
            comment:
              'Heavily inspired by the song Devil\'s Gallop, which was the title theme for the 1940\'s American detective radio show "Dick Barton". "Monty [...] started out as the theme from the old radio detective show, Dick Barton" (RH, in the UK magazine "Popular Computing") "MOTR was supposed to be this run around like a madman type music and has lots of energy. The middle section was an excuse to use the new pitch bend code that I wrote for this project." (RH)',
          },
        },
      },
    };
  });
};

/**
 * Tune notes that give every SID Radio collection the size it has in the real STIL v85, so the
 * manual's picture of the launcher shows the counts a listener will see rather than the handful the
 * demo library could fill. The paths are invented and play nowhere; only the counts are shown.
 */
const STIL_V85_COLLECTION_SIZES = {
  Winners: [423, { comment: "Won first place at the Demo Party music competition." }],
  Screen: [1719, { credits: [{ title: "Theme [from the TV series]", artist: "Composer" }] }],
  Games: [1888, { credits: [{ title: "Title [from the arcade game Demo]", artist: "Composer" }] }],
  Pioneers: [895, { credits: [{ title: "Oxygene", artist: "Jean-Michel Jarre" }] }],
  Synthpop: [759, { credits: [{ title: "Song", artist: "Depeche Mode" }] }],
  Classical: [1328, { credits: [{ title: "Air", artist: "Johann Sebastian Bach" }] }],
  Remixes: [501, { comment: "Covers /MUSICIANS/H/Hubbard_Rob/Commando.sid." }],
  Christmas: [340, { credits: [{ title: "Jingle Bells", artist: "James Lord Pierpont" }] }],
} as const;

const seedStilCollections = async (page: Page) => {
  await page.addInitScript((sizes) => {
    const holder = window as unknown as { __stilMock__?: Record<string, unknown> };
    const mock = (holder.__stilMock__ ??= {});
    for (const [folder, [count, entry]] of Object.entries(sizes)) {
      for (let index = 0; index < count; index += 1) mock[`/DEMOS/${folder}/Tune_${index}.sid`] = entry;
    }
  }, STIL_V85_COLLECTION_SIZES);
};

const waitForOverlaysToClear = async (page: Page) => {
  const notificationRegion = page.locator('[aria-label="Notifications (F8)"]');
  const openToasts = notificationRegion.locator('[data-state="open"], [role="status"]');
  await expect(openToasts).toHaveCount(0, { timeout: 10000 });
  // The badge names the device for a few seconds after connecting; a page is documented without it.
  await expect(page.getByTestId("unified-health-badge-announcement")).toHaveCount(0, { timeout: 10000 });
};

const seedLightingStudioState = async (page: Page, state: unknown) => {
  await page.addInitScript((payload) => {
    localStorage.setItem("c64u_lighting_studio_state:v1", JSON.stringify(payload));
  }, state);
};

const captureFramedScreenshot = async (
  page: Page,
  testInfo: TestInfo,
  relativePath: string,
  surface: ScreenshotFramingSurface,
  options?: {
    fullPage?: boolean;
    locator?: Locator;
    borderPx?: number;
    borderColor?: { r: number; g: number; b: number; alpha?: number };
    writeWhenTrackedDuplicate?: boolean;
    skipFuzzyHeadRestore?: boolean;
  },
) => {
  if (getScreenshotFraming(surface) === "surface") {
    await captureScreenshot(page, testInfo, relativePath, options);
    return;
  }

  const { locator: _locator, ...rest } = options ?? {};
  await captureScreenshot(page, testInfo, relativePath, Object.keys(rest).length > 0 ? rest : undefined);
};

/**
 * The tune the SID Radio captures are taken with.
 *
 * A real, well-known piece rather than a stub file: these images illustrate the
 * manual's SID Radio chapter, and a transport with nothing loaded showed none of
 * the state that prose describes. Rob Hubbard's "Commando" is about as
 * recognisable as HVSC gets, and the fixed elapsed time keeps the capture
 * showing a tune a few seconds in rather than one that has just started.
 */
const FEATURED_SID = {
  // Imported rather than written out: the session restore compares the stored
  // `playlistKey` against the page's own, and a stale literal here would be
  // silently discarded (which is exactly what a `c64u_playlist:v1:<device>`
  // guess did — the playlist still loaded through the legacy path, so the only
  // symptom was a transport stuck at 0:00).
  playlistKey: SHARED_PLAYLIST_STORAGE_KEY,
  sessionKey: PLAYBACK_SESSION_KEY,
  deviceId: "TEST-123",
  // Rob Hubbard's "Monty on the Run", 1985 — one of the tunes that made the SID
  // famous, and a cheerful one. Every value here is taken from the real HVSC
  // entry: 19 tunes, PAL, a 6581 chip, and 5:50 for the first tune. The bytes the
  // mock serves are synthetic, but the header they carry states exactly what the
  // real file states, so the credits under the title are genuine rather than
  // invented. Without a header to read, the card showed a nameless tune.
  path: "/MUSICIANS/H/Hubbard_Rob/Monty_on_the_Run.sid",
  name: "Monty_on_the_Run.sid",
  title: "Monty on the Run",
  durationMs: 350000,
  songCount: 19,
  /**
   * Seven seconds in, just past a whole second.
   *
   * The elapsed time, the remaining time and the progress bar are all derived
   * from `Date.now()`, so with a live clock this file was rewritten on every
   * regeneration — well past the 8-pixel noise budget that suppresses re-writes.
   * The page clock is pinned for the capture, and that happens after the app has
   * connected because the connection and health logic compares timestamps and
   * never settles against a frozen clock.
   */
  elapsedMs: 7050,
} as const;

/**
 * Photograph the part of `locator` that is actually on screen.
 *
 * `locator.screenshot()` will photograph an element taller than the viewport, and it does it by
 * scrolling the page and stitching the strips together. The picture that comes back is of a screen
 * that does not exist: `01-controls.png` was 727 CSS pixels tall on a device whose scrollable area
 * is under 300. Clipping to the viewport instead gives what a user with that device in their hand
 * would see, which is the only thing a screenshot is allowed to claim.
 *
 * The element is scrolled into view first, so a card below the fold is still photographed rather
 * than missed; where the part that matters is further down the card, the caller scrolls to it and
 * this clips around wherever it ends up.
 */
const captureVisiblePartOfElement = async (page: Page, locator: Locator): Promise<Buffer> => {
  const shotOptions = { animations: "disabled", caret: "hide" } as const;
  await locator.scrollIntoViewIfNeeded().catch(() => undefined);
  const viewport = page.viewportSize();
  const box = await locator.boundingBox();
  if (!viewport || !box) return locator.screenshot(shotOptions);

  // Already inside the viewport: hand it to Playwright unchanged. Clipping such an element would
  // round its fractional bounds and rewrite a couple of dozen otherwise unchanged files by two or
  // three pixels, which buries the captures that did change.
  const fitsOnScreen =
    box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height;
  if (fitsOnScreen) return locator.screenshot(shotOptions);

  const left = Math.max(0, box.x);
  const top = Math.max(0, box.y);
  const right = Math.min(viewport.width, box.x + box.width);
  const bottom = Math.min(viewport.height, box.y + box.height);
  const width = right - left;
  const height = bottom - top;
  // Entirely off screen after the scroll (a sheet mid-animation, say). Fall back rather than throw
  // on a zero-sized clip; the budget assertion below still holds the result to the viewport.
  if (width <= 0 || height <= 0) return locator.screenshot(shotOptions);

  return page.screenshot({ ...shotOptions, clip: { x: left, y: top, width, height } });
};

/**
 * Thrown when a capture would show more than the device it was taken on.
 *
 * Given a class of its own so the two capture loops that deliberately swallow failures — they retry
 * around a display-profile attribute that is slow to settle — can let this one through. A silently
 * swallowed budget failure would leave the previous, over-tall image in place and report success.
 */
class CaptureBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CaptureBudgetError";
  }
}

/**
 * Refuse a capture that shows more than the device it was taken on.
 *
 * Checked on the raw buffer, before any rotation or border is applied, because those change the
 * dimensions for reasons that have nothing to do with what the device displayed.
 */
const assertCaptureFitsDevice = async (page: Page, relativePath: string, buffer: Buffer) => {
  const metadata = await sharp(buffer).metadata();
  const deviceScaleFactor = await page.evaluate(() => window.devicePixelRatio);
  const imageCssSize = toCssPixels(
    { width: metadata.width ?? 0, height: metadata.height ?? 0 },
    deviceScaleFactor || 1,
  );
  const violation = findCaptureBudgetViolation({
    relativePath,
    imageCssSize,
    viewport: page.viewportSize(),
  });
  if (violation) throw new CaptureBudgetError(describeCaptureBudgetViolation(violation));
};

const captureScreenshot = async (
  page: Page,
  testInfo: TestInfo,
  relativePath: string,
  options?: {
    fullPage?: boolean;
    locator?: Locator;
    borderPx?: number;
    borderColor?: { r: number; g: number; b: number; alpha?: number };
    writeWhenTrackedDuplicate?: boolean;
    skipFuzzyHeadRestore?: boolean;
    /**
     * Turn the finished image, for a state the reader sees by turning the phone. The app is
     * portrait-locked, so the framebuffer stays upright while the picture inside it is
     * counter-rotated; rotating the capture puts the reader where the player is.
     */
    rotateDegrees?: 90 | 180 | 270;
  },
) => {
  const filePath = screenshotPath(relativePath);
  await ensureScreenshotDir(filePath);
  await waitForStableRender(page);
  await waitForOverlaysToClear(page);
  let screenshotBuffer = options?.locator
    ? await captureVisiblePartOfElement(page, options.locator)
    : await page.screenshot({
        animations: "disabled",
        caret: "hide",
        fullPage: options?.fullPage ?? false,
      });
  await assertCaptureFitsDevice(page, relativePath, screenshotBuffer);
  if (options?.rotateDegrees) {
    screenshotBuffer = await sharp(screenshotBuffer).rotate(options.rotateDegrees).png().toBuffer();
  }
  if ((options?.borderPx ?? 0) > 0) {
    const borderPx = options?.borderPx ?? 0;
    const color = options?.borderColor ?? { r: 255, g: 255, b: 255, alpha: 1 };
    screenshotBuffer = await sharp(screenshotBuffer)
      .extend({
        top: borderPx,
        bottom: borderPx,
        left: borderPx,
        right: borderPx,
        background: color,
      })
      .png()
      .toBuffer();
  }

  const repoPath = screenshotRepoPath(relativePath);
  const catalog = await loadHeadScreenshotCatalog();
  const skipTrackedDuplicatePrune = !FORCE_REGENERATE_SCREENSHOTS && shouldSkipFuzzyScreenshotPrune(repoPath);
  const headBlobId = catalog.pathBlobIds.get(repoPath);

  // The step screenshot is taken outside this try. Inside it, a boundary
  // violation would be reported as a dedupe failure and execution would fall
  // through to the write below, overwriting the file just restored from HEAD.
  let restoredFromHead = false;

  if (!FORCE_REGENERATE_SCREENSHOTS && headBlobId) {
    try {
      const headPngBuffer = await loadHeadScreenshotBuffer(repoPath);
      const { action } = await decideTrackedScreenshotAction({
        currentPngBuffer: screenshotBuffer,
        headPngBuffer,
        skipFuzzyHeadRestore: skipTrackedDuplicatePrune,
      });

      if (action === "restore-head") {
        await execFile("git", ["restore", "--source=HEAD", "--worktree", "--", repoPath]);
        restoredFromHead = true;
      }
    } catch (error) {
      console.warn(`[screenshots] Pixel dedupe failed for ${relativePath}.`, error);
    }
  }

  if (restoredFromHead) {
    await attachStepScreenshot(page, testInfo, screenshotLabel(relativePath));
    return;
  }

  await fs.writeFile(filePath, screenshotBuffer);

  if (FORCE_REGENERATE_SCREENSHOTS) {
    await attachStepScreenshot(page, testInfo, screenshotLabel(relativePath));
    return;
  }

  try {
    const currentBlobId = await hashScreenshotFile(filePath);
    const action = decideMetadataScreenshotAction({
      repoPath,
      currentBlobId,
      headBlobId,
      trackedPathsForBlobId: catalog.blobIdsToPaths.get(currentBlobId) ?? [],
      writeWhenTrackedDuplicate: options?.writeWhenTrackedDuplicate ?? false,
      skipTrackedDuplicatePrune,
    });

    if (action === "restore-head") {
      await execFile("git", ["restore", "--source=HEAD", "--worktree", "--", repoPath]);
    } else if (action === "delete-new") {
      await fs.rm(filePath, { force: true });
      console.info(`[screenshots] Removed ${relativePath}; bytes match an existing tracked screenshot.`);
    }
  } catch (error) {
    console.warn(`[screenshots] Metadata dedupe failed for ${relativePath}.`, error);
  }

  await attachStepScreenshot(page, testInfo, screenshotLabel(relativePath));
};

const captureDiagnosticsScreenshot = async (
  page: Page,
  testInfo: TestInfo,
  relativePath: string,
  options?: {
    fullPage?: boolean;
    writeWhenTrackedDuplicate?: boolean;
  },
) => captureScreenshot(page, testInfo, `diagnostics/${relativePath}`, options);

const scrollAndCapture = async (
  page: Page,
  testInfo: TestInfo,
  locator: ReturnType<Page["locator"]>,
  relativePath: string,
) => {
  await locator.scrollIntoViewIfNeeded();
  await captureScreenshot(page, testInfo, relativePath);
};

const getAppBarOffset = async (page: Page) =>
  page.evaluate(() => {
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--app-bar-height");
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  });

/**
 * Bring the element with `testId` to the top of whatever is actually scrolling.
 *
 * For a card too tall for the screen, this is what decides which part of it a capture shows. It has
 * to move the inner scroller and nothing else: this app scrolls inside `main` rather than on the
 * page, and `Element.scrollIntoView` moves every scrollable ancestor including the document, which
 * takes the fixed app bar off the top of the capture and leaves a band of page background above the
 * tab bar. Playwright's `scrollIntoViewIfNeeded` is no use here either — the element is already on
 * screen, so it does nothing, and the point is to move it anyway.
 */
const scrollTestIdToTopOfScroller = async (page: Page, testId: string) => {
  await page.evaluate((id) => {
    const element = document.querySelector<HTMLElement>(`[data-slot-active="true"] [data-testid="${id}"]`);
    if (!element) return;
    let scroller = element.parentElement;
    while (scroller) {
      const overflowY = getComputedStyle(scroller).overflowY;
      const scrolls = (overflowY === "auto" || overflowY === "scroll") && scroller.scrollHeight > scroller.clientHeight;
      if (scrolls) break;
      scroller = scroller.parentElement;
    }
    if (!scroller) return;
    scroller.scrollTop += element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  }, testId);
};

const scrollHeadingIntoView = async (page: Page, locator: ReturnType<Page["locator"]>, extraOffset = 12) => {
  await locator.scrollIntoViewIfNeeded();
  const offset = await getAppBarOffset(page);
  const targetY = await locator.evaluate(
    (node, payload) => {
      const rect = node.getBoundingClientRect();
      const desired = rect.top + window.scrollY - payload.offset - payload.extraOffset;
      return desired < 0 ? 0 : desired;
    },
    { offset, extraOffset },
  );
  await page.evaluate((value) => window.scrollTo(0, value), targetY);
};

const capturePageSections = async (page: Page, testInfo: TestInfo, pageId: string) => {
  const headings = getActiveMain(page).locator("h2, h3, h4");
  const count = await headings.count();
  if (count === 0) return;

  const headingData: Array<{
    text: string;
    locator: ReturnType<Page["locator"]>;
  }> = [];
  for (let index = 0; index < count; index += 1) {
    const locator = headings.nth(index);
    const text = (await locator.innerText()).trim();
    if (!text) continue;
    headingData.push({ text, locator });
  }

  const slugs = headingData.map((entry) => sanitizeSegment(entry.text));
  const orderMap = await registerScreenshotSections(pageId, slugs);

  for (let index = 0; index < headingData.length; index += 1) {
    const entry = headingData[index];
    const slug = sanitizeSegment(entry.text);
    const order = orderMap.get(slug) ?? index + 1;
    await scrollHeadingIntoView(page, entry.locator);
    await captureScreenshot(page, testInfo, `${pageId}/sections/${String(order).padStart(2, "0")}-${slug}.png`);
  }
};

const clickVisibleDocsToggle = (page: Page, controlId: string) =>
  page.evaluate((id) => {
    const visibleButton = Array.from(
      document.querySelectorAll<HTMLButtonElement>(`button[aria-controls="${id}"]`),
    ).find((candidate) => {
      const rect = candidate.getBoundingClientRect();
      const style = getComputedStyle(candidate);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    });
    visibleButton?.click();
  }, controlId);

const captureDocsSections = async (page: Page, testInfo: TestInfo) => {
  const sections = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-controls^="docs-section-"]'))
      .filter((button) => {
        const rect = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      })
      .map((button) => ({
        controlId: button.getAttribute("aria-controls") ?? "",
        label: button.innerText.split("\n")[0]?.trim() ?? "",
      }))
      .filter((section) => section.controlId.length > 0 && section.label.length > 0),
  );
  if (sections.length === 0) return;
  const slugs = sections.map((section) => sanitizeSegment(section.label));
  const orderMap = await registerScreenshotSections("docs", slugs);
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index];
    const button = getActiveSlot(page).locator(`button[aria-controls="${section.controlId}"]`).first();
    const sectionId = section.controlId.replace(/^docs-section-/, "");
    const card = getActiveSlot(page).getByTestId(`docs-card-${sectionId}`).first();
    const getVisibleButtonExpandedState = () =>
      page.evaluate((visibleControlId) => {
        const visibleButton = Array.from(
          document.querySelectorAll<HTMLButtonElement>(`button[aria-controls="${visibleControlId}"]`),
        ).find((candidate) => {
          const rect = candidate.getBoundingClientRect();
          const style = getComputedStyle(candidate);
          return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
        });
        return visibleButton?.getAttribute("aria-expanded") ?? null;
      }, section.controlId);
    const slug = sanitizeSegment(section.label);
    const order = orderMap.get(slug) ?? index + 1;
    await scrollHeadingIntoView(page, button);
    // The contents list starts open; every chapter starts closed and is closed again after its capture.
    const startedOpen = (await getVisibleButtonExpandedState()) === "true";
    if (!startedOpen) await clickVisibleDocsToggle(page, section.controlId);
    await expect.poll(getVisibleButtonExpandedState).toBe("true");
    await waitForStableRender(page);
    await scrollHeadingIntoView(page, button);
    await captureFramedScreenshot(
      page,
      testInfo,
      `docs/sections/${String(order).padStart(2, "0")}-${slug}.png`,
      "docs-section",
      {
        locator: card,
      },
    );
    if (startedOpen) continue;
    await clickVisibleDocsToggle(page, section.controlId);
    await expect.poll(getVisibleButtonExpandedState).toBe("false");
    await waitForStableRender(page);
  }
};

// Derive a stable section slug from a config toggle's data-testid. On a C64U the page
// renders the menu hierarchy: menu pages (`config-menu-page-*`), the specialized Audio
// Mixer page (`config-category-*`), and the Advanced (REST-only) fallback. On a device
// with no captured menu it is the REST-category toggles (`config-category-*`).
const configToggleSlug = (testId: string): string =>
  sanitizeSegment(
    testId
      .replace(/^config-menu-page-/, "")
      .replace(/^config-category-/, "")
      .replace(/^config-unrouted-toggle-/, ""),
  );

const captureConfigSections = async (page: Page, testInfo: TestInfo) => {
  const toggles = getActiveMain(page).locator(
    '[data-testid^="config-menu-page-"], [data-testid^="config-category-"], [data-testid^="config-unrouted-toggle-"]',
  );
  const count = await toggles.count();
  if (count === 0) return;
  const labels: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const slug = configToggleSlug((await toggles.nth(index).getAttribute("data-testid")) ?? "");
    if (slug) labels.push(slug);
  }
  const orderMap = await registerScreenshotSections("config", labels);
  for (let index = 0; index < count; index += 1) {
    const toggle = toggles.nth(index);
    const slug = configToggleSlug((await toggle.getAttribute("data-testid")) ?? "");
    if (!slug) continue;
    const order = orderMap.get(slug) ?? index + 1;
    const wasOpen = (await toggle.getAttribute("aria-expanded")) === "true";
    await scrollHeadingIntoView(page, toggle);
    if (!wasOpen) await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await waitForStableRender(page);
    await scrollHeadingIntoView(page, toggle);
    await captureScreenshot(page, testInfo, `config/sections/${String(order).padStart(2, "0")}-${slug}.png`);
    if (!wasOpen) {
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await waitForStableRender(page);
    }
  }
};

const captureLabeledSections = async (page: Page, testInfo: TestInfo, pageId: string) => {
  const sections = getActiveMain(page).locator("[data-section-label]");
  const count = await sections.count();
  if (count === 0) return;
  const labels: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const label = (await sections.nth(index).getAttribute("data-section-label"))?.trim() ?? "";
    if (label) labels.push(sanitizeSegment(label));
  }
  const orderMap = await registerScreenshotSections(pageId, labels);
  for (let index = 0; index < count; index += 1) {
    const section = sections.nth(index);
    const label = (await section.getAttribute("data-section-label"))?.trim() ?? "";
    if (!label) continue;
    const slug = sanitizeSegment(label);
    const order = orderMap.get(slug) ?? index + 1;
    const sectionId = await section.getAttribute("data-section-id");
    const toggle = section.locator("button[aria-expanded]").first();
    const openedForCapture =
      pageId === "play" &&
      (sectionId === "playlist" || sectionId === "playback-settings") &&
      (await toggle.getAttribute("aria-expanded")) !== "true";
    if (openedForCapture) {
      await scrollHeadingIntoView(page, section);
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await waitForStableRender(page);
    }
    await scrollHeadingIntoView(page, section);
    await captureScreenshot(page, testInfo, `${pageId}/sections/${String(order).padStart(2, "0")}-${slug}.png`);
    if (openedForCapture) {
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await waitForStableRender(page);
    }
  }
};

/**
 * Opens every closed Home card in DOM order, so the sections captured below reflect the
 * whole page rather than whatever happened to already be open by default. Each click is
 * followed by the page's own stability wait, not a fixed guess at the reveal's duration -
 * `waitForStableRender` already accounts for the animation itself (see its own comment on
 * why a click needs a frame before that check means anything).
 */
const openAllHomeSections = async (page: Page) => {
  const toggles = await page.locator('[data-testid^="home-section-toggle-"]').all();
  for (const toggle of toggles) {
    if ((await toggle.getAttribute("aria-expanded")) === "true") continue;
    await toggle.scrollIntoViewIfNeeded();
    await toggle.click();
    await waitForStableRender(page);
  }
};

const captureHomeSections = async (page: Page, testInfo: TestInfo) => {
  await openAllHomeSections(page);
  await waitForStableRender(page);
  const layout = await page.evaluate(() => {
    const activeSlot = document.querySelector('[data-slot-active="true"]');
    const activeMain =
      activeSlot?.querySelector('[data-page-scroll-container="true"]') ?? activeSlot?.querySelector("main");
    const slotElement = activeSlot instanceof HTMLElement ? activeSlot : null;
    const scrollElement = activeMain instanceof HTMLElement ? activeMain : slotElement;
    const scrollRect = scrollElement?.getBoundingClientRect() ?? null;
    const sections = Array.from(activeMain?.querySelectorAll("[data-section-label]") ?? [])
      .map((node) => {
        const label = node.getAttribute("data-section-label")?.trim() ?? "";
        const rect = node.getBoundingClientRect();
        return {
          label,
          top: scrollRect ? rect.top - scrollRect.top + scrollElement!.scrollTop : rect.top + window.scrollY,
          bottom: scrollRect ? rect.bottom - scrollRect.top + scrollElement!.scrollTop : rect.bottom + window.scrollY,
        };
      })
      .filter((section) => section.label.length > 0 && section.bottom > section.top);

    const rootStyle = getComputedStyle(document.documentElement);
    const main = activeMain;
    const mainStyle = main ? getComputedStyle(main) : null;
    const appBarHeight = Number.parseFloat(rootStyle.getPropertyValue("--app-bar-height")) || 0;
    const bottomInset = Number.parseFloat(mainStyle?.paddingBottom ?? "0") || 0;
    const viewportHeight = scrollElement?.clientHeight ?? window.innerHeight;
    const maxScroll = scrollElement ? Math.max(0, scrollElement.scrollHeight - scrollElement.clientHeight) : 0;

    return {
      sections,
      viewportHeight,
      topInset: appBarHeight,
      bottomInset,
      maxScroll,
    };
  });

  const slices = planHomeScreenshotSlices({
    sections: layout.sections.map((section) => ({
      slug: sanitizeSegment(section.label),
      top: section.top,
      bottom: section.bottom,
    })),
    viewportHeight: layout.viewportHeight,
    topInset: layout.topInset,
    bottomInset: layout.bottomInset,
    maxScroll: layout.maxScroll,
  });

  // Every slice `planHomeScreenshotSlices` produces is captured, not a curated handful -
  // it already groups small adjacent sections into one image and splits a section taller
  // than the screen into numbered continuations, so walking the full list is what makes
  // this folder cover the whole page rather than whichever sections a fixed shortlist
  // happened to name at the time it was written.
  for (let index = 0; index < slices.length; index += 1) {
    const slice = slices[index];
    const fileName = `${String(index + 1).padStart(2, "0")}-${slice.slug}.png`;
    await page.evaluate((nextScrollTop) => {
      const activeSlot = document.querySelector<HTMLElement>('[data-slot-active="true"]');
      const scrollContainer =
        activeSlot?.querySelector<HTMLElement>('[data-page-scroll-container="true"]') ?? activeSlot ?? null;
      if (scrollContainer) {
        scrollContainer.scrollTop = nextScrollTop;
      }
    }, slice.scrollTop);
    await waitForStableRender(page);
    await captureScreenshot(page, testInfo, `home/sections/${fileName}`);
  }
};

const waitForConnected = async (page: Page) => {
  await expect(page.locator('[data-slot-active="true"]').getByTestId("unified-health-badge")).toHaveAttribute(
    "data-connectivity-state",
    "Online",
    {
      timeout: 10000,
    },
  );

  await page
    .waitForFunction(
      () => Boolean((window as Window & { __c64uTracing?: { seedTraces?: unknown } }).__c64uTracing?.seedTraces),
      undefined,
      { timeout: 3000 },
    )
    .catch(() => null);
  await page.evaluate(() =>
    (window as Window & { __c64uSeedVerifiedIdentity?: () => Promise<void> }).__c64uSeedVerifiedIdentity?.(),
  );
  await seedBadgeHealthTraceState(page, { health: "Healthy", problemCount: 0 });
  await expect(page.locator('[data-slot-active="true"]').getByTestId("unified-health-badge")).toHaveAttribute(
    "data-health-state",
    "Healthy",
    { timeout: 5000 },
  );
};

// Several Home cards (Audio, Lighting, Streams, Printers, Config actions) are collapsible
// and closed by default, so their contents are not in the DOM until each section is
// opened. `scope` is the page or the currently active panel's <main>, matching whichever
// the caller is already scoping its other lookups to.
const openHomeSection = async (scope: Page | Locator, id: string) => {
  const toggle = scope.getByTestId(`home-section-toggle-${id}`);
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.scrollIntoViewIfNeeded();
    await toggle.click();
  }
};

const waitForTraceSeedBridge = async (page: Page) => {
  await page
    .waitForFunction(
      () => Boolean((window as Window & { __c64uTracing?: { seedTraces?: unknown } }).__c64uTracing?.seedTraces),
      undefined,
      { timeout: 3000 },
    )
    .catch(() => null);
};

const getActiveHealthBadge = (page: Page) =>
  page.locator('[data-slot-active="true"]').getByTestId("unified-health-badge");

const waitForDemoBadge = async (page: Page) => {
  await expect(getActiveHealthBadge(page)).toHaveAttribute("data-connectivity-state", "Demo", { timeout: 10000 });
};

const getActiveSlot = (page: Page) => page.locator('[data-slot-active="true"]');

const getActiveMain = (page: Page) => getActiveSlot(page).locator("main");

const installSavedDeviceScreenshotState = async (page: Page, baseUrlArg: string, includeDiskReference = false) => {
  await page.addInitScript(
    ({ baseUrlArg: targetBaseUrl, includeDiskReference: withDiskReference }) => {
      const baseUrl = new URL(targetBaseUrl);
      const resolvedHost = baseUrl.hostname;
      const resolvedPort = Number(baseUrl.port || "80");
      const buildPendingProbeState = () => ({
        state: "PENDING",
        outcome: null,
        startedAt: null,
        endedAt: null,
        durationMs: null,
        reason: null,
      });
      const buildIdleSavedDeviceHealthSnapshot = () => ({
        running: false,
        latestResult: null,
        liveProbes: null,
        probeStates: {
          REST: buildPendingProbeState(),
          FTP: buildPendingProbeState(),
          TELNET: buildPendingProbeState(),
          CONFIG: buildPendingProbeState(),
          RASTER: buildPendingProbeState(),
          JIFFY: buildPendingProbeState(),
        },
        lastStartedAt: null,
        lastCompletedAt: null,
        error: null,
      });

      localStorage.setItem(
        "c64u_saved_devices:v1",
        JSON.stringify({
          version: 1,
          selectedDeviceId: "device-c64u-primary",
          devices: [
            {
              id: "device-c64u-primary",
              name: "",
              nameSource: "auto",
              host: resolvedHost,
              httpPort: resolvedPort,
              ftpPort: 21,
              telnetPort: 23,
              lastKnownProduct: "C64U",
              lastKnownHostname: "c64u-primary",
              lastKnownUniqueId: "UID-C64U-1",
              lastSuccessfulConnectionAt: "2026-04-10T12:00:00.000Z",
              lastUsedAt: "2026-04-10T12:00:00.000Z",
              hasPassword: false,
            },
            {
              id: "device-c64u-secondary",
              name: "",
              nameSource: "auto",
              host: resolvedHost,
              httpPort: resolvedPort,
              ftpPort: 2021,
              telnetPort: 2323,
              lastKnownProduct: "C64U",
              lastKnownHostname: "c64u-secondary",
              lastKnownUniqueId: "UID-C64U-2",
              lastSuccessfulConnectionAt: "2026-04-10T11:55:00.000Z",
              lastUsedAt: null,
              hasPassword: false,
            },
            {
              id: "device-c64u-custom",
              name: "C64U FE",
              nameSource: "custom",
              host: resolvedHost,
              httpPort: resolvedPort,
              ftpPort: 2121,
              telnetPort: 2324,
              lastKnownProduct: "C64U",
              lastKnownHostname: "studio-c64",
              lastKnownUniqueId: "UID-C64U-1",
              lastSuccessfulConnectionAt: "2026-04-10T11:50:00.000Z",
              lastUsedAt: null,
              hasPassword: false,
            },
          ],
          summaries: {
            "device-c64u-primary": {
              deviceId: "device-c64u-primary",
              verifiedAt: "2026-04-10T12:00:00.000Z",
              lastHealthState: "Healthy",
              lastConnectivityState: "Online",
              lastProbeSucceededAt: "2026-04-10T12:00:00.000Z",
              lastProbeFailedAt: null,
              lastVerifiedProduct: "C64U",
              lastVerifiedHostname: "c64u-primary",
              lastVerifiedUniqueId: "UID-C64U-1",
            },
            "device-c64u-secondary": {
              deviceId: "device-c64u-secondary",
              verifiedAt: "2026-04-10T11:55:00.000Z",
              lastHealthState: "Healthy",
              lastConnectivityState: "Online",
              lastProbeSucceededAt: "2026-04-10T11:55:00.000Z",
              lastProbeFailedAt: null,
              lastVerifiedProduct: "C64U",
              lastVerifiedHostname: "c64u-secondary",
              lastVerifiedUniqueId: "UID-C64U-2",
            },
            "device-c64u-custom": {
              deviceId: "device-c64u-custom",
              verifiedAt: "2026-04-10T11:50:00.000Z",
              lastHealthState: "Healthy",
              lastConnectivityState: "Online",
              lastProbeSucceededAt: "2026-04-10T11:50:00.000Z",
              lastProbeFailedAt: null,
              lastVerifiedProduct: "C64U",
              lastVerifiedHostname: "studio-c64",
              lastVerifiedUniqueId: "UID-C64U-1",
            },
          },
          summaryLru: ["device-c64u-primary", "device-c64u-secondary", "device-c64u-custom"],
        }),
      );

      const preseededSavedDeviceHealth = {
        cycle: {
          running: false,
          lastStartedAt: null,
          lastCompletedAt: null,
        },
        byDeviceId: {
          "device-c64u-primary": buildIdleSavedDeviceHealthSnapshot(),
          "device-c64u-secondary": buildIdleSavedDeviceHealthSnapshot(),
          "device-c64u-custom": buildIdleSavedDeviceHealthSnapshot(),
        },
      };

      window.__c64uDiagnosticsTestBridge = {
        ...window.__c64uDiagnosticsTestBridge,
        getSavedDeviceHealthSnapshot: () => preseededSavedDeviceHealth,
      };

      if (withDiskReference) {
        localStorage.setItem(
          "c64u_disk_library:screenshot-seed",
          JSON.stringify({
            disks: [
              {
                id: "disk-seeded-1",
                name: "Demo Disk",
                origin: {
                  sourceKind: "ultimate",
                  originDeviceId: "device-c64u-primary",
                  originDeviceUniqueId: "UID-C64U-1",
                  originPath: "/disks/demo.d64",
                },
              },
            ],
          }),
        );
      }
    },
    { baseUrlArg, includeDiskReference },
  );
};

const seedDiagnosticsLogsForDeviceFiltering = async (page: Page) => {
  await page.evaluate(
    (seedLogs) => {
      return new Promise<void>((resolve) => {
        const handler = () => {
          window.clearTimeout(timeout);
          window.removeEventListener("c64u-logs-updated", handler);
          setTimeout(resolve, 50);
        };
        const timeout = window.setTimeout(() => {
          window.removeEventListener("c64u-logs-updated", handler);
          resolve();
        }, 250);
        window.addEventListener("c64u-logs-updated", handler);
        localStorage.setItem("c64u_app_logs", JSON.stringify(seedLogs));
        window.dispatchEvent(new CustomEvent("c64u-logs-updated"));
      });
    },
    [
      {
        id: "log-device-primary",
        level: "info",
        message: "Primary C64U log",
        timestamp: "2024-03-20T12:21:00.000Z",
        device: {
          savedDeviceId: "device-c64u-primary",
          savedDeviceNameSnapshot: "C64U",
          savedDeviceHostSnapshot: "c64u-primary",
          verifiedUniqueId: "UID-C64U-1",
          verifiedHostname: "c64u-primary",
          verifiedProduct: "C64U",
        },
      },
      {
        id: "log-device-secondary",
        level: "warn",
        message: "Secondary rack drift detected",
        timestamp: "2024-03-20T12:22:00.000Z",
        device: {
          savedDeviceId: "device-c64u-secondary",
          savedDeviceNameSnapshot: "c64u-secondary",
          savedDeviceHostSnapshot: "c64u-secondary",
          verifiedUniqueId: "UID-C64U-2",
          verifiedHostname: "c64u-secondary",
          verifiedProduct: "C64U",
        },
      },
      {
        id: "log-device-custom",
        level: "error",
        message: "Custom lab import failed",
        timestamp: "2024-03-20T12:23:00.000Z",
        device: {
          savedDeviceId: "device-c64u-custom",
          savedDeviceNameSnapshot: "C64U FE",
          savedDeviceHostSnapshot: "studio-c64",
          verifiedUniqueId: "UID-C64U-1",
          verifiedHostname: "studio-c64",
          verifiedProduct: "C64U",
        },
      },
      {
        id: "log-device-legacy",
        level: "info",
        message: "Legacy unattributed log",
        timestamp: "2024-03-20T12:24:00.000Z",
      },
    ],
  );
};

test.describe("App screenshots", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;
  let ftpServers: Awaited<ReturnType<typeof startFtpTestServers>>;

  test.use({ locale: "en-US", timezoneId: "UTC" });

  test.beforeAll(async () => {
    // Use default YAML config (no initial state) to show all categories
    ftpServers = await startFtpTestServers();
    server = await createMockC64Server();
  });

  test.afterAll(async () => {
    await ftpServers.close();
    await server.close();
  });

  test.beforeEach(async ({ page }: { page: Page }, testInfo: TestInfo) => {
    disableTraceAssertions(testInfo, "Visual-only screenshots; trace assertions disabled.");
    await startStrictUiMonitoring(page, testInfo);
    allowVisualOverflow(testInfo, "Swipe runway keeps adjacent pages mounted outside the active viewport.");
    await installFixedClock(page);
    await installInstantLaunchSequence(page);
    await seedFtpConfig(page, {
      host: ftpServers.ftpServer.host,
      port: ftpServers.ftpServer.port,
      bridgeUrl: ftpServers.bridgeServer.baseUrl,
      password: "",
    });
    await seedUiMocks(page, server.baseUrl);
    await installStableStorage(page);
    await page.setViewportSize(DISPLAY_PROFILE_VIEWPORTS.medium.viewport);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  });

  test.afterEach(async ({ page }: { page: Page }, testInfo: TestInfo) => {
    try {
      await saveCoverageFromPage(page, testInfo.title);
      await assertNoUiIssues(page, testInfo);
    } finally {
      await finalizeEvidence(page, testInfo);
    }
  });

  test("capture home screenshots", { tag: "@screenshots" }, async ({ page }: { page: Page }, testInfo: TestInfo) => {
    // Enable the (flag-gated, additive) A/V mirror so the Live View card renders on the Home
    // dashboard overview + as its own section thumbnail — it is a shipped Home feature and must be
    // visible in the Home screenshots, not only in the dedicated Content Explorer captures.
    await page.addInitScript(() => {
      for (const flag of ["audio_mirror_enabled", "video_mirror_enabled"]) {
        localStorage.setItem(`c64u_feature_flag:${flag}`, "1");
        sessionStorage.setItem(`c64u_feature_flag:${flag}`, "1");
      }
    });
    // Override the zero timings from beforeEach so the launch sequence runs at normal speed.
    // addInitScript scripts run in registration order on each goto, so this second registration wins.
    await page.addInitScript(() => {
      (window as Window & { __c64uLaunchSequenceTimings?: object }).__c64uLaunchSequenceTimings = {
        fadeInMs: 300,
        holdMs: 1700,
        fadeOutMs: 250,
      };
    });
    await page.goto("/");
    // Capture boot logo screenshot immediately — launch sequence is still running at this point.
    await captureScreenshot(page, testInfo, "home/00-overview-light.png");
    // Wait for the launch sequence overlay to detach before proceeding with remaining screenshots.
    await page.getByTestId("startup-launch-sequence").waitFor({ state: "detached", timeout: 10000 });
    await waitForConnected(page);
    await expect(page.getByRole("button", { name: "Disks", exact: true })).toBeVisible();
    await page.emulateMedia({
      colorScheme: "dark",
      reducedMotion: "reduce",
    });
    await waitForStableRender(page);
    await captureScreenshot(page, testInfo, "home/01-overview-dark.png");
    await page.emulateMedia({
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    // The connected state, not the host name: below 430px the badge draws neither the host nor the
    // status word, so asserting on its text passed on strings that are in the DOM but not on screen.
    await expect(getActiveHealthBadge(page)).toHaveAttribute("data-connection-state", "REAL_CONNECTED");
    await captureScreenshot(page, testInfo, "home/02-connection-status-popover.png", {
      locator: getActiveHealthBadge(page),
    });
    await captureHomeSections(page, testInfo);
  });

  test(
    "capture remote-input screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      allowWarnings(testInfo, "Remote Input capability probe + relay logging during screenshots.");
      allowVisualOverflow(testInfo, "Remote Input keyboard grid scrolls inside the sheet.");
      // This capture documents the sheet's chrome, not the streams. Game Mode starts
      // whatever Watch and Listen were last left on, and there is no stream source here,
      // so record them as off rather than screenshot a connection error.
      await page.addInitScript(() => {
        localStorage.setItem("c64u_mirror_c64_audio", "0");
        localStorage.setItem("c64u_mirror_c64_video", "0");
      });

      await page.goto("/");
      await waitForConnected(page);

      const sheet = page.getByTestId("remote-input-sheet");
      const keyboard = page.getByTestId("remote-input-type-keyboard");

      await getActiveMain(page).getByTestId("home-machine-inline-openRemoteInput").click();
      await expect(sheet).toBeVisible();
      await page.getByTestId("remote-input-mode-type").click();
      await expect(keyboard).toBeVisible();

      // The three pictures below exist to show how the keyboard differs between display profiles,
      // so each is taken at the profile's own screen size rather than at a size chosen to make the
      // keyboard fit. The compact one used to be 332x680: 680 CSS px is not a height any compact
      // device has, and the picture showed about 250 px of keyboard that its reader's screen could
      // never display at once.
      const typeShots: Array<{ profile: DisplayProfileViewportId; file: string }> = [
        { profile: "compact", file: "home/remote-input/03-keyboard-compact.png" },
        { profile: "medium", file: "home/remote-input/04-keyboard-medium.png" },
        { profile: "expanded", file: "home/remote-input/05-keyboard-expanded.png" },
      ];
      for (const shot of typeShots) {
        const expectedProfile = DISPLAY_PROFILE_VIEWPORTS[shot.profile].expectedProfile;
        try {
          await applyDisplayProfileViewport(page, shot.profile);
          await expect(keyboard).toHaveAttribute("data-profile", expectedProfile, { timeout: 10000 });
          // The keyboard is the subject, and on the shorter profiles it sits below the sheet's own
          // header. Scrolling it to the top of the sheet is what puts it inside the viewport the
          // capture is clipped to.
          await keyboard.scrollIntoViewIfNeeded();
          await captureScreenshot(page, testInfo, shot.file, { locator: sheet });
          console.log(`[remote-input] captured ${shot.file}`);
        } catch (error) {
          if (error instanceof CaptureBudgetError) throw error;
          const actual = await keyboard.getAttribute("data-profile").catch(() => "unknown");
          console.warn(`[remote-input] FAILED ${shot.file} (wanted ${expectedProfile}, got ${actual}):`, error);
        }
      }

      // Refresh joystick + game-mode shots so the header reads "Remote Input".
      //
      // Captured once per manual profile: each manual illustrates the app at one size, and
      // the two manuals do not use the same one. The three keyboard shots above are the
      // exception - they exist to show how the profiles differ, so each keeps the profile
      // it demonstrates.
      for (const profileId of MANUAL_PROFILE_SEQUENCE) {
        try {
          await applyDisplayProfileViewport(page, profileId);
          await page.getByTestId("remote-input-mode-joystick").click();
          await expect(page.getByTestId("remote-input-virtual-joystick")).toBeVisible();
          await captureScreenshot(
            page,
            testInfo,
            profileScreenshotPath("home/remote-input", profileId, "01-joystick.png"),
            { locator: sheet },
          );

          // Game Mode collapses the chrome in one action; the floating handle brings it
          // back, which is the state the manual describes and screenshots.
          await page.getByTestId("remote-input-immersive-toggle").click();
          await page.getByTestId("remote-input-restore-chrome").click();
          await captureScreenshot(
            page,
            testInfo,
            profileScreenshotPath("home/remote-input", profileId, "02-game-mode.png"),
            { locator: sheet },
          );

          await page.getByTestId("remote-input-immersive-toggle").click();
        } catch (error) {
          if (error instanceof CaptureBudgetError) throw error;
          console.warn(`[remote-input] joystick/game-mode capture failed at ${profileId}:`, error);
        }
      }
    },
  );

  /*
   * The search overlay, which the manual describes and had no picture of. Captured with a query
   * typed rather than empty: the empty state is the four promoted tiles, which the Home overview
   * already shows, while a query shows the grouping and which group the best match put first.
   */
  test(
    "capture search overlay screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      for (const profileId of MANUAL_PROFILE_SEQUENCE) {
        await page.goto("/");
        await waitForConnected(page);
        await applyDisplayProfileViewport(page, profileId);
        await page.getByTestId("home-search-field").click();
        const overlay = page.getByTestId("search-overlay");
        await expect(overlay).toBeVisible();
        await page.getByTestId("search-input").fill("radio");
        await expect(page.getByTestId("search-results")).toBeVisible();
        // Settle the debounced tier-2 pass, so the list captured is the one a reader would see.
        await expect(page.getByTestId("search-music-spinner")).toBeHidden();
        await captureScreenshot(page, testInfo, profileScreenshotPath("home/search", profileId, "01-overlay.png"), {
          locator: overlay,
        });
        await page.getByTestId("search-close").click();
        await expect(overlay).toBeHidden();
      }
    },
  );

  test(
    "capture home profile screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      // Enable the A/V mirror so the Live View card appears in the manual's Home overview too.
      await page.addInitScript(() => {
        for (const flag of ["audio_mirror_enabled", "video_mirror_enabled"]) {
          localStorage.setItem(`c64u_feature_flag:${flag}`, "1");
          sessionStorage.setItem(`c64u_feature_flag:${flag}`, "1");
        }
      });
      for (const profileId of DISPLAY_PROFILE_VIEWPORT_SEQUENCE) {
        await page.goto("/");
        await waitForConnected(page);
        await applyDisplayProfileViewport(page, profileId);
        await page.evaluate(() => window.scrollTo(0, 0));
        await captureScreenshot(page, testInfo, profileScreenshotPath("home", profileId, "01-overview.png"), {
          fullPage: true,
        });
      }
    },
  );

  test(
    "capture home interaction screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      const activeMain = getActiveMain(page);
      await page.request.post(`${server.baseUrl}/v1/configs`, {
        data: {
          "SID Addressing": {
            "SID Socket 1 Address": "$D400",
            "SID Socket 2 Address": "Unmapped",
            "UltiSID 1 Address": "$D420",
            "UltiSID 2 Address": "Unmapped",
          },
        },
      });
      await page.goto("/");
      await waitForConnected(page);
      await openHomeSection(activeMain, "streams");
      await expect(activeMain.getByTestId("home-stream-endpoint-display-audio")).toHaveText(/\d+\.\d+\.\d+\.\d+:\d+/);

      await activeMain.getByTestId("home-stream-start-audio").click();
      await scrollAndCapture(
        page,
        testInfo,
        activeMain.getByTestId("home-stream-status"),
        "home/interactions/01-toggle.png",
      );

      await activeMain.getByTestId("home-drive-details-toggle-a").click();
      await activeMain.getByTestId("home-drive-type-a").click();
      await captureScreenshot(page, testInfo, "home/interactions/02-dropdown.png");
      await page.keyboard.press("Escape");

      await activeMain.getByTestId("home-stream-edit-toggle-vic").click();
      const streamInput = activeMain.getByTestId("home-stream-endpoint-vic");
      if (await streamInput.isVisible().catch(() => false)) {
        await streamInput.click();
        await streamInput.fill("239.0.1.90:11000");
        await scrollAndCapture(
          page,
          testInfo,
          activeMain.getByTestId("home-stream-status"),
          "home/interactions/03-input.png",
        );
        await activeMain.getByTestId("home-stream-confirm-vic").click();
      }

      await openHomeSection(activeMain, "audio");
      await expect(activeMain.getByTestId("home-sid-address-socket1")).toHaveText(/\$[0-9A-F]{4}|\$----/);
      await activeMain.getByTestId("home-sid-status").getByRole("button", { name: "Reset" }).click();
      await page.waitForTimeout(250);
      await scrollAndCapture(
        page,
        testInfo,
        activeMain.getByTestId("home-sid-status"),
        "home/sid/01-reset-post-silence.png",
      );
    },
  );

  test(
    "capture home RAM snapshot dialog screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      const seedHomeDialogSnapshots = async (variant: "default" | "snapshot-manager") => {
        await page.evaluate((mode) => {
          const HEADER_SIZE = 28;
          const buildSnap = (typeCode: number, ts: number): string => {
            const displayRanges =
              typeCode === 0
                ? ["$0000\u2013$00FF", "$0200\u2013$FFFF"]
                : typeCode === 1
                  ? ["$002B\u2013$0038", "$0801\u2013STREND"]
                  : typeCode === 2
                    ? ["VICBANK", "$D000\u2013$D02E", "$D800\u2013$DBFF", "$DD00\u2013$DD0F"]
                    : ["$0400\u2013$07E7", "$2000\u2013$20FF"];
            const snapType =
              typeCode === 0 ? "program" : typeCode === 1 ? "basic" : typeCode === 2 ? "screen" : "custom";
            const meta = JSON.stringify({
              snapshot_type: snapType,
              display_ranges: displayRanges,
              created_at: "2026-01-10 09:00:00",
            });
            const metaBytes = new TextEncoder().encode(meta);
            const total = HEADER_SIZE + metaBytes.length;
            const buf = new Uint8Array(total);
            const view = new DataView(buf.buffer);
            new TextEncoder().encode("C64SNAP\0").forEach((b: number, i: number) => {
              buf[i] = b;
            });
            view.setUint16(8, 1, true);
            view.setUint16(10, typeCode, true);
            view.setUint32(12, ts, true);
            view.setUint16(16, 0, true);
            view.setUint16(18, 0, true);
            view.setUint32(20, HEADER_SIZE, true);
            view.setUint32(24, metaBytes.length, true);
            buf.set(metaBytes, HEADER_SIZE);
            let binary = "";
            for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i]);
            return btoa(binary);
          };
          const snapshots =
            mode === "snapshot-manager"
              ? [
                  {
                    id: "snap-1",
                    filename: "c64-program-20260110-090000.c64snap",
                    bytesBase64: buildSnap(0, 1736499600),
                    createdAt: "2026-01-10T09:00:00.000Z",
                    snapshotType: "program",
                    metadata: {
                      snapshot_type: "program",
                      display_ranges: ["$0000\u2013$00FF", "$0200\u2013$FFFF"],
                      created_at: "2026-01-10 09:00:00",
                      label: "JupiterLander.crt",
                    },
                  },
                  {
                    id: "snap-2",
                    filename: "c64-basic-20260110-080000.c64snap",
                    bytesBase64: buildSnap(1, 1736496000),
                    createdAt: "2026-01-10T08:00:00.000Z",
                    snapshotType: "basic",
                    metadata: {
                      snapshot_type: "basic",
                      display_ranges: ["$002B\u2013$0038", "$0801\u2013STREND"],
                      created_at: "2026-01-10 08:00:00",
                    },
                  },
                  {
                    id: "snap-3",
                    filename: "c64-screen-20260110-070000.c64snap",
                    bytesBase64: buildSnap(2, 1736492400),
                    createdAt: "2026-01-10T07:00:00.000Z",
                    snapshotType: "screen",
                    metadata: {
                      snapshot_type: "screen",
                      display_ranges: ["VICBANK", "$D000\u2013$D02E", "$D800\u2013$DBFF", "$DD00\u2013$DD0F"],
                      created_at: "2026-01-10 07:00:00",
                    },
                  },
                  {
                    id: "snap-4",
                    filename: "c64-custom-20260110-060000.c64snap",
                    bytesBase64: buildSnap(3, 1736488800),
                    createdAt: "2026-01-10T06:00:00.000Z",
                    snapshotType: "custom",
                    metadata: {
                      snapshot_type: "custom",
                      display_ranges: ["$0400\u2013$07E7", "$2000\u2013$20FF"],
                      created_at: "2026-01-10 06:00:00",
                    },
                  },
                ]
              : [
                  {
                    id: "snap-1",
                    filename: "c64-program-20260110-090000.c64snap",
                    bytesBase64: buildSnap(0, 1736499600),
                    createdAt: "2026-01-10T09:00:00.000Z",
                    snapshotType: "program",
                    metadata: {
                      snapshot_type: "program",
                      display_ranges: ["$0000\u2013$00FF", "$0200\u2013$FFFF"],
                      created_at: "2026-01-10 09:00:00",
                      label: "JupiterLander.crt",
                    },
                  },
                  {
                    id: "snap-2",
                    filename: "c64-basic-20260110-080000.c64snap",
                    bytesBase64: buildSnap(1, 1736496000),
                    createdAt: "2026-01-10T08:00:00.000Z",
                    snapshotType: "basic",
                    metadata: {
                      snapshot_type: "basic",
                      display_ranges: ["$002B\u2013$0038", "$0801\u2013STREND"],
                      created_at: "2026-01-10 08:00:00",
                    },
                  },
                  {
                    id: "snap-3",
                    filename: "c64-screen-20260110-070000.c64snap",
                    bytesBase64: buildSnap(2, 1736492400),
                    createdAt: "2026-01-10T07:00:00.000Z",
                    snapshotType: "screen",
                    metadata: {
                      snapshot_type: "screen",
                      display_ranges: ["VICBANK", "$D000\u2013$D02E", "$D800\u2013$DBFF", "$DD00\u2013$DD0F"],
                      created_at: "2026-01-10 07:00:00",
                    },
                  },
                ];

          localStorage.setItem(
            "c64u_snapshots:v1",
            JSON.stringify({
              version: 1,
              snapshots,
            }),
          );
          window.dispatchEvent(new CustomEvent("c64u-snapshots-updated", { detail: snapshots }));
        }, variant);
      };

      const activeMain = getActiveMain(page);
      await page.goto("/");
      await waitForConnected(page);
      await seedHomeDialogSnapshots("default");

      // Save RAM dialog
      await activeMain.getByTestId("home-save-ram").click();
      if (
        await page
          .getByTestId("save-ram-dialog")
          .isVisible()
          .catch(() => false)
      ) {
        await captureScreenshot(page, testInfo, "home/dialogs/01-save-ram-dialog.png");
        await page.getByTestId("save-ram-type-custom").click();
        await expect(page.getByTestId("save-ram-custom-form")).toBeVisible();
        await page.getByTestId("save-ram-custom-start").fill("0400");
        await page.getByTestId("save-ram-custom-end").fill("07E7");
        await page.getByTestId("save-ram-custom-add-range").click();
        await page.getByTestId("save-ram-custom-start-1").fill("2000");
        await page.getByTestId("save-ram-custom-end-1").fill("20FF");
        await captureScreenshot(page, testInfo, "home/dialogs/02-save-ram-custom-range.png");
        await page.keyboard.press("Escape");
      }
      // The next step clicks a control on the page behind, which a dialog left open makes inert.
      await expect(page.getByTestId("save-ram-dialog")).toHaveCount(0);

      // Snapshot Manager dialog
      await seedHomeDialogSnapshots("snapshot-manager");
      await activeMain.getByTestId("home-load-ram").click();
      if (
        await page
          .getByTestId("snapshot-manager-dialog")
          .isVisible()
          .catch(() => false)
      ) {
        await expect(page.getByTestId("snapshot-row")).toHaveCount(4);
        await captureScreenshot(page, testInfo, "home/dialogs/03-snapshot-manager.png");
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("snapshot-manager-dialog")).not.toBeVisible();
      }

      // Restore confirmation dialog
      await seedHomeDialogSnapshots("default");
      await page.reload();
      await waitForConnected(page);
      await getActiveMain(page).getByTestId("home-load-ram").click();
      if (
        await page
          .getByTestId("snapshot-manager-dialog")
          .isVisible()
          .catch(() => false)
      ) {
        await page.getByTestId("snapshot-row").first().click();
        if (
          await page
            .getByTestId("restore-snapshot-dialog")
            .isVisible()
            .catch(() => false)
        ) {
          await captureScreenshot(page, testInfo, "home/dialogs/04-restore-confirmation.png");
          await page.keyboard.press("Escape");
        }
      }
    },
  );

  test(
    "capture lighting studio screenshot",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await seedLightingStudioState(page, {
        activeProfileId: "bundled-connected",
        profiles: [
          {
            id: "studio-neon",
            name: "Neon Orbit",
            savedAt: "2026-01-10T08:30:00.000Z",
            pinned: true,
            surfaces: {
              case: {
                mode: "Fixed Color",
                pattern: "SingleColor",
                color: { kind: "named", value: "Blue" },
                intensity: 22,
                tint: "Pure",
              },
              keyboard: {
                mode: "Fixed Color",
                pattern: "SingleColor",
                color: { kind: "named", value: "Green" },
                intensity: 18,
                tint: "Warm",
              },
            },
          },
        ],
        automation: {
          connectionSentinel: {
            enabled: true,
            mappings: {
              connected: "bundled-connected",
            },
          },
          sourceIdentityMap: {
            enabled: true,
            mappings: {
              disks: "bundled-source-disks",
            },
          },
          circadian: {
            enabled: true,
            locationPreference: {
              useDeviceLocation: false,
              manualCoordinates: null,
              city: "Tokyo",
            },
          },
        },
      });

      await page.goto("/");
      await waitForConnected(page);

      await applyDisplayProfileViewport(page, "medium");
      await openHomeSection(getActiveMain(page), "lighting");
      await getActiveMain(page).getByTestId("home-lighting-studio").click();
      const dialogMedium = page.getByRole("dialog", { name: "Lighting Studio" });
      await expect(dialogMedium).toBeVisible();

      await captureScreenshot(page, testInfo, "home/dialogs/05-lighting-studio-medium.png");

      await page.getByTestId("lighting-profile-studio-neon").click();
      await page.getByTestId("lighting-select-surface-keyboard").click();
      await page.getByTestId("lighting-compose-section").scrollIntoViewIfNeeded();
      await captureScreenshot(page, testInfo, "home/dialogs/06-lighting-studio-compose-medium.png");

      await page.getByTestId("lighting-automation-section").scrollIntoViewIfNeeded();
      await captureScreenshot(page, testInfo, "home/dialogs/07-lighting-studio-automation-medium.png");

      await page.getByTestId("lighting-open-context-lens").click();
      await expect(page.getByRole("dialog", { name: "Context Lens" })).toBeVisible();
      await captureScreenshot(page, testInfo, "home/dialogs/08-lighting-context-lens-medium.png");
    },
  );

  test(
    "capture screen colors screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await page.goto("/");
      await waitForConnected(page);

      // The compact profile, because the sixteen swatches and the three targets are exactly the
      // part of this control that has to survive the smallest screen the app supports.
      await applyDisplayProfileViewport(page, "compact");
      const row = getActiveMain(page).getByTestId("home-video-screen-colors");
      await row.scrollIntoViewIfNeeded();
      await waitForStableRender(page);
      await captureScreenshot(page, testInfo, "home/screen-colors/01-video-card-row.png");

      await row.click();
      await expect(page.getByRole("dialog", { name: "Screen colors" })).toBeVisible();
      await waitForStableRender(page);
      await captureScreenshot(page, testInfo, "home/screen-colors/02-sheet.png");
    },
  );

  test("capture disks screenshots", { tag: "@screenshots" }, async ({ page }: { page: Page }, testInfo: TestInfo) => {
    await installListPreviewLimit(page, 3);
    await page.goto("/disks");
    await expect(page.getByRole("heading", { name: "Disks", level: 1 })).toBeVisible();
    await expect(getActiveMain(page).getByTestId("disk-list")).toContainText("Disk 1.d64");

    await page.evaluate(() => window.scrollTo(0, 0));
    await captureScreenshot(page, testInfo, "disks/01-overview.png");
    await capturePageSections(page, testInfo, "disks");

    const viewAllDialog = await openViewAllIfPresent(page);
    if (viewAllDialog) {
      await captureScreenshot(page, testInfo, "disks/collection/01-view-all.png");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
  });

  test(
    "capture content explorer screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      // The Content Explorer capabilities are additive and flag-gated. Enable the
      // ones we want to document so the New disk button, the Disk Explorer menu
      // action, and the launch-safety Settings section render for the captures
      // below. Registered after the beforeEach seeds, so this override wins.
      await page.addInitScript(() => {
        for (const flag of [
          "new_disk_enabled",
          "disk_explorer_enabled",
          "in_image_search_enabled",
          "launch_safety_enabled",
        ]) {
          localStorage.setItem(`c64u_feature_flag:${flag}`, "1");
          sessionStorage.setItem(`c64u_feature_flag:${flag}`, "1");
        }
      });
      await installListPreviewLimit(page, 3);

      // --- New disk dialog: create a formatted blank image on the device ---
      await page.goto("/disks");
      await expect(page.getByRole("heading", { name: "Disks", level: 1 })).toBeVisible();
      await expect(getActiveMain(page).getByTestId("disk-list")).toContainText("Disk 1.d64");

      await getActiveMain(page).getByTestId("new-disk-open").click();
      const newDiskDialog = page.getByRole("dialog");
      await expect(newDiskDialog.getByTestId("new-disk-name")).toBeVisible();
      await newDiskDialog.getByTestId("new-disk-name").fill("bubble-bobble.d64");
      await newDiskDialog.getByTestId("new-disk-label").fill("BUBBLE BOBBLE");
      await newDiskDialog.getByTestId("new-disk-folder").fill("/USB0");
      await expect(newDiskDialog.getByTestId("new-disk-create")).toBeEnabled();
      await captureScreenshot(page, testInfo, "disks/content-explorer/01-new-disk.png", {
        locator: newDiskDialog,
      });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      // --- Disk Explorer: look inside an image and Run/Load/Mount a single
      //     program. Best-effort — the mock disk may not carry a parseable
      //     directory, so we only capture when the entry list renders. ---
      const rowMenu = getActiveMain(page).getByRole("button", { name: "Item actions" }).first();
      if (await rowMenu.isVisible().catch(() => false)) {
        // Anchored to the trigger: with the trigger near the fold, the popup opened outside the
        // viewport and its items could be resolved but not clicked.
        await rowMenu.scrollIntoViewIfNeeded();
        await rowMenu.click();
        const explorerItem = page.getByRole("menuitem", { name: /Open \(Disk Explorer\)/ });
        if (await explorerItem.isVisible().catch(() => false)) {
          // The popup can open with its items below the fold on the shortest viewport, where a
          // click resolves the element but never lands.
          await explorerItem.scrollIntoViewIfNeeded();
          await explorerItem.click();
          const explorerDialog = page.getByRole("dialog");
          const listRendered = await explorerDialog
            .getByTestId("disk-contents-list")
            .waitFor({ state: "visible", timeout: 6000 })
            .then(() => true)
            .catch(() => false);
          if (listRendered) {
            await captureScreenshot(page, testInfo, "disks/content-explorer/02-disk-contents.png", {
              locator: explorerDialog,
            });
          }
        }
        await page.keyboard.press("Escape");
      }

      // --- Settings: launch safety + in-image search (Play and disk card) ---
      await page.goto("/settings");
      const bootMenuAnswer = getActiveMain(page).getByTestId("settings-boot-menu-answer");
      await expect(bootMenuAnswer).toBeVisible();
      // The launch-safety controls live in their own bordered block inside the Play and disk
      // chapter. Shooting that block rather than the whole chapter keeps the image about
      // launch safety, which is what the manual section around it is explaining.
      const playAndDiskCard = getActiveMain(page).getByTestId("settings-launch-safety");
      await playAndDiskCard.scrollIntoViewIfNeeded();
      await captureScreenshot(page, testInfo, "settings/content-explorer/01-launch-safety.png", {
        locator: playAndDiskCard,
      });
    },
  );

  test(
    "capture A/V mirror Live View screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      allowWarnings(testInfo, "A/V mirror stream start + stub WebSocket during screenshots.");

      // Enable the mirror flags and install a browser-side stub so the app receives a
      // real (synthetic) VIC video stream: colour-bar frames in the app's own packet
      // format flow through the genuine WebSocketStreamReceiver → VideoMirrorController →
      // decoder → canvas, so these shots show the actual rendered pipeline, not a mock UI.
      await page.addInitScript(() => {
        for (const flag of ["audio_mirror_enabled", "video_mirror_enabled"]) {
          localStorage.setItem(`c64u_feature_flag:${flag}`, "1");
          sessionStorage.setItem(`c64u_feature_flag:${flag}`, "1");
        }
        const RealWebSocket = window.WebSocket;
        const HDR = 12;
        const BYTES_PER_LINE = 192;
        const LINES_PER_PKT = 4;
        const WIDTH = 384;
        const HEIGHT = 272;
        const packets: ArrayBuffer[] = [];
        const total = HEIGHT / LINES_PER_PKT;
        for (let i = 0; i < total; i++) {
          const line = i * LINES_PER_PKT;
          const buf = new ArrayBuffer(HDR + LINES_PER_PKT * BYTES_PER_LINE);
          const dv = new DataView(buf);
          const u8 = new Uint8Array(buf);
          dv.setUint16(0, i, true); // seq
          dv.setUint16(4, (line & 0x7fff) | (i === total - 1 ? 0x8000 : 0), true); // line + last-line
          dv.setUint16(6, WIDTH, true); // width
          u8[8] = LINES_PER_PKT;
          u8[9] = 4; // bpp
          for (let k = 0; k < LINES_PER_PKT; k++) {
            const color = Math.floor((line + k) / (HEIGHT / 16)) & 0x0f; // 16 colour bars
            u8.fill(color | (color << 4), HDR + k * BYTES_PER_LINE, HDR + (k + 1) * BYTES_PER_LINE);
          }
          packets.push(buf);
        }
        class StubStreamWebSocket {
          url: string;
          binaryType = "blob";
          readyState = 0;
          onopen: ((e?: unknown) => void) | null = null;
          onmessage: ((e: { data: unknown }) => void) | null = null;
          onclose: ((e?: unknown) => void) | null = null;
          onerror: ((e?: unknown) => void) | null = null;
          private closed = false;
          constructor(url: string) {
            this.url = String(url);
            if (!this.url.includes("/streams/")) return new RealWebSocket(url) as unknown as StubStreamWebSocket;
            const isVideo = this.url.endsWith("/streams/video");
            setTimeout(() => {
              this.readyState = 1;
              this.onopen?.({});
              if (!isVideo) return;
              let n = 0;
              const tick = () => {
                if (this.closed || n > 1500) return; // ~50s of frames covers the whole capture
                for (const p of packets) this.onmessage?.({ data: p.slice(0) });
                n += 1;
                setTimeout(tick, 33);
              };
              tick();
            }, 15);
          }
          // The bridge confirms the sender whose packets it passes on, and the app plays nothing before that.
          send(text: string) {
            this.onmessage?.({ data: JSON.stringify({ source: JSON.parse(text).source }) });
          }
          close() {
            this.closed = true;
            this.readyState = 3;
            this.onclose?.({});
          }
        }
        window.WebSocket = StubStreamWebSocket as unknown as typeof WebSocket;
      });

      await page.goto("/");
      await waitForConnected(page);
      // Every picture this test takes is embedded in the manuals, and each manual is
      // illustrated at one profile: compact (320x426 CSS px) for C64U Remote, medium
      // (393x727) for C64 Commander. The captures below that the manuals embed are
      // therefore taken once per profile, each bounded by its own screen. This first
      // viewport is the starting point; the loops set their own.
      await applyDisplayProfileViewport(page, "compact");

      const liveView = getActiveMain(page).getByTestId("live-view-card");
      await expect(liveView).toBeVisible();
      await liveView.scrollIntoViewIfNeeded();
      // Live View is closed on a first visit; its controls live in the body.
      await openAllCards(liveView);
      await liveView.getByTestId("av-video-toggle").click();
      // Wait until decoded frames are flowing (the fps badge only shows once they are).
      await expect(liveView.getByTestId("av-mirror-fps")).toBeVisible({ timeout: 8000 });
      // One rendition per manual profile; each manual embeds only its own.
      for (const profileId of MANUAL_PROFILE_SEQUENCE) {
        await applyDisplayProfileViewport(page, profileId);
        await captureScreenshot(
          page,
          testInfo,
          profileScreenshotPath("home/content-explorer", profileId, "01-live-view.png"),
          { locator: liveView },
        );
      }

      // The picture full screen.
      await liveView.getByTestId("live-view-full-screen-open").click();
      const fullScreen = page.getByTestId("live-view-full-screen");
      await page.waitForTimeout(400);
      await captureScreenshot(page, testInfo, "home/content-explorer/02-live-view-expanded.png", {
        locator: fullScreen,
      });
      await page.getByTestId("live-view-full-screen-close").click();
      await expect(fullScreen).toBeHidden();

      // Remote Input immersive mirror: the zoomable screen with the view-lock controls.
      // A sheet is bounded by the viewport, so each capture below shows the whole sheet
      // that profile's screen would show. The three pictures are taken at both manual
      // profiles, so there are six: the compact ones show what a 320x426 screen fits, the
      // medium ones what a 393x727 screen fits.
      await applyDisplayProfileViewport(page, "compact");
      // One card is open at a time on this profile, and the step above opened Live View — which
      // closed Quick actions, where Remote Input lives.
      await openAllCards(getActiveMain(page).getByTestId("home-quick-actions"));
      await getActiveMain(page).getByTestId("home-machine-inline-openRemoteInput").click();
      const sheet = page.getByTestId("remote-input-sheet");
      await expect(sheet).toBeVisible();
      const immersiveMirror = sheet.getByTestId("av-mirror-immersive");
      if (await immersiveMirror.isVisible().catch(() => false)) {
        // On the compact profile the picture is a thin strip without its zoom controls, so the controls
        // are exercised at the medium profile.
        await applyDisplayProfileViewport(page, "medium");
        await expect(immersiveMirror.getByTestId("av-mirror-immersive-controls")).toBeVisible({ timeout: 8000 });
        // Zoom in so the picture is magnified and the corner minimap (with its draggable
        // viewport rectangle) is on screen — the CTAs the manual/README describe.
        await immersiveMirror.getByTestId("av-immersive-zoom-in").click();
        await immersiveMirror.getByTestId("av-immersive-zoom-in").click();
        await expect(immersiveMirror.getByTestId("av-mirror-minimap")).toBeVisible({ timeout: 4000 });
        // One rendition per manual profile; each manual embeds only its own.
        for (const profileId of MANUAL_PROFILE_SEQUENCE) {
          await applyDisplayProfileViewport(page, profileId);
          await captureScreenshot(
            page,
            testInfo,
            profileScreenshotPath("home/remote-input", profileId, "06-av-mirror-immersive.png"),
            { locator: sheet },
          );
        }
        // The zoom and fit controls hide themselves after an idle period, and the captures above
        // take longer than that. A pointer on the picture is what brings them back, which is what
        // a reader does too.
        await immersiveMirror.hover();
        const fitControl = immersiveMirror.getByTestId("av-immersive-fit");
        await expect(fitControl).toBeVisible();
        // Forced, with the two things a forced click skips checked here instead: it is visible,
        // and it is the topmost element at its own centre. The control re-renders on its own
        // auto-hide timer, so Playwright's stability wait never settles on it.
        expect(
          await fitControl.evaluate((element) => {
            const box = element.getBoundingClientRect();
            const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return Boolean(top && element.contains(top));
          }),
        ).toBe(true);
        await fitControl.click({ force: true });

        // Game Mode, driven by key: the on-screen controls step aside so the picture has
        // the whole sheet. This state cannot be shown without a live picture to give the
        // space to — GM-6 keeps the controls up otherwise.
        await page.getByTestId("remote-input-immersive-toggle").click();
        // Pressed AT the sheet: a key sent to the body once the chrome has gone would be a
        // tab jump that navigates away instead of a joystick relay.
        await sheet.press("2");
        await expect(page.getByTestId("remote-input-virtual-joystick")).toHaveCount(0, { timeout: 8000 });
        await expect(page.getByTestId("remote-input-restore-chrome")).toBeVisible({ timeout: 10000 });
        // One rendition per manual profile; each manual embeds only its own.
        for (const profileId of MANUAL_PROFILE_SEQUENCE) {
          await applyDisplayProfileViewport(page, profileId);
          await captureScreenshot(
            page,
            testInfo,
            profileScreenshotPath("home/remote-input", profileId, "07-game-mode-keys.png"),
            { locator: sheet },
          );
        }

        // The same state with the handset turned a quarter clockwise. The app stays
        // portrait and counter-rotates only the picture, so the capture is turned back by
        // the same amount — which puts the reader where the player holding it is.
        await page.getByTestId("remote-input-restore-chrome").click();
        await page.getByTestId("remote-input-rotation-90").click();
        await expect(immersiveMirror).toHaveAttribute("data-rotation", "90");
        await sheet.press("2");
        await expect(page.getByTestId("remote-input-virtual-joystick")).toHaveCount(0, { timeout: 8000 });
        await expect(page.getByTestId("remote-input-restore-chrome")).toBeVisible({ timeout: 10000 });
        // One rendition per manual profile; each manual embeds only its own.
        for (const profileId of MANUAL_PROFILE_SEQUENCE) {
          await applyDisplayProfileViewport(page, profileId);
          await captureScreenshot(
            page,
            testInfo,
            profileScreenshotPath("home/remote-input", profileId, "08-game-mode-rotated.png"),
            { locator: sheet, rotateDegrees: 90 },
          );
        }
      }
    },
  );

  test(
    "capture disks profile screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await installListPreviewLimit(page, 3);
      for (const profileId of DISPLAY_PROFILE_VIEWPORT_SEQUENCE) {
        await page.goto("/disks");
        await applyDisplayProfileViewport(page, profileId);
        await page.goto("/disks");
        await expect(page.getByRole("heading", { name: "Disks", level: 1 })).toBeVisible();
        await captureScreenshot(page, testInfo, profileScreenshotPath("disks", profileId, "01-overview.png"));

        const viewAllDialog = await openViewAllIfPresent(page);
        if (viewAllDialog) {
          await captureScreenshot(page, testInfo, profileScreenshotPath("disks", profileId, "02-view-all.png"));
          await page.keyboard.press("Escape");
        }
      }
    },
  );

  test(
    "capture configuration screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      test.slow();
      testInfo.setTimeout(240000);
      allowVisualOverflow(testInfo, "Audio mixer controls overflow on narrow screenshot viewport.");
      await page.addInitScript(() => localStorage.removeItem("c64u_open_sections"));
      await page.goto("/config");
      await waitForConnected(page);
      // The page title, exactly. `name` is a substring match by default, and the Config cards are
      // real headings now — "SID sockets configuration" contains "config".
      await expect(page.getByRole("heading", { name: "Config", exact: true })).toBeVisible();
      await expect
        .poll(async () => page.locator('[data-testid^="config-menu-page-"], [data-testid^="config-category-"]').count())
        .toBeGreaterThan(0);
      await expect(
        getActiveMain(page).locator('[data-testid^="config-menu-page-"], [data-testid^="config-category-"]').first(),
      ).toHaveAttribute("aria-expanded", "true");

      await page.evaluate(() => window.scrollTo(0, 0));
      await captureScreenshot(page, testInfo, "config/01-categories.png");
      await captureConfigSections(page, testInfo);
    },
  );

  test(
    "capture configuration profile screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      test.slow();
      testInfo.setTimeout(240000);
      await page.addInitScript(() => localStorage.removeItem("c64u_open_sections"));
      for (const profileId of DISPLAY_PROFILE_VIEWPORT_SEQUENCE) {
        await page.goto("/config");
        await applyDisplayProfileViewport(page, profileId);
        await waitForConnected(page);
        // The page title, exactly. `name` is a substring match by default, and the Config cards are
        // real headings now — "SID sockets configuration" contains "config".
        await expect(page.getByRole("heading", { name: "Config", exact: true })).toBeVisible();
        await captureScreenshot(page, testInfo, profileScreenshotPath("config", profileId, "01-overview.png"));
      }
    },
  );

  test("capture play screenshots", { tag: "@screenshots" }, async ({ page }: { page: Page }, testInfo: TestInfo) => {
    await installListPreviewLimit(page, 3);
    await page.goto("/play");
    await waitForConnected(page);
    await expect(page.getByRole("heading", { name: "Play", exact: true })).toBeVisible();
    const playlist = getActiveMain(page).getByTestId("play-section-playlist");
    const playlistToggle = playlist.locator("button[aria-expanded]").first();
    if ((await playlistToggle.getAttribute("aria-expanded")) !== "true") {
      await playlistToggle.click();
    }
    await expect(getActiveMain(page).getByTestId("playlist-list")).toContainText(/intro/i);

    await page.evaluate(() => window.scrollTo(0, 0));
    await captureScreenshot(page, testInfo, "play/01-overview.png");
    await captureLabeledSections(page, testInfo, "play");

    const viewAllDialog = await openViewAllIfPresent(page);
    if (viewAllDialog) {
      await captureScreenshot(page, testInfo, "play/playlist/01-view-all.png");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }

    await expect(getActiveMain(page).getByTestId("hvsc-controls")).toBeVisible();
  });

  test(
    "capture SID Player screenshots",
    { tag: "@screenshots-sid-player" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      const sections = await registerScreenshotSections("sid-player", ["playing-playlist", "mode-sheet", "settings"]);
      const profiles = ["medium", "compact"] as const;
      for (const profile of profiles) {
        await page.addInitScript((profileName) => {
          localStorage.setItem("c64u_display_profile_override", profileName);
          localStorage.setItem("c64u_startup_mode", "sid-player");
          localStorage.setItem("c64u_playback_engine", "local");
          localStorage.setItem("c64u_local_engine_enabled", "1");
        }, profile);
        await page.setViewportSize(DISPLAY_PROFILE_VIEWPORTS[profile].viewport);
        await page.goto("/play");
        await expect(page.getByTestId("unified-health-badge")).toContainText("SID Player");
        await page.evaluate(() => window.scrollTo(0, 0));
        const base = `sid-player/profiles/${profile}`;
        const filename = (section: string) => {
          const order = sections.get(section) ?? 1;
          return `${base}/${String(order).padStart(2, "0")}-${section}.png`;
        };
        await page.addInitScript((seed: typeof FEATURED_SID) => {
          localStorage.setItem(
            seed.playlistKey,
            JSON.stringify({
              items: [
                {
                  source: "hvsc",
                  path: seed.path,
                  name: seed.name,
                  durationMs: seed.durationMs,
                  subsongCount: seed.songCount,
                  songNr: 1,
                },
                {
                  source: "local",
                  path: "/SID/Last_Ninja.sid",
                  name: "Last_Ninja.sid",
                  title: "The Last Ninja",
                  durationMs: 180000,
                },
                {
                  source: "local",
                  path: "/SID/Wizball.sid",
                  name: "Wizball.sid",
                  title: "Wizball",
                  durationMs: 215000,
                },
              ],
              currentIndex: 0,
            }),
          );
          sessionStorage.setItem(
            seed.sessionKey,
            JSON.stringify({
              playlistKey: seed.playlistKey,
              currentItemId: null,
              currentItemLabel: seed.name,
              currentIndex: 0,
              isPlaying: true,
              isPaused: false,
              elapsedMs: seed.elapsedMs,
              playedMs: seed.elapsedMs,
              durationMs: seed.durationMs,
              autoAdvanceDueAtMs: null,
              shuffleEnabled: false,
              repeatEnabled: false,
              randomSeed: 1,
              updatedAt: seed.nowIso,
            }),
          );
        }, FEATURED_SID);
        await page.reload();
        await expect(page.getByTestId("playback-current-title")).toContainText(FEATURED_SID.title);
        const playlist = page.getByTestId("play-section-playlist");
        const playlistToggle = playlist.locator("button[aria-expanded]").first();
        if ((await playlistToggle.getAttribute("aria-expanded")) !== "true") {
          await playlistToggle.click();
        }
        await expect(page.getByTestId("playlist-list")).toContainText("Wizball");
        await page.evaluate(() => window.scrollTo(0, 0));
        await captureScreenshot(page, testInfo, filename("playing-playlist"));

        await page.getByTestId("tab-settings").click();
        const modeSection = page.getByTestId("settings-section-app-mode");
        await modeSection.scrollIntoViewIfNeeded();
        if (!(await page.getByTestId("device-less-choice-full-app").isVisible())) {
          await modeSection.getByRole("button").first().click();
        }
        await page.getByTestId("device-less-choice-full-app").click();
        await expect(page.getByTestId("mode-dialog-leave-full-app")).toBeVisible();
        await captureScreenshot(page, testInfo, filename("mode-sheet"));
        await page.keyboard.press("Escape");
        await captureScreenshot(page, testInfo, filename("settings"));
      }
    },
  );

  test(
    "capture spectrum screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await installAudioFxMock(page);
      await installLiveViewAudioStub(page);
      await page.goto("/");
      await waitForConnected(page);
      await startPhoneSoundAndOpenPlay(page);
      for (const profileId of ["compact", "medium"] as const) {
        await applyDisplayProfileViewport(page, profileId);
        const card = getActiveMain(page).getByTestId("play-section-spectrum");
        await expect(card).toBeVisible();
        if ((await card.getAttribute("data-open")) !== "true") {
          await card.getByTestId("play-section-toggle-spectrum").click();
        }
        await expect(card.getByTestId("spectrum-canvas")).toBeVisible();
        await expect(card.getByTestId("spectrum-rms")).not.toHaveText("");
        await captureScreenshot(page, testInfo, profileScreenshotPath("play/spectrum", profileId, "01-spectrum.png"), {
          locator: card,
        });
      }
    },
  );

  test(
    "capture sound card screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await installAudioFxMock(page);
      await page.addInitScript(() => localStorage.setItem("c64u_playback_engine", "local"));
      await page.goto("/play");
      for (const profileId of ["compact", "medium"] as const) {
        await applyDisplayProfileViewport(page, profileId);
        const card = getActiveMain(page).getByTestId("play-section-sound");
        await expect(card).toBeVisible();
        if ((await card.getAttribute("data-open")) !== "true") {
          await card.getByTestId("play-section-toggle-sound").click();
        }
        await card.getByTestId("sound-chip-warm").click();
        const plot = card.getByTestId("sound-tone-plot");
        await expect(plot).toBeVisible();
        await plot.evaluate((element) => element.scrollIntoView({ block: "center" }));
        await captureScreenshot(page, testInfo, profileScreenshotPath("play/sound", profileId, "01-sound.png"));
      }
    },
  );

  test(
    "capture sid radio screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      test.slow();
      await seedHvscBrowseIndex(page);
      await seedStil(page);
      await seedStilCollections(page);
      await page.addInitScript(() => {
        localStorage.setItem(
          "c64u_recently_played:v1",
          JSON.stringify([
            {
              virtualPath: "/MUSICIANS/H/Hubbard_Rob/Commando.sid",
              title: "Commando",
              author: "Rob Hubbard",
              folder: "/MUSICIANS/H/Hubbard_Rob",
              playedAt: 2,
            },
            {
              virtualPath: "/MUSICIANS/G/Galway_Martin/Wizball.sid",
              title: "Wizball",
              author: "Martin Galway",
              folder: "/MUSICIANS/G/Galway_Martin",
              playedAt: 1,
            },
          ]),
        );
      });
      // GA defaults these on; set them explicitly + enable dev mode for the Settings capture.
      await page.addInitScript((seed: typeof FEATURED_SID) => {
        localStorage.setItem("c64u_sid_radio_enabled", "1");
        localStorage.setItem("c64u_sid_ranking_enabled", "1");
        localStorage.setItem("c64u_local_engine_enabled", "1");
        localStorage.setItem("c64u_dev_mode_enabled", "1");
        // Play the tune on this device, so the card shows the on-device route
        // rather than the C64 one.
        localStorage.setItem("c64u_playback_engine", "local");

        // A real tune, mid-play, rather than an empty transport.
        //
        // The card is the app's main screen and the manual leans on this
        // capture, so it should look like something someone is actually
        // listening to: Rob Hubbard's "Commando", which is about as
        // recognisable as HVSC gets, a few seconds in and running on this
        // device. An idle transport showed none of the state the surrounding
        // prose describes — no title, no elapsed time, no progress.
        const playlistKey = seed.playlistKey;
        const payload = {
          items: [
            {
              source: "hvsc",
              path: seed.path,
              name: seed.name,
              durationMs: seed.durationMs,
              // The header declares 19 tunes; carrying the count here is what makes
              // the card say "Tune 1 of 19" rather than leaving that field out.
              subsongCount: seed.songCount,
              songNr: 1,
            },
          ],
          currentIndex: 0,
        };
        localStorage.setItem(playlistKey, JSON.stringify(payload));
        localStorage.setItem("c64u_playlist:v1:default", JSON.stringify(payload));
        localStorage.setItem("c64u_last_device_id", seed.deviceId);

        // Restored as an active session. `currentItemId` is left null on purpose:
        // the restore falls back to `currentIndex` when it cannot match an id,
        // which keeps this seed independent of how playlist item ids are built.
        // `updatedAt` has to be now — a session older than the staleness window is
        // deliberately downgraded to paused (HARD9-064).
        sessionStorage.setItem(
          seed.sessionKey,
          JSON.stringify({
            playlistKey,
            currentItemId: null,
            currentItemLabel: seed.name,
            currentIndex: 0,
            isPlaying: true,
            isPaused: false,
            elapsedMs: seed.elapsedMs,
            playedMs: seed.elapsedMs,
            durationMs: seed.durationMs,
            autoAdvanceDueAtMs: null,
            shuffleEnabled: false,
            repeatEnabled: false,
            randomSeed: 1,
            updatedAt: seed.nowIso,
          }),
        );
      }, FEATURED_SID);
      await installListPreviewLimit(page, 3);
      await page.goto("/play");
      await waitForConnected(page);
      // Four of this test's pictures are embedded in the manuals (the transport, the
      // station launcher, the search sheet and the tune list). Each manual is illustrated
      // at one profile - compact (320x426 CSS px) for C64U Remote, medium (393x727) for
      // C64 Commander - so those four are captured once per profile. The override is
      // written to localStorage, so it survives the `page.goto` calls further down.
      await applyDisplayProfileViewport(page, "compact");
      await expect(page.getByRole("heading", { name: "Play", exact: true })).toBeVisible();

      // Open the stations launcher (song / style / taste seeds).
      const stationsLauncher = getActiveMain(page).getByTestId("sid-radio-launcher");
      await expect(stationsLauncher).toBeVisible();
      await stationsLauncher.click();
      const sheet = page.getByTestId("sid-radio-launcher-sheet");
      await expect(sheet).toBeVisible();
      // A tile is disabled until the worker has parsed the bundle and reported that
      // the mood has music, so waiting for one to be enabled is waiting for the
      // grid to be populated. This used to wait for a per-tile track count, which
      // the tiles no longer print.
      await expect(sheet.getByTestId("sid-radio-style-0")).toBeEnabled();
      // One rendition per manual profile; each manual embeds only its own.
      for (const profileId of MANUAL_PROFILE_SEQUENCE) {
        await applyDisplayProfileViewport(page, profileId);
        await captureScreenshot(page, testInfo, profileScreenshotPath("play/sid-radio", profileId, "02-stations.png"), {
          locator: sheet,
        });
      }
      // The collections sit below the moods, so each manual shows them in a picture of their own.
      const collections = sheet.getByTestId("sid-radio-collections");
      await expect(sheet.getByTestId("sid-radio-collection-winners-size")).toHaveText("423 tunes");
      for (const profileId of MANUAL_PROFILE_SEQUENCE) {
        await applyDisplayProfileViewport(page, profileId);
        await collections.evaluate((section) => section.scrollIntoView({ block: "start" }));
        await captureScreenshot(
          page,
          testInfo,
          profileScreenshotPath("play/sid-radio", profileId, "06-collections.png"),
          { locator: sheet },
        );
      }
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("sid-radio-launcher-sheet")).toHaveCount(0);

      // Reaching for one particular tune while a station is running. A station is endless and
      // chooses for you, which is the point of it right up until you want to hear one specific
      // thing — so this searches the whole archive by title or composer without stopping it.
      const findATune = getActiveMain(page).getByTestId("hvsc-search-open");
      await expect(findATune).toBeVisible();
      await findATune.click();
      const searchSheet = page.getByTestId("hvsc-search-sheet");
      await expect(searchSheet).toBeVisible();
      // Empty state first: a station is endless and one-way, so the sheet opens on what was just
      // heard rather than on a line of advice.
      await captureScreenshot(page, testInfo, "play/sid-radio/05-recently-played.png", { locator: searchSheet });
      await searchSheet.getByTestId("hvsc-search-input").fill("commando");
      // Either results or the "nothing found" line settles the sheet; both are stable to capture.
      await expect(searchSheet.getByTestId("hvsc-search-results")).toBeVisible();
      // One rendition per manual profile; each manual embeds only its own.
      for (const profileId of MANUAL_PROFILE_SEQUENCE) {
        await applyDisplayProfileViewport(page, profileId);
        await captureScreenshot(
          page,
          testInfo,
          profileScreenshotPath("play/sid-radio", profileId, "04-find-a-tune.png"),
          { locator: searchSheet },
        );
      }
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("hvsc-search-sheet")).toHaveCount(0);

      // "Listen on: C64 / Both / This device" — only rendered while a SID is the
      // current item, which the tune seeded at the top of this test satisfies.
      await page.goto("/play");
      await waitForConnected(page);
      const listenOn = getActiveMain(page).getByTestId("playback-engine-toggle");
      await expect(listenOn).toBeVisible();
      await captureScreenshot(page, testInfo, "play/sid-radio/03-listen-on.png", { locator: listenOn });

      // The Settings group (master + ranking + on-device engine + SID chip + corpus status).
      //
      // Captured as a viewport shot, not as a locator shot. The section is taller
      // than the viewport (2324 CSS px against a 611 px main area) and it lives
      // inside a `main` that scrolls on its own. `locator.screenshot()` stitches an
      // over-tall element by scrolling the *page*, so with the scrolling happening
      // in an inner container most of the stitched image came back as page
      // background: the committed file was 993x6391 with roughly 4200 px of flat
      // blue above and below about 2000 px of actual content. Every other settings
      // capture is a viewport shot for this reason, and this one now matches.
      //
      // This one capture goes back to the medium profile. It is a README picture rather
      // than a manual one, and a viewport shot of an over-tall section shows only as much
      // of that section as the viewport is tall: at compact that is 426 CSS px against
      // 727, so a compact capture would lose roughly two fifths of the controls it exists
      // to show. The compact profile is restored immediately afterwards for the remaining
      // manual captures.
      await page.goto("/settings");
      await applyDisplayProfileViewport(page, "medium");
      const section = page.getByTestId("settings-sid-radio");
      await expect(section).toBeVisible();
      await section.scrollIntoViewIfNeeded();
      await captureScreenshot(page, testInfo, "settings/sid-radio.png");
      // Back to compact for the playback card.
      await applyDisplayProfileViewport(page, "compact");

      // The playback card, taken last and with the clock stopped.
      //
      // Everything above needs a live clock: the connection and health logic
      // compares timestamps, so pinning `Date.now()` earlier leaves the app stuck
      // and the captures fail. Pinning it here costs nothing because nothing
      // follows, and it is what makes this shot reproducible — the elapsed time,
      // the remaining time and the progress bar are all derived from the clock, so
      // with it running the file was rewritten on every regeneration.
      await page.goto("/play");
      await waitForConnected(page);
      const launcher = getActiveMain(page).getByTestId("sid-radio-launcher");
      await expect(launcher).toBeVisible();
      // Wait for the seeded tune to be the current track, so the shutter cannot
      // catch the transport before the session restore has landed.
      await expect(getActiveMain(page).getByTestId("playback-current-title")).toContainText(FEATURED_SID.title);

      // The two metadata lines under the title are parsed from the tune's own header, so wait
      // for both rather than photographing a card that is still assembling. Credits carries the
      // composer and the released value; facts carries the chip, the television standard, the
      // tune position and the length.
      await expect(getActiveMain(page).getByTestId("playback-current-credits")).toContainText("Rob Hubbard");
      await expect(getActiveMain(page).getByTestId("playback-current-facts")).toContainText(/\d+:\d{2}/);

      // And wait for STIL, which arrives separately: the header line above is parsed from the file,
      // this one is looked up. Photographing between the two would show a card mid-assembly.
      //
      // What is waited on is the disclosure the STIL block now sits behind, because that block is
      // folded away by default — it costs five lines on a card that has to fit a 320x426 screen.
      // The control appears only once STIL has answered, so it is the same signal as before.
      await expect(getActiveMain(page).getByTestId("tune-details-toggle")).toBeVisible();

      // Stop the clock now that the tune is up, so the elapsed time, the remaining
      // time and the progress bar cannot move between here and the shutter. See
      // FEATURED_SID for why this happens after connecting rather than before.
      // The app bar badge is part of this picture, so it has to have reached its verdict first.
      const badge = page.getByTestId("unified-health-badge");
      await expect(badge).toHaveAttribute("data-health-state", "Healthy");
      // Pinned to the page's own clock, which installFixedClock already holds at FIXED_NOW_MS. The
      // test runner's Date.now() is today: pinning to it moved the page two years on, every trace
      // event fell out of the health window, and the badge dropped to Idle before the shutter.
      const pageNowMs = await page.evaluate(() => Date.now());
      await page.clock.setFixedTime(pageNowMs);
      expect(await page.evaluate(() => Date.now())).toBe(pageNowMs);

      // Scrolled to the tune rather than photographed from the top of the page.
      //
      // On a 320x426 screen the scrollable area is about 314 CSS px once the app bar and the tab
      // bar are taken off, and the card is taller than that, so something has to be off screen. The
      // manuals caption this picture as the Now Playing card with the transport, the progress bar
      // and the volume control, so what has to be in it is the block from the tune's own details
      // down to the volume row. Putting the top of that block at the top of the scrollable area is
      // the scroll a reader with that screen makes to see the same thing; what it costs is the
      // "Listen on" chooser and the station line above it, which have their own pictures.
      await scrollTestIdToTopOfScroller(page, "playback-current-track");
      // One rendition per manual profile; each manual embeds only its own.
      for (const profileId of MANUAL_PROFILE_SEQUENCE) {
        await applyDisplayProfileViewport(page, profileId);
        await scrollTestIdToTopOfScroller(page, "playback-current-track");
        await assertPlaybackModeLayout(page);
        await captureScreenshot(page, testInfo, profileScreenshotPath("play/sid-radio", profileId, "01-controls.png"));
      }
      await expect(badge).toHaveAttribute("data-health-state", "Healthy");

      // The tunes inside the file, reached from "Tune 1 of 19" on the credits line. The seeded tune
      // holds nineteen, which is what makes the list worth having.
      const tunesLink = getActiveMain(page).getByTestId("playback-current-tunes");
      await expect(tunesLink).toBeVisible();
      await tunesLink.click();
      await applyDisplayProfileViewport(page, "compact");
      const tuneSheet = page.getByTestId("tune-list-sheet");
      await expect(tuneSheet).toBeVisible();
      // Wait for the names and lengths, which are looked up after the numbered rows are drawn.
      await expect(tuneSheet.getByTestId("tune-list-row").first()).toContainText("Devil's Gallop");
      // One rendition per manual profile; each manual embeds only its own.
      for (const profileId of MANUAL_PROFILE_SEQUENCE) {
        await applyDisplayProfileViewport(page, profileId);
        await captureScreenshot(
          page,
          testInfo,
          profileScreenshotPath("play/sid-radio", profileId, "07-tunes-in-this-file.png"),
          { locator: tuneSheet },
        );
      }
      await page.keyboard.press("Escape");
      await expect(tuneSheet).toBeHidden();

      // The sleep timer, which lives with the playback settings rather than on the transport: it is
      // a decision about the listening session, not about how a file is played. Captured as its own
      // locator shot because the settings section is taller than the viewport.
      const playbackSettingsToggle = getActiveMain(page).getByTestId("play-section-toggle-playback-settings");
      if ((await playbackSettingsToggle.getAttribute("aria-expanded")) !== "true") {
        await playbackSettingsToggle.click();
      }
      await expect(playbackSettingsToggle).toHaveAttribute("aria-expanded", "true");
      const sleepTimer = getActiveMain(page).getByTestId("sleep-timer");
      await sleepTimer.scrollIntoViewIfNeeded();
      await expect(sleepTimer).toBeVisible();
      await captureScreenshot(page, testInfo, "play/sid-radio/06-sleep-timer.png", { locator: sleepTimer });
    },
  );

  test(
    "capture play profile screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await installListPreviewLimit(page, 3);
      await page.addInitScript(() => {
        const original = JSON.parse(localStorage.getItem("c64u_playlist:v1:default")!);
        const items = Array.from({ length: 80 }, (_, index) => {
          const item = original.items[index % original.items.length];
          return { ...item, path: `/Usb0/Collection-${index}/${item.name}`, name: `${item.name} (${index + 1})` };
        });
        localStorage.setItem("c64u_playlist:v1:default", JSON.stringify({ ...original, items }));
      });
      for (const profileId of DISPLAY_PROFILE_VIEWPORT_SEQUENCE) {
        await page.goto("/", { waitUntil: "domcontentloaded" });
        await applyDisplayProfileViewport(page, profileId);
        await page.getByTestId("tab-play").click();
        await expect(page).toHaveURL(/\/play$/);
        await waitForConnected(page);
        await expect(page.getByRole("heading", { name: "Play", exact: true })).toBeVisible();
        await captureScreenshot(page, testInfo, profileScreenshotPath("play", profileId, "01-overview.png"));

        const viewAllDialog = await openViewAllIfPresent(page);
        if (viewAllDialog) {
          await captureScreenshot(page, testInfo, profileScreenshotPath("play", profileId, "02-view-all.png"));
          const scroller = viewAllDialog.locator('[data-virtuoso-scroller="true"]');
          await scroller.evaluate((element) => {
            element.scrollTop = 400;
          });
          await expect
            .poll(async () =>
              viewAllDialog.getByRole("heading", { name: "Playlist", exact: true }).evaluate((element) => {
                const viewport = element.closest('[data-virtuoso-scroller="true"]')!;
                return element.getBoundingClientRect().bottom < viewport.getBoundingClientRect().top;
              }),
            )
            .toBe(true);
          await captureScreenshot(page, testInfo, profileScreenshotPath("play", profileId, "03-view-all-scrolled.png"));
          await page.keyboard.press("Escape");
        }
      }
    },
  );

  test(
    "capture import flow screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await page.addInitScript(() => {
        (window as Window & { __c64uDisableLocalAutoConfirm?: boolean }).__c64uDisableLocalAutoConfirm = true;
      });
      await seedArchiveSearchMock(page);
      await page.goto("/play");
      await waitForConnected(page);
      await expect(page.getByRole("heading", { name: "Play", exact: true })).toBeVisible();

      const dialog = await openImportDialog(page);
      expect(dialog, "Add items dialog should open before capturing import screenshots").not.toBeNull();
      const interstitial = await waitForImportInterstitial(dialog);
      expect(
        interstitial,
        "Import source interstitial should be visible before capturing import screenshots",
      ).not.toBeNull();
      await captureScreenshot(page, testInfo, "play/import/01-import-interstitial.png", { skipFuzzyHeadRestore: true });

      await interstitial.getByTestId("import-option-c64u").click();
      await expect(dialog.getByTestId("c64u-file-picker")).toBeVisible();
      await expect(dialog.getByTestId("add-items-selection-heading")).toHaveText("From C64U");
      await captureScreenshot(page, testInfo, "play/import/02-c64u-file-picker.png", { skipFuzzyHeadRestore: true });

      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);

      const localDialog = await openImportDialog(page);
      expect(localDialog, "Add items dialog should reopen for the local import screenshot").not.toBeNull();
      const localInterstitial = await waitForImportInterstitial(localDialog);
      expect(
        localInterstitial,
        "Import source interstitial should be visible before capturing local import",
      ).not.toBeNull();
      await localInterstitial.getByTestId("import-option-local").click();
      const input = page.locator('input[type="file"][webkitdirectory]').first();
      await expect(input).toBeAttached();
      await input.setInputFiles([path.resolve("playwright/fixtures/local-play")]);
      await expect(localDialog.getByTestId("local-file-picker")).toBeVisible();
      await expect(localDialog.getByTestId("add-items-selection-heading")).toHaveText("From Local");
      await captureScreenshot(page, testInfo, "play/import/03-local-file-picker.png", { skipFuzzyHeadRestore: true });

      await localDialog.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);

      const archiveDialog = await openImportDialog(page);
      expect(archiveDialog, "Add items dialog should reopen for the CommoServe screenshot").not.toBeNull();
      const archiveInterstitial = await waitForImportInterstitial(archiveDialog);
      expect(
        archiveInterstitial,
        "Import source interstitial should be visible before capturing CommoServe import",
      ).not.toBeNull();

      await archiveInterstitial.getByTestId("import-option-commoserve").click();
      const archivePicker = archiveDialog.getByTestId("commoserve-picker");
      await expect(archivePicker).toBeVisible();
      await archivePicker.getByLabel("Name").fill("joyride");
      const categoryTrigger = archivePicker.getByRole("combobox").nth(0);
      await categoryTrigger.click();
      const categoryOption = page.getByRole("option", { name: "Apps" });
      await expect(categoryOption).toBeVisible();
      await categoryOption.evaluate((node) => {
        if (node instanceof HTMLElement) {
          node.click();
        }
      });
      await expect(categoryTrigger).toContainText("Apps");
      await expect(archivePicker.getByTestId("archive-filter-summary")).toHaveText("Name joyride, Category Apps");
      await expect(archiveDialog.getByTestId("add-items-selection-heading")).toHaveText("From CommoServe");
      await captureScreenshot(page, testInfo, "play/import/04-commoserve-search.png", { skipFuzzyHeadRestore: true });

      await archivePicker.getByTestId("archive-search-button").click();
      await expect(archivePicker.getByTestId("archive-result-row")).toHaveCount(2);
      await archivePicker.getByRole("checkbox", { name: /^Select Joyride$/ }).click();
      await expect(archiveDialog.getByTestId("add-items-selection-count")).toHaveText(/1 selected/i);
      await expect(archiveDialog.getByTestId("add-items-selection-heading")).toHaveText("From CommoServe");
      await captureScreenshot(page, testInfo, "play/import/05-commoserve-results-selected.png", {
        skipFuzzyHeadRestore: true,
      });
    },
  );

  test(
    "capture hvsc import screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await installHvscScreenshotMock(page);
      await setHvscScreenshotMode(page, "download-pending");

      await page.goto("/play");
      await waitForConnected(page);
      await expect(page.getByRole("heading", { name: "Play", exact: true })).toBeVisible();

      const firstDialog = await openImportDialog(page);
      expect(firstDialog, "Add items dialog should open before capturing the first HVSC state").not.toBeNull();
      const firstInterstitial = await waitForImportInterstitial(firstDialog);
      expect(firstInterstitial, "Import source interstitial should be visible before choosing HVSC").not.toBeNull();

      await firstInterstitial.getByTestId("import-option-hvsc").click();
      const preparingSheet = page.getByTestId("hvsc-preparation-sheet");
      await expect(preparingSheet).toBeVisible();
      await expect(preparingSheet.getByText("Downloading", { exact: true })).toBeVisible();
      await captureScreenshot(page, testInfo, "play/import/06-hvsc-preparing.png", { skipFuzzyHeadRestore: true });

      await page.getByTestId("hvsc-preparation-cancel").click();
      await expect(preparingSheet).not.toBeVisible();

      await setHvscScreenshotMode(page, "ready");
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForConnected(page);
      await expect(page.getByRole("heading", { name: "Play", exact: true })).toBeVisible();

      const readyDialog = await openImportDialog(page);
      expect(readyDialog, "Add items dialog should reopen before capturing the ready HVSC state").not.toBeNull();
      const readyInterstitial = await waitForImportInterstitial(readyDialog);
      expect(readyInterstitial, "Import source interstitial should be visible before retrying HVSC").not.toBeNull();

      await readyInterstitial.getByTestId("import-option-hvsc").click();
      await expect(page.getByTestId("hvsc-preparation-sheet")).toBeVisible();
      await expect(page.getByTestId("hvsc-preparation-browse")).toBeVisible();
      await captureScreenshot(page, testInfo, "play/import/07-hvsc-ready.png", { skipFuzzyHeadRestore: true });

      await page.getByTestId("hvsc-preparation-browse").click();
      await expect(readyDialog.getByTestId("source-file-picker")).toBeVisible();
      await expect(readyDialog.getByTestId("add-items-selection-heading")).toContainText("From HVSC");
      await captureScreenshot(page, testInfo, "play/import/08-hvsc-browser.png", { skipFuzzyHeadRestore: true });

      // How far the search reaches. HVSC files sixty thousand tunes by composer, so a filter that
      // only ever sees the folder on screen can find nothing you did not already know the location
      // of; the scope control is what makes the same text search the whole archive.
      //
      // This is the one picture in this test that the manuals embed, so it is captured
      // once per manual profile: compact for C64U Remote, medium for C64 Commander. The
      // other three are README pictures and stay at the medium profile the whole file is
      // captured at.
      await applyDisplayProfileViewport(page, "compact");
      // The compact profile shows the scope control once there is something to search for. The
      // mocked archive has no search index, so the picture searches a folder that has a match.
      for (const folder of ["MUSICIANS", "A"]) {
        await readyDialog
          .getByTestId("source-entry-row")
          .filter({ hasText: new RegExp(`^\\s*${folder}\\s*$`) })
          .first()
          .click();
      }
      // The scope is set on the medium profile, where it is a pair of buttons; the compact profile
      // shows the same choice as one toggle beside the field.
      await applyDisplayProfileViewport(page, "medium");
      await readyDialog.getByTestId("add-items-filter").fill("Second");
      await expect(readyDialog.getByTestId("add-items-search-scope")).toBeVisible();
      await readyDialog.getByTestId("add-items-scope-folder").click();
      await expect(readyDialog.getByTestId("add-items-scope-folder")).toHaveAttribute("aria-pressed", "true");
      await expect(readyDialog.getByTestId("source-entry-row").filter({ hasText: /Second/ })).toBeVisible();
      // One rendition per manual profile; each manual embeds only its own.
      for (const profileId of MANUAL_PROFILE_SEQUENCE) {
        await applyDisplayProfileViewport(page, profileId);
        await captureScreenshot(
          page,
          testInfo,
          profileScreenshotPath("play/import", profileId, "09-hvsc-search-scope.png"),
          { skipFuzzyHeadRestore: true },
        );
      }
    },
  );

  test(
    "capture import flow profile screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await page.addInitScript(() => {
        (window as Window & { __c64uDisableLocalAutoConfirm?: boolean }).__c64uDisableLocalAutoConfirm = true;
      });

      for (const profileId of DISPLAY_PROFILE_VIEWPORT_SEQUENCE) {
        await page.goto("/play");
        await applyDisplayProfileViewport(page, profileId);
        await waitForConnected(page);
        await expect(page.getByRole("heading", { name: "Play", exact: true })).toBeVisible();

        const dialog = await openImportDialog(page);
        expect(dialog, `Add items dialog should open for ${profileId} import screenshots`).not.toBeNull();
        const interstitial = await waitForImportInterstitial(dialog);
        expect(interstitial, `Import source interstitial should be visible for ${profileId}`).not.toBeNull();
        await captureScreenshot(
          page,
          testInfo,
          profileScreenshotPath("play/import", profileId, "01-import-interstitial.png"),
          { skipFuzzyHeadRestore: true },
        );

        await interstitial.getByTestId("import-option-c64u").click();
        await expect(dialog.getByTestId("c64u-file-picker")).toBeVisible();
        /*
         * Which source the browser is showing. The compact profile says it in the sheet's own
         * title bar rather than in a heading row below it: on a 320x427 panel the two said much
         * the same thing, and the row cost the file list about a fifth of its height.
         */
        const sourceLabel =
          profileId === "compact" || profileId === "small"
            ? dialog.getByTestId("add-items-title")
            : dialog.getByTestId("add-items-selection-heading");
        await expect(sourceLabel).toHaveText("From C64U");
        await captureScreenshot(
          page,
          testInfo,
          profileScreenshotPath("play/import", profileId, "02-c64u-file-picker.png"),
          { skipFuzzyHeadRestore: true },
        );
        await dialog.getByRole("button", { name: "Cancel" }).click();
      }
    },
  );

  test(
    "capture settings screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await installSavedDeviceScreenshotState(page, server.baseUrl, true);
      await page.goto("/settings");
      await waitForConnected(page);
      await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();

      // The overview is the one shot that has to show the page as a FIRST visit sees it: a short
      // list of named chapters rather than every control at once. The shared fixture seeds every
      // chapter open so the other specs can reach the controls inside them, so the first-visit
      // state is written explicitly here — only Connection open. Clearing the key instead would
      // not work, because the fixture's seed writes it again on the next navigation.
      //
      // Settings' open/closed memory now lives in the shared collapsibleSectionStore key, scoped
      // per page ("settings:<id>"), not in its own dedicated key. Writing the old key only feeds a
      // one-time import that adds to whatever the shared key already has - it does not replace it -
      // so a page that already opened other sections earlier in this run stays open regardless of
      // what gets written here. The shared key is written directly instead, as a full replacement.
      await page.evaluate(() => localStorage.setItem("c64u_open_sections", JSON.stringify(["settings:connection"])));
      await page.reload();
      await waitForConnected(page);
      await expect(page.getByTestId("settings-section-appearance")).toHaveAttribute("data-open", "false");
      await page.evaluate(() => window.scrollTo(0, 0));
      await captureScreenshot(page, testInfo, "settings/01-overview.png");

      // Everything after this shot is about the controls themselves, so put the chapters back.
      await page.evaluate(() => {
        const ids = [
          "app-mode",
          "appearance",
          "connection",
          "diagnostics",
          "play-and-disk",
          "feature-group-stable",
          "feature-group-experimental",
          "sid-radio",
          "hvsc",
          "online-archive",
          "device-safety",
          "notifications",
          "about",
        ];
        localStorage.setItem("c64u_open_sections", JSON.stringify(ids.map((id) => `settings:${id}`)));
      });
      await page.reload();
      await waitForConnected(page);
      await capturePageSections(page, testInfo, "settings");

      await page.evaluate(() => window.scrollTo(0, 0));
      await page.getByTestId("settings-delete-device").click();
      const deleteDialog = page.getByRole("alertdialog", { name: "Delete device?" });
      await expect(deleteDialog).toBeVisible();
      await captureScreenshot(page, testInfo, "settings/device-switch/01-delete-warning.png", {
        locator: deleteDialog,
        skipFuzzyHeadRestore: true,
      });
      await deleteDialog.getByRole("button", { name: "Cancel" }).click();
      await expect(deleteDialog).toBeHidden();
    },
  );

  test(
    "capture settings profile screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await installSavedDeviceScreenshotState(page, server.baseUrl);
      for (const profileId of DISPLAY_PROFILE_VIEWPORT_SEQUENCE) {
        await page.goto("/settings");
        await applyDisplayProfileViewport(page, profileId);
        await waitForConnected(page);
        await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
        await captureScreenshot(page, testInfo, profileScreenshotPath("settings", profileId, "01-overview.png"));
      }
    },
  );

  test(
    "capture settings header badge screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await installSavedDeviceScreenshotState(page, server.baseUrl);
      const headerRow = page.getByTestId("app-bar-row");
      const badge = page.getByTestId("unified-health-badge");
      const scenarios = [
        { fileSuffix: "healthy", health: "Healthy" as const, problemCount: 0, expectedText: null },
        { fileSuffix: "degraded-12", health: "Degraded" as const, problemCount: 12, expectedText: "12" },
        { fileSuffix: "degraded-999plus", health: "Degraded" as const, problemCount: 1808, expectedText: "999+" },
        { fileSuffix: "unhealthy-12", health: "Unhealthy" as const, problemCount: 12, expectedText: "12" },
        {
          fileSuffix: "unhealthy-999plus",
          health: "Unhealthy" as const,
          problemCount: 1808,
          expectedText: "999+",
        },
      ];

      for (const profileId of DISPLAY_PROFILE_VIEWPORT_SEQUENCE) {
        for (const scenario of scenarios) {
          await page.goto("/settings");
          await applyDisplayProfileViewport(page, profileId);
          await waitForConnected(page);
          await page.evaluate(() => window.scrollTo(0, 0));
          await waitForTraceSeedBridge(page);
          await seedBadgeHealthTraceState(page, {
            health: scenario.health,
            problemCount: scenario.problemCount,
          });

          await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
          await expect(badge).toBeVisible();
          await expect(badge).toHaveAttribute("data-health-state", scenario.health);

          if (scenario.expectedText) {
            // Match the problem count as a standalone token so it cannot accidentally
            // match digits inside the connected-device host (e.g. "12" within
            // "127.0.0.1"), which previously let this assertion pass without rendering.
            const escaped = scenario.expectedText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            await expect(badge).toContainText(new RegExp(`(?<![\\d.])${escaped}(?!\\d)`));
          }

          await captureScreenshot(page, testInfo, `settings/header/badge-${profileId}-${scenario.fileSuffix}.png`, {
            locator: headerRow,
          });
        }
      }
    },
  );

  test(
    "capture switch-device screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await installSavedDeviceScreenshotState(page, server.baseUrl);

      const diagnosticsButton = page.getByTestId("unified-health-badge");
      const openSwitchDeviceSheet = async () => {
        await diagnosticsButton.dispatchEvent("pointerdown");
        await page.waitForTimeout(500);
        const sheet = page.getByTestId("switch-device-sheet");
        await expect(sheet).toBeVisible();
        await diagnosticsButton.dispatchEvent("pointerup");
        return sheet;
      };

      const expandAllDeviceRows = async (sheet: Locator) => {
        for (const deviceId of ["device-c64u-primary", "device-c64u-secondary", "device-c64u-custom"] as const) {
          await sheet.getByTestId(`switch-device-expand-${deviceId}`).click();
        }

        await expect(sheet.locator('[data-testid="health-check-detail-view"]')).toHaveCount(3);
      };

      const closeSwitchDeviceSheet = async (sheet: Locator) => {
        await sheet.getByRole("button", { name: "Close" }).click();
        await expect(sheet).toBeHidden();
      };

      const configureSwitchDeviceViewport = async (profileId: DisplayProfileViewportId) => {
        await page.goto("/");
        await applyDisplayProfileViewport(page, profileId);
        await waitForStableRender(page);
        await waitForConnected(page);
        await expect(diagnosticsButton).toBeVisible();
      };

      const captureSwitchDeviceMatrix = async (
        resolvePath: (fileName: string) => string,
        profileId: DisplayProfileViewportId,
      ) => {
        await configureSwitchDeviceViewport(profileId);
        await seedSwitchDeviceHealthProgress(page);

        let switchDeviceSheet = await openSwitchDeviceSheet();

        await captureFramedScreenshot(page, testInfo, resolvePath("01-picker.png"), "switch-device-sheet", {
          locator: switchDeviceSheet,
        });

        await expandAllDeviceRows(switchDeviceSheet);
        await captureFramedScreenshot(page, testInfo, resolvePath("02-picker-expanded.png"), "switch-device-sheet", {
          locator: switchDeviceSheet,
        });

        await closeSwitchDeviceSheet(switchDeviceSheet);

        await seedSwitchDeviceHealthAllHealthy(page);
        switchDeviceSheet = await openSwitchDeviceSheet();
        await expect(switchDeviceSheet).not.toContainText("U64");
        await expect(switchDeviceSheet.getByTestId("switch-device-status-device-c64u-primary")).toContainText(
          "Healthy",
        );
        await expect(switchDeviceSheet.getByTestId("switch-device-status-device-c64u-secondary")).toContainText(
          "Healthy",
        );
        await expect(switchDeviceSheet.getByTestId("switch-device-status-device-c64u-custom")).toContainText("Healthy");
        await captureFramedScreenshot(page, testInfo, resolvePath("03-picker-all-healthy.png"), "switch-device-sheet", {
          locator: switchDeviceSheet,
        });

        await expandAllDeviceRows(switchDeviceSheet);
        await captureFramedScreenshot(
          page,
          testInfo,
          resolvePath("05-picker-all-healthy-expanded.png"),
          "switch-device-sheet",
          {
            locator: switchDeviceSheet,
          },
        );

        await closeSwitchDeviceSheet(switchDeviceSheet);

        await seedSwitchDeviceHealthMixedUnhealthy(page);
        switchDeviceSheet = await openSwitchDeviceSheet();
        await expect(switchDeviceSheet).not.toContainText("U64");
        await expect(switchDeviceSheet.getByTestId("switch-device-status-device-c64u-primary")).toContainText(
          "Healthy",
        );
        await expect(switchDeviceSheet.getByTestId("switch-device-status-device-c64u-secondary")).toContainText(
          "Healthy",
        );
        await expect(switchDeviceSheet.getByTestId("switch-device-status-device-c64u-custom")).toContainText(
          "Unhealthy",
        );
        await captureFramedScreenshot(
          page,
          testInfo,
          resolvePath("04-picker-one-unhealthy.png"),
          "switch-device-sheet",
          {
            locator: switchDeviceSheet,
          },
        );

        await expandAllDeviceRows(switchDeviceSheet);
        await captureFramedScreenshot(
          page,
          testInfo,
          resolvePath("06-picker-one-unhealthy-expanded.png"),
          "switch-device-sheet",
          {
            locator: switchDeviceSheet,
          },
        );

        await closeSwitchDeviceSheet(switchDeviceSheet);
      };

      for (const profileId of DISPLAY_PROFILE_VIEWPORT_SEQUENCE) {
        await captureSwitchDeviceMatrix(
          (fileName) => profileScreenshotPath("diagnostics/switch-device", profileId, fileName),
          profileId,
        );
      }
    },
  );

  test(
    "capture diagnostics screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await installSavedDeviceScreenshotState(page, server.baseUrl);

      const openDiagnostics = async () => {
        await page.goto("/");
        await applyDisplayProfileViewport(page, "medium");
        await waitForConnected(page);
        await seedSwitchDeviceHealthSnapshot(page, "all-healthy");
        await expect(page.getByTestId("unified-health-badge")).toBeVisible();
        await page.waitForFunction(() =>
          Boolean((window as Window & { __c64uTracing?: { seedTraces?: unknown } }).__c64uTracing?.seedTraces),
        );
        await seedDiagnosticsTraces(page);
        await seedDiagnosticsAnalytics(page);

        const dialog = page.getByRole("dialog", { name: "Diagnostics" });
        if (await dialog.isVisible().catch(() => false)) {
          return dialog;
        }

        const diagnosticsButton = page.getByTestId("unified-health-badge");
        await diagnosticsButton.scrollIntoViewIfNeeded();
        await diagnosticsButton.click();
        await expect(dialog).toBeVisible();
        return dialog;
      };

      const applyEvidenceFilter = async (configure: () => Promise<void>) => {
        await dialog.getByTestId("open-filters-editor").click();
        const filterSurface = page.getByTestId("filters-editor-surface");
        await expect(filterSurface).toBeVisible();
        await filterSurface.getByTestId("quick-filter-reset").click();
        await configure();
        await filterSurface.getByRole("button", { name: "Close" }).click();
        await expect(filterSurface).toBeHidden();
      };

      const applyActivityFilter = applyEvidenceFilter;
      const activityTypesSection = () =>
        page.getByTestId("filters-editor-surface").locator("section").filter({ hasText: "Activity types" }).first();
      const activityTypeButton = (label: "Problems" | "Actions" | "Logs" | "Traces") =>
        activityTypesSection().getByRole("button", { name: new RegExp(`^(?:✓\\s+)?${label}$`) });
      const isActivityTypeSelected = async (label: "Problems" | "Actions" | "Logs" | "Traces") => {
        const className = await activityTypeButton(label).evaluate((node) => node.className);
        return className.includes("border-primary");
      };
      const setActivityTypes = async (labels: Array<"Problems" | "Actions" | "Logs" | "Traces">) => {
        const orderedLabels: Array<"Problems" | "Actions" | "Logs" | "Traces"> = [
          "Problems",
          "Actions",
          "Logs",
          "Traces",
        ];
        for (const label of orderedLabels) {
          const isChecked = await isActivityTypeSelected(label);
          const shouldBeChecked = labels.includes(label);
          if (!isChecked && shouldBeChecked) {
            await activityTypeButton(label).click();
          }
        }
        for (const label of orderedLabels) {
          const isChecked = await isActivityTypeSelected(label);
          const shouldBeChecked = labels.includes(label);
          if (isChecked && !shouldBeChecked) {
            await activityTypeButton(label).click();
          }
        }
        await expect
          .poll(async () => {
            const selectedLabels = await Promise.all(
              orderedLabels.map(async (label) => ((await isActivityTypeSelected(label)) ? label : null)),
            );
            return selectedLabels
              .filter((label): label is "Problems" | "Actions" | "Logs" | "Traces" => label !== null)
              .sort()
              .join(",");
          })
          .toBe([...labels].sort().join(","));
      };
      const firstExpandableActivityRow = () => dialog.locator('[data-testid^="evidence-row-"][aria-expanded]').first();
      const activityRowByLabel = (label: string) =>
        dialog.locator('[data-testid^="evidence-row-"][aria-expanded]').filter({ hasText: label }).first();
      const withExpandedDiagnosticsEvidence = async (
        callback: () => Promise<void>,
        options?: {
          hideControls?: boolean;
        },
      ) => {
        await page.evaluate((hideControls: boolean) => {
          const sheet = document.querySelector<HTMLElement>('[data-testid="diagnostics-sheet"]');
          const evidenceList = document.querySelector<HTMLElement>('[data-testid="evidence-list"]');
          const controls = document.querySelector<HTMLElement>('[data-testid="diagnostics-controls"]');
          if (sheet) {
            sheet.dataset.screenshotOverflow = sheet.style.overflow;
            sheet.style.overflow = "visible";
          }
          if (evidenceList) {
            evidenceList.dataset.screenshotMaxHeight = evidenceList.style.maxHeight;
            evidenceList.dataset.screenshotOverflow = evidenceList.style.overflow;
            evidenceList.style.maxHeight = "none";
            evidenceList.style.overflow = "visible";
          }
          if (hideControls && controls) {
            controls.dataset.screenshotDisplay = controls.style.display;
            controls.style.display = "none";
          }
        }, options?.hideControls ?? false);
        try {
          await callback();
        } finally {
          await page.evaluate(() => {
            const sheet = document.querySelector<HTMLElement>('[data-testid="diagnostics-sheet"]');
            const evidenceList = document.querySelector<HTMLElement>('[data-testid="evidence-list"]');
            const controls = document.querySelector<HTMLElement>('[data-testid="diagnostics-controls"]');
            if (sheet) {
              sheet.style.overflow = sheet.dataset.screenshotOverflow ?? "";
              delete sheet.dataset.screenshotOverflow;
            }
            if (evidenceList) {
              evidenceList.style.maxHeight = evidenceList.dataset.screenshotMaxHeight ?? "";
              evidenceList.style.overflow = evidenceList.dataset.screenshotOverflow ?? "";
              delete evidenceList.dataset.screenshotMaxHeight;
              delete evidenceList.dataset.screenshotOverflow;
            }
            if (controls) {
              controls.style.display = controls.dataset.screenshotDisplay ?? "";
              delete controls.dataset.screenshotDisplay;
            }
          });
        }
      };
      const captureExpandedActivityType = async (
        path: string,
        configure: () => Promise<void>,
        options?: {
          rowLabel?: string;
          captureExpandedRowOnly?: boolean;
          unclipDiagnosticsSheet?: boolean;
          hideDiagnosticsControls?: boolean;
          captureLocator?: Locator;
        },
      ) => {
        await applyActivityFilter(configure);
        const row = options?.rowLabel ? activityRowByLabel(options.rowLabel) : firstExpandableActivityRow();
        await expect(row).toBeVisible();
        await row.click();
        await expect(row).toHaveAttribute("aria-expanded", "true");
        await row.evaluate((node) => {
          node.scrollIntoView({ block: "start", inline: "nearest" });
        });
        if (options?.captureExpandedRowOnly) {
          const capture = async () => {
            await captureScreenshot(page, testInfo, `diagnostics/${path}`, { locator: options.captureLocator ?? row });
          };
          if (options.unclipDiagnosticsSheet) {
            await withExpandedDiagnosticsEvidence(capture, {
              hideControls: options.hideDiagnosticsControls,
            });
          } else {
            await capture();
          }
        } else {
          await captureDiagnosticsScreenshot(page, testInfo, path);
        }
        await row.click();
        await expect(row).toHaveAttribute("aria-expanded", "false");
      };

      const dialog = await openDiagnostics();

      await captureDiagnosticsScreenshot(page, testInfo, "01-overview.png");

      await dialog.getByTestId("diagnostics-header-toggle").click();
      await expect(dialog.getByTestId("diagnostics-header-expanded")).toBeVisible();
      await captureDiagnosticsScreenshot(page, testInfo, "header/01-expanded.png");
      await expect(dialog.getByTestId("health-check-probe-rest")).toBeVisible();
      await captureDiagnosticsScreenshot(page, testInfo, "header/02-health-check-detail.png");

      await seedLiveDiagnosticsHealthProgress(page);
      await expect(dialog.getByTestId("health-check-probe-telnet")).toHaveAttribute("data-live-status", "running");
      await expect(dialog.getByTestId("health-check-probe-config")).toHaveAttribute("data-live-status", "pending");
      await captureDiagnosticsScreenshot(page, testInfo, "header/03-health-check-live-progress.png");
      await clearLiveDiagnosticsHealthProgress(page);
      await seedDiagnosticsAnalytics(page);
      await expect(dialog.getByTestId("health-check-probe-rest")).toBeVisible();

      await dialog.getByTestId("diagnostics-header-toggle").click();
      await expect(dialog.getByTestId("diagnostics-header-expanded")).toBeHidden();

      await captureDiagnosticsScreenshot(page, testInfo, "activity/01-visible-list.png");

      await seedDiagnosticsLogs(page);
      await captureExpandedActivityType("activity/02-expanded-problems.png", async () => {
        await setActivityTypes(["Problems"]);
      });

      await seedDiagnosticsTracesForAction(page, "diagnostics.snapshot");
      await seedDiagnosticsLogs(page);
      await seedDiagnosticsAnalytics(page);
      await captureExpandedActivityType(
        "activity/03-expanded-actions.png",
        async () => {
          await setActivityTypes(["Actions"]);
        },
        {
          rowLabel: "diagnostics.snapshot",
          captureExpandedRowOnly: true,
          unclipDiagnosticsSheet: true,
          hideDiagnosticsControls: true,
        },
      );
      await seedDiagnosticsTraces(page);
      await seedDiagnosticsLogs(page);
      await seedDiagnosticsAnalytics(page);

      await captureExpandedActivityType(
        "activity/04-expanded-logs.png",
        async () => {
          await seedDiagnosticsLogs(page);
          await setActivityTypes(["Logs"]);
        },
        {
          rowLabel: "ERROR FTP disk import failed",
          captureExpandedRowOnly: true,
          unclipDiagnosticsSheet: true,
          hideDiagnosticsControls: true,
        },
      );

      await captureExpandedActivityType("activity/05-expanded-traces.png", async () => {
        await setActivityTypes(["Traces"]);
      });

      await applyActivityFilter(async () => {
        // Reset back to the default Problems + Actions view for collapse evidence.
      });
      const expandableRow = firstExpandableActivityRow();
      await expect(expandableRow).toBeVisible();
      await expandableRow.click();
      await expect(expandableRow).toHaveAttribute("aria-expanded", "true");
      await expandableRow.click();
      await expect(expandableRow).toHaveAttribute("aria-expanded", "false");
      await captureDiagnosticsScreenshot(page, testInfo, "activity/06-collapsed-after-toggle.png");

      await seedDiagnosticsLogs(page);
      await applyActivityFilter(async () => {
        await setActivityTypes(["Problems"]);
      });
      await expect(dialog.getByText("ERROR FTP disk import failed")).toBeVisible();
      await expect(dialog.getByText("GET /v1/runners/script/status")).toBeVisible();
      await captureDiagnosticsScreenshot(page, testInfo, "activity/07-problems-only.png");

      await seedDiagnosticsLogs(page);
      await applyActivityFilter(async () => {
        await setActivityTypes(["Actions"]);
      });
      await captureDiagnosticsScreenshot(page, testInfo, "activity/08-actions-only.png");

      await applyActivityFilter(async () => {
        await setActivityTypes(["Logs"]);
      });
      await expect(dialog.getByTestId("filters-collapsed-bar")).toContainText("Logs");
      await expect(dialog.getByTestId("filters-collapsed-bar")).not.toContainText("Actions");
      await expect(dialog.getByText("ERROR FTP disk import failed")).toBeVisible();
      await expect(dialog.getByText("WARN Lighting Studio circadian resolution failed")).toBeVisible();
      await expect(dialog.getByText("INFO REST config refresh completed")).toBeVisible();
      await expect(dialog.getByText("DEBUG Cache warmup finished")).toBeVisible();
      await captureDiagnosticsScreenshot(page, testInfo, "activity/09-logs-only.png");

      await applyActivityFilter(async () => {
        await setActivityTypes(["Traces"]);
      });
      await captureDiagnosticsScreenshot(page, testInfo, "activity/10-traces-only.png");

      await dialog.getByTestId("open-filters-editor").click();
      await expect(page.getByTestId("filters-editor-surface")).toBeVisible();
      await page.getByTestId("filters-editor-surface").getByTestId("quick-filter-errors").click();
      await page.getByTestId("filters-editor-surface").getByRole("button", { name: "Close" }).click();
      await expect(page.getByTestId("filters-editor-surface")).toBeHidden();
      await captureDiagnosticsScreenshot(page, testInfo, "activity/11-errors-only.png");

      await applyActivityFilter(async () => {
        // Reset back to the default Problems + Actions view before capturing the rest of the surfaces.
      });

      await captureDiagnosticsScreenshot(page, testInfo, "filters/01-summary-bar.png");

      await dialog.getByTestId("diagnostics-device-line").dispatchEvent("pointerdown");
      await dialog.getByTestId("diagnostics-device-line").dispatchEvent("pointerup");
      await expect(page.getByTestId("connection-view-surface")).toBeVisible();
      await captureDiagnosticsScreenshot(page, testInfo, "connection/01-view.png");

      await page.getByTestId("connection-view-edit").click();
      await expect(page.getByTestId("connection-edit-surface")).toBeVisible();
      await captureDiagnosticsScreenshot(page, testInfo, "connection/02-edit.png");
      await page.getByTestId("connection-edit-surface").getByRole("button", { name: "Close" }).click();

      await dialog.getByTestId("open-filters-editor").click();
      await expect(page.getByTestId("filters-editor-surface")).toBeVisible();
      await captureDiagnosticsScreenshot(page, testInfo, "filters/02-editor.png");
      await page.getByTestId("filters-editor-surface").getByRole("button", { name: "Close" }).click();

      await seedDiagnosticsLogsForDeviceFiltering(page);
      await applyActivityFilter(async () => {
        await setActivityTypes(["Logs"]);
        await page
          .getByTestId("filters-editor-surface")
          .getByRole("button", { name: /^C64U FE$/i })
          .click();
      });
      await expect(dialog.getByTestId("filters-collapsed-bar")).toContainText("C64U FE");
      await expect(dialog.getByText("Custom lab import failed")).toBeVisible();
      await expect(dialog.getByText("Primary C64U log")).toBeHidden();
      await expect(dialog.getByText("Secondary rack drift detected")).toBeHidden();
      await expect(dialog.getByText("Legacy unattributed log")).toBeHidden();
      await captureDiagnosticsScreenshot(page, testInfo, "filters/03-device-name-filter.png");
      await applyActivityFilter(async () => {
        // Reset after capturing the device filter view.
      });

      await dialog.getByTestId("diagnostics-overflow-menu").click();
      await expect(page.getByTestId("diagnostics-share-all")).toBeVisible();
      await captureDiagnosticsScreenshot(page, testInfo, "tools/01-menu.png");
      await dialog.getByTestId("diagnostics-overflow-menu").click();
      await expect(page.getByTestId("diagnostics-share-all")).toBeHidden();

      await dialog.getByTestId("diagnostics-overflow-menu").click();
      await dialog.getByTestId("open-latency-screen").click();
      await expect(page.getByTestId("latency-analysis-popup")).toBeVisible();
      await captureDiagnosticsScreenshot(page, testInfo, "analysis/01-latency.png");
      await page.getByTestId("analytic-popup-close").click();

      await dialog.getByTestId("diagnostics-overflow-menu").click();
      await dialog.getByTestId("open-timeline-screen").click();
      await expect(page.getByTestId("health-history-popup")).toBeVisible();
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid^="health-history-segment-"]').length > 4,
      );
      await page.evaluate(() => {
        const unhealthySegment = document.querySelector<HTMLElement>(
          '[data-testid^="health-history-segment-"][data-state="Unhealthy"]',
        );
        const degradedSegment = document.querySelector<HTMLElement>(
          '[data-testid^="health-history-segment-"][data-state="Degraded"]',
        );
        const target = unhealthySegment ?? degradedSegment;
        if (!target) {
          throw new Error("No non-healthy history segment available for screenshot capture.");
        }
        target.click();
      });
      await expect(page.getByTestId("health-history-event-list")).toBeVisible();
      const firstHistoryEventRow = page.locator('[data-testid^="health-history-event-row-"] button').first();
      await firstHistoryEventRow.click();
      await expect(firstHistoryEventRow).toHaveAttribute("aria-expanded", "true");
      await captureDiagnosticsScreenshot(page, testInfo, "analysis/02-history.png");
      await page.getByTestId("analytic-popup-close").click();
    },
  );

  test(
    "capture diagnostics profile screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      await installSavedDeviceScreenshotState(page, server.baseUrl);
      for (const profileId of DISPLAY_PROFILE_VIEWPORT_SEQUENCE) {
        await page.goto("/");
        await applyDisplayProfileViewport(page, profileId);
        await waitForConnected(page);
        await seedSwitchDeviceHealthSnapshot(page, "all-healthy");
        await expect(page.getByTestId("unified-health-badge")).toBeVisible();
        await page.waitForFunction(() =>
          Boolean((window as Window & { __c64uTracing?: { seedTraces?: unknown } }).__c64uTracing?.seedTraces),
        );
        await seedDiagnosticsTraces(page);
        await seedDiagnosticsAnalytics(page);
        const dialog = page.getByRole("dialog", { name: "Diagnostics" });
        if (!(await dialog.isVisible().catch(() => false))) {
          await page.getByTestId("unified-health-badge").click();
          await expect(dialog).toBeVisible();
        }
        if (!(await dialog.isVisible().catch(() => false))) {
          continue;
        }
        await captureDiagnosticsScreenshot(
          page,
          testInfo,
          diagnosticsProfileScreenshotPath(profileId, "01-overview.png"),
          { writeWhenTrackedDuplicate: true },
        );
        await page.keyboard.press("Escape");
      }
    },
  );

  test("capture docs screenshots", { tag: "@screenshots" }, async ({ page }: { page: Page }, testInfo: TestInfo) => {
    await page.addInitScript(() => localStorage.removeItem("c64u_open_sections"));
    await page.goto("/docs");
    await expect(page).toHaveURL(/\/docs$/);
    await waitForConnected(page);
    await expect(page.getByRole("heading", { name: "Docs" })).toBeVisible();
    await expect(page.getByTestId("docs-tour-card")).toHaveAttribute("data-open", "false");
    await expect(page.getByTestId("docs-card-contents")).toHaveAttribute("data-open", "true");

    await page.evaluate(() => window.scrollTo(0, 0));
    await captureScreenshot(page, testInfo, "docs/01-overview.png");
    await captureDocsSections(page, testInfo);

    const externalResources = page.getByTestId("docs-external-resources");
    await externalResources.scrollIntoViewIfNeeded();
    await waitForStableRender(page);
    await captureFramedScreenshot(page, testInfo, "docs/external/01-external-resources.png", "docs-external", {
      locator: externalResources,
    });

    for (const profileId of DISPLAY_PROFILE_VIEWPORT_SEQUENCE) {
      // Docs sections now remember open/closed across navigations (the shared
      // collapsibleSectionStore, scoped "docs:<id>"). Each iteration below wants to click
      // Play from closed, but a previous iteration's click - never undone - would otherwise
      // leave it already open, and clicking an open section closes it instead of opening it.
      // localStorage is origin-scoped, not page-load-scoped, so clearing it now on the
      // currently loaded page is enough to affect the goto below too.
      await page.evaluate(() => localStorage.removeItem("c64u_open_sections"));
      await page.goto("/docs");
      await expect(page).toHaveURL(/\/docs$/);
      await applyDisplayProfileViewport(page, profileId);
      await waitForConnected(page);
      await expect(page.getByRole("heading", { name: "Docs" })).toBeVisible();
      const playFilesButton = getActiveSlot(page).locator('button[aria-controls="docs-section-play"]').first();
      await playFilesButton.click();
      await expect(playFilesButton).toHaveAttribute("aria-expanded", "true");
      await waitForStableRender(page);
      await page.evaluate(() => window.scrollTo(0, 0));
      await captureScreenshot(page, testInfo, profileScreenshotPath("docs", profileId, "01-overview.png"));
    }
  });

  test(
    "capture first-run welcome screenshots",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      allowWarnings(testInfo, "Expected probe failures during the offline welcome.");
      await page.addInitScript(
        ({ welcomeStateKey, tourStateKey, compactOverride, currentDeviceHostKey }) => {
          localStorage.removeItem(welcomeStateKey);
          localStorage.removeItem(tourStateKey);
          localStorage.setItem("c64u_e2e_first_launch", "1");
          localStorage.setItem("c64u_startup_discovery_window_ms", "600");
          localStorage.setItem("c64u_device_host", "127.0.0.1:1");
          localStorage.setItem(currentDeviceHostKey, "127.0.0.1:1");
          localStorage.setItem("c64u_display_profile_override", compactOverride);
          (window as Window & { __c64uMockDeviceDiscovery?: unknown }).__c64uMockDeviceDiscovery = {
            supported: true,
            scannedHosts: 254,
            elapsedMs: 120,
            unsupported: false,
            candidates: [],
          };
        },
        {
          welcomeStateKey: WELCOME_STATE_KEY,
          tourStateKey: TOUR_STATE_KEY,
          compactOverride: DISPLAY_PROFILE_VIEWPORTS.compact.override,
          currentDeviceHostKey: CURRENT_DEVICE_HOST_KEY,
        },
      );

      server.setReachable(false);
      try {
        await page.setViewportSize(DISPLAY_PROFILE_VIEWPORTS.compact.viewport);
        await page.goto("/", { waitUntil: "domcontentloaded" });
        const welcome = page.getByTestId("welcome-overlay");
        await expect(welcome).toBeVisible({ timeout: 30_000 });
        await expect(welcome).toHaveAttribute("data-welcome-step", "intro");
        await captureScreenshot(page, testInfo, "launch/welcome/01-intro.png", { locator: welcome });

        await page.getByTestId("welcome-next").click();
        await expect(welcome).toHaveAttribute("data-welcome-step", "choose");
        await expect(page.getByTestId("welcome-searching")).toHaveCount(0);
        await captureScreenshot(page, testInfo, "launch/welcome/02-choices.png", { locator: welcome });

        await page.getByTestId("welcome-choice-c64").click();
        await expect(page.getByTestId("welcome-connection-help-card")).toBeVisible();
        await captureScreenshot(page, testInfo, "launch/welcome/03-connect.png", { locator: welcome });
      } finally {
        server.setReachable(true);
      }
    },
  );

  test(
    "capture demo mode interstitial screenshot",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      allowWarnings(testInfo, "Expected probe failures during offline discovery.");

      await page.addInitScript(
        ({ currentDeviceHostKey }: { currentDeviceHostKey: string }) => {
          localStorage.setItem("c64u_startup_discovery_window_ms", "600");
          localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
          localStorage.setItem("c64u_background_rediscovery_interval_ms", "5000");
          localStorage.setItem("c64u_device_host", "127.0.0.1:1");
          localStorage.setItem(currentDeviceHostKey, "127.0.0.1:1");
          localStorage.removeItem("c64u_saved_devices:v1");
          localStorage.removeItem("c64u_base_url");
          localStorage.removeItem("c64u_password");
          localStorage.removeItem("c64u_has_password");
          sessionStorage.removeItem("c64u_demo_interstitial_shown");
          delete (window as Window & { __c64uExpectedBaseUrl?: unknown }).__c64uExpectedBaseUrl;
          delete (window as Window & { __c64uMockServerBaseUrl?: unknown }).__c64uMockServerBaseUrl;
          delete (window as Window & { __c64uAllowedBaseUrls?: unknown }).__c64uAllowedBaseUrls;
          delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
        },
        { currentDeviceHostKey: CURRENT_DEVICE_HOST_KEY },
      );

      await page.goto("/", { waitUntil: "domcontentloaded" });
      const dialog = page.getByRole("dialog", { name: /Connect your C64|Can't reach your C64/ });
      await expect(dialog).toBeVisible({ timeout: 10000 });
      await captureScreenshot(page, testInfo, "home/03-demo-mode-interstitial.png");
      await dialog.getByRole("button", { name: /Continue in Demo Mode/ }).click();
      await expect(dialog).toBeHidden();
    },
  );

  test(
    "capture device discovery interstitial screenshot",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      allowWarnings(testInfo, "Expected probe failures while the selected device is unreachable during discovery.");

      // Injected so the web discovery facade returns candidates (a browser cannot
      // LAN-scan). Two typical devices on RFC 5737 documentation addresses, so the
      // published screenshot shows no real network.
      const discoveryCandidates = [
        {
          address: "192.0.2.13",
          host: "u64",
          httpPort: 80,
          source: ["lan-scan"],
          product: "Ultimate 64 Elite",
          firmwareVersion: "3.14e",
          hostname: "u64",
          uniqueId: "38C1BA",
        },
        {
          address: "192.0.2.167",
          host: "c64u",
          httpPort: 80,
          source: ["lan-scan"],
          product: "C64 Ultimate",
          firmwareVersion: "1.1.0",
          hostname: "c64u",
          uniqueId: "5D4E12",
        },
      ];

      await page.addInitScript(
        ({ currentDeviceHostKey, candidates, override }) => {
          // Compact (Small) profile + an unreachable selected device so startup
          // discovery runs; no demo mode so the device-discovery interstitial wins.
          localStorage.setItem("c64u_display_profile_override", override);
          localStorage.setItem("c64u_startup_discovery_window_ms", "600");
          localStorage.setItem("c64u_background_rediscovery_interval_ms", "5000");
          localStorage.setItem("c64u_device_host", "127.0.0.1:1");
          localStorage.setItem(currentDeviceHostKey, "127.0.0.1:1");
          localStorage.removeItem("c64u_saved_devices:v1");
          localStorage.removeItem("c64u_base_url");
          localStorage.removeItem("c64u_password");
          localStorage.removeItem("c64u_has_password");
          localStorage.removeItem("c64u_automatic_demo_mode_enabled");
          sessionStorage.removeItem("c64u_demo_interstitial_shown");
          delete (window as Window & { __c64uExpectedBaseUrl?: unknown }).__c64uExpectedBaseUrl;
          delete (window as Window & { __c64uMockServerBaseUrl?: unknown }).__c64uMockServerBaseUrl;
          delete (window as Window & { __c64uAllowedBaseUrls?: unknown }).__c64uAllowedBaseUrls;
          delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
          (window as Window & { __c64uMockDeviceDiscovery?: unknown }).__c64uMockDeviceDiscovery = {
            candidates,
            scannedHosts: candidates.length,
            elapsedMs: 120,
            unsupported: false,
          };
        },
        {
          currentDeviceHostKey: CURRENT_DEVICE_HOST_KEY,
          candidates: discoveryCandidates,
          override: DISPLAY_PROFILE_VIEWPORTS.compact.override,
        },
      );

      await page.setViewportSize(DISPLAY_PROFILE_VIEWPORTS.compact.viewport);
      await page.goto("/", { waitUntil: "domcontentloaded" });

      const dialog = page.getByRole("dialog", { name: /Choose your C64/i });
      await expect(dialog).toBeVisible({ timeout: 15000 });
      await expect(dialog.getByText("Ultimate 64 Elite · u64")).toBeVisible();
      // Crop to the interstitial itself, not the whole screen.
      await captureScreenshot(page, testInfo, "launch/discovery/startup-autodiscovery-interstitial.png", {
        locator: dialog,
      });
    },
  );

  test(
    "capture demo mode play screenshot",
    { tag: "@screenshots" },
    async ({ page }: { page: Page }, testInfo: TestInfo) => {
      allowWarnings(testInfo, "Expected probe failures during offline discovery.");

      await page.addInitScript(
        ({ currentDeviceHostKey }: { currentDeviceHostKey: string }) => {
          localStorage.setItem("c64u_startup_discovery_window_ms", "600");
          localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
          localStorage.setItem("c64u_background_rediscovery_interval_ms", "5000");
          localStorage.setItem("c64u_device_host", "demo.invalid");
          localStorage.setItem(currentDeviceHostKey, "demo.invalid");
          localStorage.removeItem("c64u_saved_devices:v1");
          localStorage.removeItem("c64u_base_url");
          localStorage.removeItem("c64u_password");
          localStorage.removeItem("c64u_has_password");
          sessionStorage.removeItem("c64u_demo_interstitial_shown");
          delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
          delete (window as Window & { __c64uMockServerBaseUrl?: unknown }).__c64uMockServerBaseUrl;
          delete (window as Window & { __c64uExpectedBaseUrl?: unknown }).__c64uExpectedBaseUrl;
          (window as Window & { __c64uAllowedBaseUrls?: string[] }).__c64uAllowedBaseUrls = ["http://demo.invalid"];
        },
        { currentDeviceHostKey: CURRENT_DEVICE_HOST_KEY },
      );

      await page.goto("/play", { waitUntil: "domcontentloaded" });
      const demoDialog = page.getByRole("dialog", { name: /Connect your C64|Can't reach your C64/ });
      if (await demoDialog.isVisible()) {
        await demoDialog.getByRole("button", { name: /Continue in Demo Mode/ }).click();
        await expect(demoDialog).toHaveCount(0);
      }
      await waitForDemoBadge(page);
      await captureScreenshot(page, testInfo, "play/05-demo-mode.png");
    },
  );
});
