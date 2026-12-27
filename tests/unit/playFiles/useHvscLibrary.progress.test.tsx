/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHvscLibrary } from "@/pages/playFiles/hooks/useHvscLibrary";

const mocks = vi.hoisted(() => ({
  toastMock: vi.fn(),
  addErrorLogMock: vi.fn(),
  addLogMock: vi.fn(),
  reportUserErrorMock: vi.fn(),
  createActionContextMock: vi.fn(() => ({})),
  runWithActionTraceMock: vi.fn(async (_context, fn) => await fn()),
  addHvscProgressListenerMock: vi.fn(),
  cancelHvscInstallMock: vi.fn(),
  checkForHvscUpdatesMock: vi.fn(),
  clearHvscStatusSummaryMock: vi.fn(),
  getDefaultHvscStatusSummaryMock: vi.fn(),
  getHvscCacheStatusMock: vi.fn(),
  getHvscFolderListingMock: vi.fn(),
  ensureHvscMetadataHydrationMock: vi.fn(),
  getHvscSongMock: vi.fn(),
  getHvscStatusMock: vi.fn(),
  loadHvscRootMock: vi.fn(),
  loadHvscStatusSummaryMock: vi.fn(),
  saveHvscStatusSummaryMock: vi.fn(),
  ingestCachedHvscMock: vi.fn(),
  installOrUpdateHvscMock: vi.fn(),
  isHvscBridgeAvailableMock: vi.fn(),
  isHvscIngestionBridgeAvailableMock: vi.fn(),
  markHvscUpdateCheckAtMock: vi.fn(),
  resetHvscLibraryDataMock: vi.fn(),
  recoverStaleIngestionStateMock: vi.fn(),
  shouldCheckForHvscUpdatesMock: vi.fn(),
}));

vi.mock("@/hooks/use-toast", () => ({
  toast: (...args: unknown[]) => mocks.toastMock(...args),
}));

vi.mock("@/lib/logging", () => ({
  addErrorLog: (...args: unknown[]) => mocks.addErrorLogMock(...args),
  addLog: (...args: unknown[]) => mocks.addLogMock(...args),
}));

vi.mock("@/lib/uiErrors", () => ({
  clearToastForSuccessfulOperation: vi.fn(),
  reportUserError: (...args: unknown[]) => mocks.reportUserErrorMock(...args),
}));

vi.mock("@/lib/tracing/actionTrace", () => ({
  createActionContext: (...args: unknown[]) => mocks.createActionContextMock(...args),
  runWithActionTrace: (...args: unknown[]) => mocks.runWithActionTraceMock(...args),
}));

vi.mock("@/lib/hvsc", async () => {
  const actual = await vi.importActual<typeof import("@/lib/hvsc")>("@/lib/hvsc");
  return {
    ...actual,
    addHvscProgressListener: (...args: unknown[]) => mocks.addHvscProgressListenerMock(...args),
    cancelHvscInstall: (...args: unknown[]) => mocks.cancelHvscInstallMock(...args),
    checkForHvscUpdates: (...args: unknown[]) => mocks.checkForHvscUpdatesMock(...args),
    clearHvscStatusSummary: (...args: unknown[]) => mocks.clearHvscStatusSummaryMock(...args),
    ensureHvscMetadataHydration: (...args: unknown[]) => mocks.ensureHvscMetadataHydrationMock(...args),
    getDefaultHvscStatusSummary: (...args: unknown[]) => mocks.getDefaultHvscStatusSummaryMock(...args),
    getHvscCacheStatus: (...args: unknown[]) => mocks.getHvscCacheStatusMock(...args),
    getHvscFolderListing: (...args: unknown[]) => mocks.getHvscFolderListingMock(...args),
    getHvscSong: (...args: unknown[]) => mocks.getHvscSongMock(...args),
    getHvscStatus: (...args: unknown[]) => mocks.getHvscStatusMock(...args),
    loadHvscRoot: (...args: unknown[]) => mocks.loadHvscRootMock(...args),
    loadHvscStatusSummary: (...args: unknown[]) => mocks.loadHvscStatusSummaryMock(...args),
    saveHvscStatusSummary: (...args: unknown[]) => mocks.saveHvscStatusSummaryMock(...args),
    ingestCachedHvsc: (...args: unknown[]) => mocks.ingestCachedHvscMock(...args),
    installOrUpdateHvsc: (...args: unknown[]) => mocks.installOrUpdateHvscMock(...args),
    isHvscBridgeAvailable: (...args: unknown[]) => mocks.isHvscBridgeAvailableMock(...args),
    isHvscIngestionBridgeAvailable: (...args: unknown[]) => mocks.isHvscIngestionBridgeAvailableMock(...args),
    resetHvscLibraryData: (...args: unknown[]) => mocks.resetHvscLibraryDataMock(...args),
    recoverStaleIngestionState: (...args: unknown[]) => mocks.recoverStaleIngestionStateMock(...args),
  };
});

vi.mock("@/lib/hvsc/hvscReleaseService", async () => {
  const actual = await vi.importActual<typeof import("@/lib/hvsc/hvscReleaseService")>("@/lib/hvsc/hvscReleaseService");
  return {
    ...actual,
    markHvscUpdateCheckAt: (...args: unknown[]) => mocks.markHvscUpdateCheckAtMock(...args),
    shouldCheckForHvscUpdates: (...args: unknown[]) => mocks.shouldCheckForHvscUpdatesMock(...args),
  };
});

type SummaryStatus = "idle" | "in-progress" | "success" | "failure";

const createSummary = (
  overrides: Partial<{
    download: Record<string, unknown>;
    extraction: Record<string, unknown>;
    metadata: Record<string, unknown>;
    lastUpdatedAt: string | null;
  }> = {},
) => ({
  download: {
    status: "idle" as SummaryStatus,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    errorCategory: null,
    errorMessage: null,
    downloadedBytes: null,
    totalBytes: null,
    sizeBytes: null,
    ...overrides.download,
  },
  extraction: {
    status: "idle" as SummaryStatus,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    errorCategory: null,
    errorMessage: null,
    filesExtracted: null,
    totalFiles: null,
    ...overrides.extraction,
  },
  metadata: {
    status: "idle" as SummaryStatus,
    stateToken: null,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    processedSongs: null,
    totalSongs: null,
    percent: null,
    lastFile: null,
    errorCount: null,
    errorMessage: null,
    ...overrides.metadata,
  },
  lastUpdatedAt: null,
  ...overrides,
});

const createStatus = (
  overrides: Partial<{
    installedVersion: number;
    ingestionState: string;
    ingestionError: string | null;
    ingestionSummary: {
      totalSongs: number;
      ingestedSongs: number;
      failedSongs: number;
      songlengthSyntaxErrors: number;
    } | null;
  }> = {},
) => ({
  installedVersion: 0,
  ingestionState: "idle",
  ingestionError: null,
  ingestionSummary: null,
  ...overrides,
});

describe("useHvscLibrary progress coverage", () => {
  let progressListener: ((event: Record<string, unknown>) => void) | null;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    progressListener = null;
    mocks.addHvscProgressListenerMock.mockImplementation((listener: (event: Record<string, unknown>) => void) => {
      progressListener = listener;
      return Promise.resolve({ remove: vi.fn().mockResolvedValue(undefined) });
    });
    mocks.cancelHvscInstallMock.mockResolvedValue(true);
    mocks.checkForHvscUpdatesMock.mockResolvedValue({ latestVersion: 85, installedVersion: 0, requiredUpdates: [85] });
    mocks.clearHvscStatusSummaryMock.mockResolvedValue(undefined);
    mocks.getDefaultHvscStatusSummaryMock.mockImplementation(() => createSummary());
    mocks.getHvscCacheStatusMock.mockResolvedValue({ baselineVersion: null, updateVersions: [] });
    mocks.getHvscFolderListingMock.mockResolvedValue({ path: "/", folders: [], songs: [] });
    mocks.ensureHvscMetadataHydrationMock.mockResolvedValue(undefined);
    mocks.getHvscStatusMock.mockResolvedValue(createStatus());
    mocks.loadHvscRootMock.mockReturnValue({ ready: false });
    mocks.loadHvscStatusSummaryMock.mockImplementation(() => createSummary());
    mocks.ingestCachedHvscMock.mockResolvedValue(undefined);
    mocks.installOrUpdateHvscMock.mockResolvedValue(undefined);
    mocks.isHvscBridgeAvailableMock.mockReturnValue(true);
    mocks.isHvscIngestionBridgeAvailableMock.mockReturnValue(true);
    mocks.markHvscUpdateCheckAtMock.mockReset();
    mocks.resetHvscLibraryDataMock.mockResolvedValue(undefined);
    mocks.shouldCheckForHvscUpdatesMock.mockReturnValue(false);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("forwards download progress events into the derived UI state", async () => {
    const { result } = renderHook(() => useHvscLibrary(true));

    await waitFor(() => expect(progressListener).not.toBeNull());

    act(() => {
      progressListener?.({
        stage: "download",
        percent: 25,
        downloadedBytes: 250,
        totalBytes: 1000,
        elapsedTimeMs: 500,
        currentFile: "HVSC.7z",
        message: "Downloading HVSC…",
      });
    });

    await waitFor(() => expect(result.current.hvscDownloadStatus).toBe("in-progress"));
    expect(result.current.hvscStage).toBe("download");
    expect(result.current.hvscActionLabel).toBe("Downloading HVSC…");
    expect(result.current.hvscCurrentFile).toBe("HVSC.7z");
    expect(result.current.hvscDownloadPercent).toBe(25);
    expect(result.current.hvscDownloadBytes).toBe(250);
    expect(result.current.hvscDownloadTotalBytes).toBe(1000);
    expect(result.current.hvscPhase).toBe("download");
  });

  // On a Pixel 4 a download cut at 15% left the panel reading "Files extracted: 1" with nothing unpacked.
  it("does not count archives found for download as extracted files", async () => {
    mocks.installOrUpdateHvscMock.mockImplementation(() => new Promise<void>(() => undefined));
    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(progressListener).not.toBeNull());

    act(() => {
      void result.current.handleHvscInstall();
    });
    await waitFor(() => expect(result.current.hvscPhase).toBe("download"));
    act(() => {
      progressListener?.({ stage: "archive_discovery", processedCount: 0, totalCount: 1 });
      progressListener?.({ stage: "archive_discovery", processedCount: 1, totalCount: 1, archiveName: "hvsc-85.7z" });
      progressListener?.({ stage: "download", percent: 15, downloadedBytes: 150, totalBytes: 1000 });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    expect(result.current.hvscDownloadPercent).toBe(15);
    expect(result.current.hvscSummaryFilesExtracted).toBeNull();
  });

  it("takes the file total from an extraction event that reports only the total", async () => {
    mocks.installOrUpdateHvscMock.mockImplementation(() => new Promise<void>(() => undefined));
    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(progressListener).not.toBeNull());

    act(() => {
      void result.current.handleHvscInstall();
    });
    await waitFor(() => expect(result.current.hvscPhase).toBe("download"));
    act(() => {
      progressListener?.({ processedCount: 5, totalCount: 9 });
      progressListener?.({ stage: "sid_enumeration", totalCount: 120 });
    });

    await waitFor(() => expect(result.current.hvscExtractionTotalFiles).toBe(120));
    expect(result.current.hvscSummaryFilesExtracted).not.toBe(5);
  });

  it("keeps stale progress non-terminal while native ingestion is still active", async () => {
    mocks.loadHvscStatusSummaryMock.mockReturnValue(
      createSummary({
        download: {
          status: "in-progress",
          startedAt: new Date(Date.now() - 30000).toISOString(),
        },
        lastUpdatedAt: new Date(Date.now() - 20000).toISOString(),
      }),
    );
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ ingestionState: "installing" }));

    const { result } = renderHook(() => useHvscLibrary(true));

    await waitFor(() => expect(result.current.hvscActionLabel).toBe("HVSC operation still running…"));
    expect(result.current.hvscDownloadStatus).toBe("in-progress");
    expect(result.current.hvscSummaryState).not.toBe("failure");
    expect(mocks.addLogMock).toHaveBeenCalledWith(
      "info",
      "HVSC progress stale while work is still active",
      expect.objectContaining({
        ingestionState: "installing",
        downloadStatus: "in-progress",
      }),
    );
  });

  // A real HVSC install on a Pixel 4 logged this 52 times in two seconds: the effect runs on every status
  // update, and the summary stays quiet for the whole indexing phase.
  it("notes a quiet but active install once, not on every status update", async () => {
    mocks.loadHvscStatusSummaryMock.mockReturnValue(
      createSummary({
        extraction: { status: "in-progress", startedAt: new Date(Date.now() - 30000).toISOString() },
        lastUpdatedAt: new Date(Date.now() - 20000).toISOString(),
      }),
    );
    // A fresh status object on every read, as the native side answers during an install.
    mocks.getHvscStatusMock.mockImplementation(async () => createStatus({ ingestionState: "installing" }));

    const { result, rerender } = renderHook(({ enabled }) => useHvscLibrary(enabled), {
      initialProps: { enabled: true },
    });
    await waitFor(() => expect(result.current.hvscActionLabel).toBe("HVSC operation still running…"));
    for (let render = 0; render < 5; render += 1) {
      rerender({ enabled: false });
      rerender({ enabled: true });
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(mocks.getHvscStatusMock.mock.calls.length).toBeGreaterThan(3);

    const staleNotes = mocks.addLogMock.mock.calls.filter(
      (call: unknown[]) => call[1] === "HVSC progress stale while work is still active",
    );
    expect(staleNotes).toHaveLength(1);
  });

  it("reflects download, extraction, indexing, and ready phases during install", async () => {
    let resolveInstall: (() => void) | null = null;
    mocks.installOrUpdateHvscMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveInstall = resolve;
        }),
    );
    mocks.getHvscStatusMock
      .mockResolvedValueOnce(createStatus())
      .mockResolvedValueOnce(createStatus({ installedVersion: 85 }));

    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(progressListener).not.toBeNull());

    act(() => {
      void result.current.handleHvscInstall();
    });

    await waitFor(() => expect(result.current.hvscPhase).toBe("download"));

    act(() => {
      progressListener?.({
        stage: "archive_extraction",
        percent: 40,
        processedCount: 4,
        totalCount: 10,
        elapsedTimeMs: 1500,
        message: "Extracting archive",
      });
    });
    await waitFor(() => expect(result.current.hvscPhase).toBe("extract"));

    act(() => {
      progressListener?.({
        stage: "songlengths",
        percent: 70,
        processedCount: 7,
        totalCount: 10,
        elapsedTimeMs: 2200,
        message: "Building media index",
      });
    });
    await waitFor(() => expect(result.current.hvscPhase).toBe("index"));

    act(() => {
      progressListener?.({ stage: "complete", message: "Done" });
      resolveInstall?.();
    });

    await waitFor(() => expect(result.current.hvscPhase).toBe("ready"));
    expect(result.current.hvscSummaryState).toBe("success");
    expect(result.current.hvscExtractionStatus).toBe("success");
  });

  it("surfaces metadata hydration progress in the shared HVSC state", async () => {
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 85, ingestionState: "ready" }));

    const { result } = renderHook(() => useHvscLibrary(true));

    await waitFor(() => expect(progressListener).not.toBeNull());

    act(() => {
      progressListener?.({
        stage: "sid_metadata_hydration",
        statusToken: "running",
        processedCount: 12,
        totalCount: 60,
        percent: 20,
        message: "HVSC META 12/60 running",
      });
    });

    await waitFor(() => expect(result.current.hvscPhase).toBe("index"));
    expect(result.current.hvscMetadataProgressLabel).toBe("HVSC META 12/60 running");
  });

  it("keeps a stage reporting its own 100% from being read as the install finishing", async () => {
    const { result } = renderHook(() => useHvscLibrary(true));

    await waitFor(() => expect(progressListener).not.toBeNull());

    act(() => {
      progressListener?.({
        stage: "sid_metadata_hydration",
        processedCount: 60,
        totalCount: 60,
        percent: 100,
        message: "HVSC META 60/60 running",
      });
    });

    await waitFor(() => expect(result.current.hvscPreparationState).toBe("INGESTING"));
    // A stage at its own 100% is one stage finishing, not the install. The state is what says whether
    // the library is usable, and it still reads INGESTING; the stage percentage is scoped to the
    // running step and belongs to it alone.
    expect(result.current.hvscStagePercent).toBe(100);
    expect(result.current.hvscPreparationState).not.toBe("READY");
  });

  it("shows each step only the percentage that step reported while a native install moves through them", async () => {
    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(progressListener).not.toBeNull());
    const emit = (event: Record<string, unknown>) => act(() => progressListener?.({ message: "", ...event }));

    emit({ stage: "archive_extraction", processedCount: 1000, totalCount: 1000, percent: 100 });
    await waitFor(() => expect(result.current.hvscStageStep).toBe("unpack"));
    expect(result.current.hvscStagePercent).toBe(100);

    emit({ stage: "sid_enumeration", processedCount: 0 });
    await waitFor(() => expect(result.current.hvscStageStep).toBe("scan"));
    expect(result.current.hvscStagePercent).toBeNull();
    expect(result.current.hvscStageTotal).toBeNull();

    emit({ stage: "database_insertion", processedCount: 200, totalCount: 800, percent: 25 });
    await waitFor(() => expect(result.current.hvscStagePercent).toBe(25));
    expect(result.current.hvscStageDone).toBe(200);
    expect(result.current.hvscStageTotal).toBe(800);

    emit({ stage: "songlengths" });
    await waitFor(() => expect(result.current.hvscStageStep).toBe("details"));
    expect(result.current.hvscStagePercent).toBeNull();

    emit({ stage: "sid_metadata_hydration", processedCount: 0, totalCount: 60, percent: 0, statusToken: "queued" });
    await waitFor(() => expect(result.current.hvscStageStep).toBe("analyze"));
    expect(result.current.hvscStagePercent).toBe(0);
  });

  it("shows no step percentage once the stage no longer belongs to a step", async () => {
    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(progressListener).not.toBeNull());

    act(() =>
      progressListener?.({ stage: "archive_extraction", processedCount: 5, totalCount: 5, percent: 100, message: "" }),
    );
    await waitFor(() => expect(result.current.hvscStagePercent).toBe(100));

    act(() => progressListener?.({ stage: "archive_discovery", message: "Looking for the archive" }));
    await waitFor(() => expect(result.current.hvscStage).toBe("archive_discovery"));
    expect(result.current.hvscStagePercent).toBeNull();
  });

  it("treats database insertion as indexing progress instead of falling back to extract", async () => {
    let resolveInstall: (() => void) | null = null;
    mocks.installOrUpdateHvscMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveInstall = resolve;
        }),
    );
    mocks.getHvscStatusMock
      .mockResolvedValueOnce(createStatus())
      .mockResolvedValueOnce(createStatus({ installedVersion: 85 }));

    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(progressListener).not.toBeNull());

    act(() => {
      void result.current.handleHvscInstall();
    });

    await waitFor(() => expect(result.current.hvscPhase).toBe("download"));

    act(() => {
      progressListener?.({
        stage: "database_insertion",
        percent: 82,
        processedCount: 82,
        totalCount: 100,
        elapsedTimeMs: 4800,
        message: "Building SID index",
      });
    });

    await waitFor(() => expect(result.current.hvscPhase).toBe("index"));
    expect(result.current.hvscExtractionPercent).toBe(82);

    act(() => {
      progressListener?.({ stage: "complete", message: "Done" });
      resolveInstall?.();
    });

    await waitFor(() => expect(result.current.hvscPhase).toBe("ready"));
  });

  it("resets to idle on cancel and ignores throttled progress that arrives afterwards", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useHvscLibrary(true));

    await act(async () => {
      await Promise.resolve();
    });
    expect(progressListener).not.toBeNull();

    act(() => {
      progressListener?.({
        stage: "download",
        percent: 10,
        downloadedBytes: 10,
        totalBytes: 100,
        elapsedTimeMs: 100,
        message: "Downloading HVSC",
      });
    });
    expect(result.current.hvscDownloadStatus).toBe("in-progress");

    act(() => {
      progressListener?.({
        stage: "download",
        percent: 75,
        downloadedBytes: 75,
        totalBytes: 100,
        elapsedTimeMs: 200,
        message: "Still downloading",
      });
    });

    await act(async () => {
      await result.current.handleHvscCancel();
    });

    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(result.current.hvscDownloadStatus).toBe("idle");
    expect(result.current.hvscExtractionStatus).toBe("idle");
    expect(result.current.hvscDownloadPercent).toBeNull();
    expect(result.current.hvscStage).toBeNull();

    act(() => {
      progressListener?.({
        stage: "download",
        percent: 90,
        downloadedBytes: 90,
        totalBytes: 100,
        elapsedTimeMs: 250,
        message: "Late event",
      });
      vi.advanceTimersByTime(200);
    });

    expect(result.current.hvscDownloadStatus).toBe("idle");
    expect(result.current.hvscDownloadPercent).toBeNull();
    expect(result.current.hvscActionLabel).toBeNull();
  });

  it("still applies background metadata hydration progress after an update was canceled", async () => {
    const { result } = renderHook(() => useHvscLibrary(true));
    await act(async () => {
      await Promise.resolve();
    });
    expect(progressListener).not.toBeNull();

    await act(async () => {
      await result.current.handleHvscCancel();
    });

    act(() => {
      progressListener?.({
        stage: "sid_metadata_hydration",
        statusToken: "done",
        ingestionId: "hvsc-metadata-hydration",
        processedCount: 10,
        totalCount: 10,
        percent: 100,
        elapsedTimeMs: 50,
      });
    });

    expect(result.current.hvscStatusSummary.metadata.status).toBe("success");
    expect(result.current.hvscStatusSummary.metadata.processedSongs).toBe(10);
  });

  it("shows update-in-progress state when required updates are available", async () => {
    let resolveInstall: (() => void) | null = null;
    mocks.checkForHvscUpdatesMock.mockResolvedValue({ latestVersion: 85, installedVersion: 84, requiredUpdates: [85] });
    mocks.installOrUpdateHvscMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveInstall = resolve;
        }),
    );
    mocks.getHvscStatusMock
      .mockResolvedValueOnce(createStatus({ installedVersion: 84 }))
      .mockResolvedValueOnce(createStatus({ installedVersion: 85 }));

    const { result } = renderHook(() => useHvscLibrary(true));

    act(() => {
      void result.current.handleHvscInstall();
    });

    await waitFor(() => expect(result.current.hvscUpdating).toBe(true));
    await waitFor(() => expect(result.current.hvscActionLabel).toBe("Applying updates…"));
    expect(mocks.installOrUpdateHvscMock).toHaveBeenCalledWith("hvsc-install");
    expect(result.current.hvscPhase).toBe("download");

    act(() => {
      resolveInstall?.();
    });
    await waitFor(() => expect(result.current.hvscUpdating).toBe(false));
  });

  it("recovers stale ingestion state on mount", async () => {
    renderHook(() => useHvscLibrary(true));

    await waitFor(() => expect(mocks.recoverStaleIngestionStateMock).toHaveBeenCalledTimes(1));
  });
});
