import type { ReactNode } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { ScreenActivityProvider } from "@/hooks/useScreenActivity";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HvscManager } from "@/pages/playFiles/components/HvscManager";
import { useHvscLibrary } from "@/pages/playFiles/hooks/useHvscLibrary";
import { createHvscDemoLibraryCleanup } from "@/lib/hvsc/hvscDemoLibraryCleanup";
import type { HvscState } from "@/lib/hvsc/hvscStateStore";
import { createHvscCancellationError } from "@/lib/hvsc/hvscCancellation";

const mocks = vi.hoisted(() => ({
  toastMock: vi.fn(),
  songlengthPathsMock: vi.fn(),
  addErrorLogMock: vi.fn(),
  addLogMock: vi.fn(),
  reportUserErrorMock: vi.fn(),
  createActionContextMock: vi.fn(() => ({})),
  runWithActionTraceMock: vi.fn(async (_context, fn) => await fn()),
  addHvscProgressListenerMock: vi.fn(),
  cancelHvscInstallMock: vi.fn(),
  checkForHvscUpdatesMock: vi.fn(),
  clearHvscStatusSummaryMock: vi.fn(),
  dismissHvscDownloadFailureMock: vi.fn(),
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
  resetHvscLibraryDataMock: vi.fn(),
  recoverStaleIngestionStateMock: vi.fn(),
  recordSmokeBenchmarkSnapshotMock: vi.fn(),
  markHvscUpdateCheckAtMock: vi.fn(),
  shouldCheckForHvscUpdatesMock: vi.fn(),
}));

vi.mock("@/lib/hvsc/hvscSongLengthService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hvsc/hvscSongLengthService")>()),
  exportHvscSonglengthsSnapshot: async () => ({
    pathToSeconds: mocks.songlengthPathsMock(),
    md5ToSeconds: new Map(),
  }),
}));

function InstalledHvscCard() {
  const hvsc = useHvscLibrary(true);
  return <HvscManager hvscControlsEnabled hvsc={hvsc} />;
}

const openHvscCard = () => {
  const toggle = screen.getByTestId("play-section-toggle-hvsc");
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
};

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

vi.mock("@/lib/hvsc/hvscNetworkLoss", async () => {
  const actual = await vi.importActual<typeof import("@/lib/hvsc/hvscNetworkLoss")>("@/lib/hvsc/hvscNetworkLoss");
  return {
    ...actual,
    dismissHvscDownloadFailure: (...args: unknown[]) => mocks.dismissHvscDownloadFailureMock(...args),
  };
});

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

vi.mock("@/lib/smoke/smokeMode", () => ({
  recordSmokeBenchmarkSnapshot: (...args: unknown[]) => mocks.recordSmokeBenchmarkSnapshotMock(...args),
}));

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

describe("useHvscLibrary", () => {
  let progressListener: ((event: Record<string, unknown>) => void) | null;

  beforeEach(() => {
    vi.clearAllMocks();
    progressListener = null;
    mocks.songlengthPathsMock.mockReturnValue(
      new Map([
        ["/one.sid", [30, 40]],
        ["/two.sid", [60]],
      ]),
    );
    mocks.addHvscProgressListenerMock.mockImplementation((listener: (event: Record<string, unknown>) => void) => {
      progressListener = listener;
      return Promise.resolve({ remove: vi.fn().mockResolvedValue(undefined) });
    });
    mocks.cancelHvscInstallMock.mockResolvedValue(true);
    mocks.checkForHvscUpdatesMock.mockResolvedValue({ latestVersion: 1, installedVersion: 0, requiredUpdates: [1] });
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
    mocks.recordSmokeBenchmarkSnapshotMock.mockReset();
    mocks.shouldCheckForHvscUpdatesMock.mockReturnValue(false);
  });

  it("removes a pending progress listener after unmount when registration resolves late", async () => {
    let resolveListener: ((value: { remove: () => Promise<void> }) => void) | null = null;
    const remove = vi.fn().mockResolvedValue(undefined);
    mocks.addHvscProgressListenerMock.mockImplementation(
      () =>
        new Promise<{ remove: () => Promise<void> }>((resolve) => {
          resolveListener = resolve;
        }),
    );

    const { unmount } = renderHook(() => useHvscLibrary(true));

    unmount();
    resolveListener?.({ remove });
    await Promise.resolve();
    await Promise.resolve();

    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("stays idle and skips bridge work when the HVSC bridge is unavailable", async () => {
    mocks.isHvscBridgeAvailableMock.mockReturnValue(false);
    mocks.isHvscIngestionBridgeAvailableMock.mockReturnValue(false);

    const { result } = renderHook(() => useHvscLibrary(true));

    await waitFor(() => expect(result.current.hvscAvailable).toBe(false));
    expect(result.current.hvscLibraryAvailable).toBe(false);
    expect(result.current.hvscCanIngest).toBe(false);
    expect(result.current.hvscPhase).toBe("idle");
    expect(mocks.getHvscStatusMock).not.toHaveBeenCalled();
    expect(mocks.getHvscCacheStatusMock).not.toHaveBeenCalled();
  });

  it("HARD19-026: runs no background native lifecycle when hvsc_enabled is false, even with the bridge installed", async () => {
    // Bridge present and library installed+ready — the ONLY thing that should
    // keep the hook dormant is the disabled flag. Previously status/recover/
    // hydration fired regardless of the flag (minutes of native I/O).
    mocks.isHvscBridgeAvailableMock.mockReturnValue(true);
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 42, ingestionState: "ready" }));

    renderHook(() => useHvscLibrary(false));

    // Give the effects a couple of microtasks to (not) fire.
    await Promise.resolve();
    await Promise.resolve();

    expect(mocks.getHvscStatusMock).not.toHaveBeenCalled();
    expect(mocks.recoverStaleIngestionStateMock).not.toHaveBeenCalled();
    expect(mocks.ensureHvscMetadataHydrationMock).not.toHaveBeenCalled();
  });

  it("HARD19-026: resumes the native lifecycle when hvsc_enabled flips true (re-enable path)", async () => {
    mocks.isHvscBridgeAvailableMock.mockReturnValue(true);
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 42, ingestionState: "ready" }));

    const { rerender } = renderHook(({ enabled }) => useHvscLibrary(enabled), {
      initialProps: { enabled: false },
    });
    await Promise.resolve();
    expect(mocks.getHvscStatusMock).not.toHaveBeenCalled();

    rerender({ enabled: true });

    await waitFor(() => expect(mocks.getHvscStatusMock).toHaveBeenCalled());
    await waitFor(() => expect(mocks.ensureHvscMetadataHydrationMock).toHaveBeenCalled());
  });

  it("marks stale in-progress summaries as interrupted when ingestion is no longer active", async () => {
    mocks.loadHvscStatusSummaryMock.mockImplementation(() =>
      createSummary({
        download: { status: "in-progress" },
        extraction: { status: "in-progress" },
        lastUpdatedAt: new Date(Date.now() - 60_000).toISOString(),
      }),
    );
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ ingestionState: "idle" }));

    const { result } = renderHook(() => useHvscLibrary(true));

    await waitFor(() => expect(result.current.hvscStatus).toMatchObject({ ingestionState: "idle" }));
    await waitFor(() => expect(mocks.saveHvscStatusSummaryMock).toHaveBeenCalled());
    expect(mocks.addLogMock).toHaveBeenCalledWith(
      "warn",
      "HVSC progress interrupted",
      expect.objectContaining({ ingestionState: "idle" }),
    );
    expect(result.current.hvscSummaryState).toBe("failure");
  });

  it("logs listener registration failures without crashing the hook", async () => {
    mocks.addHvscProgressListenerMock.mockRejectedValueOnce(new Error("register failed"));

    const { result } = renderHook(() => useHvscLibrary(true));

    await waitFor(() =>
      expect(mocks.addErrorLogMock).toHaveBeenCalledWith(
        "HVSC progress listener registration failed",
        expect.objectContaining({ error: "register failed" }),
      ),
    );
    expect(result.current.hvscPhase).toBe("idle");
  });

  it("auto-loads the selected folder once HVSC is installed", async () => {
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 42 }));
    mocks.getHvscFolderListingMock.mockResolvedValue({
      path: "/MUSICIANS",
      folders: ["/MUSICIANS/A", "/MUSICIANS/B"],
      songs: [{ id: 1, virtualPath: "/MUSICIANS/A/demo.sid", fileName: "demo.sid" }],
    });

    const { result } = renderHook(() => useHvscLibrary(true));

    await waitFor(() => expect(mocks.getHvscFolderListingMock).toHaveBeenCalledWith("/"));
    await waitFor(() => expect(result.current.selectedHvscFolder).toBe("/MUSICIANS"));
    expect(result.current.hvscFolders).toEqual(["/MUSICIANS/A", "/MUSICIANS/B"]);
    expect(result.current.hvscSongs).toHaveLength(1);
    expect(result.current.hvscLibraryAvailable).toBe(true);
    expect(result.current.hvscInstalled).toBe(true);
  });

  it("shows whole-library file and tune totals after an incremental HVSC ingestion", async () => {
    const baseline = createStatus({ installedVersion: 42, ingestionState: "ready" });
    const updated = {
      ...baseline,
      installedVersion: 43,
      ingestionSummary: {
        totalSongs: 1,
        ingestedSongs: 1,
        failedSongs: 0,
        songlengthSyntaxErrors: 0,
        totalSubtunes: 3,
      },
    };
    const fullLibrary = mocks.songlengthPathsMock();
    mocks.songlengthPathsMock.mockReturnValue(new Map([["/one.sid", [30, 40]]]));
    mocks.getHvscStatusMock.mockResolvedValue(baseline);
    mocks.checkForHvscUpdatesMock.mockResolvedValue({ latestVersion: 43, installedVersion: 42, requiredUpdates: [43] });
    mocks.installOrUpdateHvscMock.mockImplementationOnce(async () => {
      mocks.getHvscStatusMock.mockResolvedValue(updated);
      mocks.songlengthPathsMock.mockReturnValue(fullLibrary);
    });

    render(<InstalledHvscCard />);
    openHvscCard();
    const checkUpdates = await screen.findByRole("button", { name: "Check for HVSC updates" });
    await waitFor(() => expect(mocks.songlengthPathsMock).toHaveBeenCalled());
    fireEvent.click(checkUpdates);

    expect(await screen.findByText("HVSC #43", { selector: "p" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("hvsc-ready-source-hint")).toHaveTextContent("2 files with 3 tunes"));
  });

  it("shows tune totals for a 1.3.2 install without re-ingesting", async () => {
    mocks.getHvscStatusMock.mockResolvedValue(
      createStatus({
        installedVersion: 42,
        ingestionState: "ready",
        ingestionSummary: { totalSongs: 2, ingestedSongs: 2, failedSongs: 0, songlengthSyntaxErrors: 0 },
      }),
    );

    render(<InstalledHvscCard />);
    openHvscCard();

    await waitFor(() => expect(screen.getByTestId("hvsc-ready-source-hint")).toHaveTextContent("2 files with 3 tunes"));
    expect(mocks.ingestCachedHvscMock).not.toHaveBeenCalled();
    expect(mocks.installOrUpdateHvscMock).not.toHaveBeenCalled();
  });

  it("refreshes the open card's release date after an automatic check with no updates", async () => {
    const status = createStatus({ installedVersion: 42, ingestionState: "ready" });
    mocks.getHvscStatusMock.mockResolvedValue(status);
    mocks.shouldCheckForHvscUpdatesMock.mockReturnValue(true);
    let finishCheck: () => void = () => undefined;
    mocks.checkForHvscUpdatesMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCheck = () => {
            mocks.getHvscStatusMock.mockResolvedValue({ ...status, releaseDates: { 42: "2025-06-01" } });
            resolve({ latestVersion: 42, installedVersion: 42, requiredUpdates: [] });
          };
        }),
    );

    render(<InstalledHvscCard />);
    openHvscCard();
    await waitFor(() => expect(mocks.checkForHvscUpdatesMock).toHaveBeenCalled());
    expect(screen.getByText("HVSC #42", { selector: "p" })).toBeInTheDocument();
    await act(async () => finishCheck());

    await waitFor(() => expect(screen.getByTestId("hvsc-summary")).toHaveTextContent(/HVSC #42, released/));
  });

  it("requests a cached reinstall from the Reinstall button for an installed library", async () => {
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 42, ingestionState: "ready" }));
    mocks.getHvscCacheStatusMock.mockResolvedValue({ baselineVersion: 42, updateVersions: [] });
    render(<InstalledHvscCard />);
    openHvscCard();
    const reinstall = await screen.findByRole("button", { name: "Reinstall HVSC" });
    await waitFor(() => expect(reinstall).toBeEnabled());
    await act(async () => fireEvent.click(reinstall));
    expect(mocks.ingestCachedHvscMock).toHaveBeenCalledWith("hvsc-ingest", { reinstall: true });
  });

  it("automatically checks for HVSC updates once the installed library is ready and the cadence allows it", async () => {
    mocks.shouldCheckForHvscUpdatesMock.mockReturnValue(true);
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 42, ingestionState: "ready" }));
    mocks.checkForHvscUpdatesMock.mockResolvedValue({
      latestVersion: 43,
      installedVersion: 42,
      requiredUpdates: [43],
    });

    renderHook(() => useHvscLibrary(true));

    await waitFor(() => expect(mocks.markHvscUpdateCheckAtMock).toHaveBeenCalledTimes(1));
    expect(mocks.checkForHvscUpdatesMock).toHaveBeenCalledTimes(1);
    expect(mocks.toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "HVSC updates available",
      }),
    );
  });

  it("checks for HVSC updates again on each visit to Play, within the cadence, as when each visit mounted the page", async () => {
    mocks.shouldCheckForHvscUpdatesMock.mockReturnValue(true);
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 42, ingestionState: "ready" }));
    mocks.checkForHvscUpdatesMock.mockResolvedValue({ latestVersion: 42, installedVersion: 42, requiredUpdates: [] });
    let playOnScreen = true;
    const { rerender } = renderHook(() => useHvscLibrary(true), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <ScreenActivityProvider active={playOnScreen}>{children}</ScreenActivityProvider>
      ),
    });
    await waitFor(() => expect(mocks.checkForHvscUpdatesMock).toHaveBeenCalledTimes(1));

    playOnScreen = false;
    rerender();
    await act(async () => undefined);
    expect(mocks.checkForHvscUpdatesMock).toHaveBeenCalledTimes(1);

    playOnScreen = true;
    rerender();
    await waitFor(() => expect(mocks.checkForHvscUpdatesMock).toHaveBeenCalledTimes(2));

    mocks.shouldCheckForHvscUpdatesMock.mockReturnValue(false);
    playOnScreen = false;
    rerender();
    playOnScreen = true;
    rerender();
    await act(async () => undefined);
    expect(mocks.checkForHvscUpdatesMock).toHaveBeenCalledTimes(2);
  });

  it("drops the update notice of a check that finishes after Play was left, as it did when leaving unmounted the page", async () => {
    mocks.shouldCheckForHvscUpdatesMock.mockReturnValue(true);
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 42, ingestionState: "ready" }));
    let resolveCheck: (value: unknown) => void = () => undefined;
    mocks.checkForHvscUpdatesMock.mockImplementation(() => new Promise((resolve) => (resolveCheck = resolve)));
    let playOnScreen = true;
    const { rerender } = renderHook(() => useHvscLibrary(true), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <ScreenActivityProvider active={playOnScreen}>{children}</ScreenActivityProvider>
      ),
    });
    await waitFor(() => expect(mocks.checkForHvscUpdatesMock).toHaveBeenCalledTimes(1));
    mocks.shouldCheckForHvscUpdatesMock.mockReturnValue(false);
    playOnScreen = false;
    rerender();
    await act(async () => {
      resolveCheck({ latestVersion: 43, installedVersion: 42, requiredUpdates: [43] });
    });
    expect(mocks.toastMock).not.toHaveBeenCalledWith(expect.objectContaining({ title: "HVSC updates available" }));
  });

  it("reports folder loading failures", async () => {
    mocks.getHvscFolderListingMock.mockRejectedValueOnce(new Error("browse failed"));
    const { result } = renderHook(() => useHvscLibrary(true));

    await act(async () => {
      await result.current.loadHvscFolder("/broken");
    });

    expect(mocks.reportUserErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "HVSC_BROWSE",
        title: "HVSC browse failed",
        description: "browse failed",
      }),
    );
  });

  it("marks the automatic initial folder load as background so its failure never toasts (ERROR_POLICY §3)", async () => {
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 42 }));
    mocks.getHvscFolderListingMock.mockRejectedValueOnce(new Error("listing unavailable"));

    renderHook(() => useHvscLibrary(true));

    await waitFor(() => expect(mocks.getHvscFolderListingMock).toHaveBeenCalledWith("/"));
    await waitFor(() =>
      expect(mocks.reportUserErrorMock).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "HVSC_BROWSE",
          background: true,
        }),
      ),
    );
  });

  it("completes the install flow immediately when HVSC is already up to date", async () => {
    mocks.checkForHvscUpdatesMock.mockResolvedValue({ latestVersion: 5, installedVersion: 5, requiredUpdates: [] });
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 5 }));

    const { result } = renderHook(() => useHvscLibrary(true));

    await act(async () => {
      await result.current.handleHvscInstall();
    });

    expect(mocks.installOrUpdateHvscMock).not.toHaveBeenCalled();
    expect(mocks.toastMock).toHaveBeenCalledWith(expect.objectContaining({ title: "HVSC up to date" }));
    expect(mocks.recordSmokeBenchmarkSnapshotMock).toHaveBeenCalledWith(
      expect.objectContaining({ scenario: "install", state: "up-to-date" }),
    );
    expect(result.current.hvscSummaryState).toBe("success");
    expect(result.current.hvscPhase).toBe("ready");
  });

  it("installs HVSC updates and reports the ingestion summary", async () => {
    mocks.getHvscStatusMock.mockResolvedValue(
      createStatus({
        installedVersion: 6,
        ingestionSummary: {
          totalSongs: 100,
          ingestedSongs: 98,
          failedSongs: 2,
          songlengthSyntaxErrors: 3,
        },
      }),
    );

    const { result } = renderHook(() => useHvscLibrary(true));

    await act(async () => {
      await result.current.handleHvscInstall();
    });

    expect(mocks.installOrUpdateHvscMock).toHaveBeenCalledWith("hvsc-install");
    expect(mocks.dismissHvscDownloadFailureMock).toHaveBeenCalledTimes(1);
    expect(mocks.toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "HVSC ready",
        description: "Ready to use: Add items -> HVSC.",
      }),
    );
    expect(mocks.recordSmokeBenchmarkSnapshotMock).toHaveBeenCalledWith(
      expect.objectContaining({ scenario: "install", state: "complete" }),
    );
    expect(result.current.hvscIngestionTotalSongs).toBe(100);
    expect(result.current.hvscIngestionFailedSongs).toBe(2);
  });

  it("reports install failures and exposes the inline error", async () => {
    mocks.installOrUpdateHvscMock.mockRejectedValueOnce(new Error("download failed"));
    const { result } = renderHook(() => useHvscLibrary(true));

    await act(async () => {
      await result.current.handleHvscInstall();
    });

    expect(mocks.reportUserErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "HVSC_DOWNLOAD",
        title: "HVSC update failed",
        description: "download failed",
      }),
    );
    expect(result.current.hvscInlineError).toBe("download failed");
    expect(result.current.hvscSummaryState).toBe("failure");
  });

  // Walking out of Wi-Fi range mid-download is the phone's state: one calm notice, and no error.
  it("reports a download stopped by a lost network as a neutral notice, not an error", async () => {
    const { HVSC_NO_NETWORK_MESSAGE } = await import("@/lib/hvsc/hvscReleaseService");
    mocks.installOrUpdateHvscMock.mockRejectedValueOnce(new Error(HVSC_NO_NETWORK_MESSAGE));
    const { result } = renderHook(() => useHvscLibrary(true));

    await act(async () => {
      await result.current.handleHvscInstall();
    });

    expect(mocks.reportUserErrorMock).not.toHaveBeenCalled();
    expect(mocks.addErrorLogMock).not.toHaveBeenCalled();
    expect(mocks.toastMock).toHaveBeenCalledWith({
      title: "HVSC download stopped",
      description: HVSC_NO_NETWORK_MESSAGE,
      alwaysVisible: true,
    });
    expect(result.current.hvscInlineError).toBe(HVSC_NO_NETWORK_MESSAGE);
  });

  it("swallows structured cancelled install failures without surfacing a user error", async () => {
    mocks.installOrUpdateHvscMock.mockRejectedValueOnce(
      Object.assign(new Error("native cancellation"), { code: "HVSC_CANCELLED" }),
    );
    const { result } = renderHook(() => useHvscLibrary(true));

    await act(async () => {
      await result.current.handleHvscInstall();
    });

    expect(mocks.reportUserErrorMock).not.toHaveBeenCalled();
    expect(result.current.hvscSummaryState).toBe("failure");
    expect(result.current.hvscInlineError).toBeNull();
  });

  it("does not treat a cancellation-like install message as expected cancellation without a code", async () => {
    mocks.installOrUpdateHvscMock.mockRejectedValueOnce(new Error("cancelled by network peer"));
    const { result } = renderHook(() => useHvscLibrary(true));

    await act(async () => {
      await result.current.handleHvscInstall();
    });

    expect(mocks.reportUserErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "HVSC_DOWNLOAD",
        description: "cancelled by network peer",
      }),
    );
    expect(result.current.hvscInlineError).toBe("cancelled by network peer");
  });

  it("refuses ingest when there is no cached HVSC data", async () => {
    const { result } = renderHook(() => useHvscLibrary(true));

    await act(async () => {
      await result.current.handleHvscIngest();
    });

    expect(mocks.toastMock).toHaveBeenCalledWith(expect.objectContaining({ title: "HVSC cache missing" }));
    expect(mocks.ingestCachedHvscMock).not.toHaveBeenCalled();
  });

  it("ingests cached HVSC data when a cache baseline exists", async () => {
    mocks.getHvscCacheStatusMock.mockResolvedValue({ baselineVersion: 3, updateVersions: [] });
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 3 }));

    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(result.current.hvscCanIngest).toBe(true));

    await act(async () => {
      await result.current.handleHvscIngest();
    });

    expect(mocks.ingestCachedHvscMock).toHaveBeenCalledWith("hvsc-ingest", undefined);
    expect(mocks.toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "HVSC ready", description: "Ready to use: Add items -> HVSC." }),
    );
    expect(mocks.recordSmokeBenchmarkSnapshotMock).toHaveBeenCalledWith(
      expect.objectContaining({ scenario: "ingest", state: "complete" }),
    );
  });

  it("starts the full install flow when HVSC is first requested without cached data", async () => {
    const { result } = renderHook(() => useHvscLibrary(true));

    await act(async () => {
      await result.current.runHvscPreparation();
    });

    expect(mocks.installOrUpdateHvscMock).toHaveBeenCalledWith("hvsc-install");
    expect(mocks.ingestCachedHvscMock).not.toHaveBeenCalled();
  });

  it("retries indexing from the cached archive after an ingest failure", async () => {
    mocks.getHvscStatusMock.mockResolvedValue(
      createStatus({
        installedVersion: 0,
        ingestionState: "error",
        ingestionError: "metadata failed",
      }),
    );
    mocks.loadHvscStatusSummaryMock.mockImplementation(() =>
      createSummary({
        extraction: {
          status: "success",
          filesExtracted: 10,
          totalFiles: 10,
          durationMs: 1000,
        },
        metadata: {
          status: "failure",
          errorMessage: "metadata failed",
        },
        lastUpdatedAt: new Date().toISOString(),
      }),
    );

    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(result.current.hvscPreparationState).toBe("ERROR"));

    await act(async () => {
      await result.current.retryHvscPreparation();
    });

    expect(mocks.ingestCachedHvscMock).toHaveBeenCalledWith("hvsc-ingest", undefined);
    expect(mocks.installOrUpdateHvscMock).not.toHaveBeenCalled();
  });

  it("does not restart preparation after the library is already ready", async () => {
    mocks.getHvscStatusMock.mockResolvedValue(
      createStatus({
        installedVersion: 7,
        ingestionState: "ready",
      }),
    );

    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(result.current.hvscPreparationState).toBe("READY"));

    await act(async () => {
      await result.current.runHvscPreparation();
    });

    expect(mocks.installOrUpdateHvscMock).not.toHaveBeenCalled();
    expect(mocks.ingestCachedHvscMock).not.toHaveBeenCalled();
  });

  it("cancels in-progress work and tolerates status refresh failures afterwards", async () => {
    mocks.loadHvscStatusSummaryMock.mockImplementation(() =>
      createSummary({
        download: { status: "in-progress" },
        extraction: { status: "in-progress" },
      }),
    );
    mocks.getHvscStatusMock.mockRejectedValueOnce(new Error("status refresh failed"));

    const { result } = renderHook(() => useHvscLibrary(true));

    await act(async () => {
      await result.current.handleHvscCancel();
    });

    expect(mocks.cancelHvscInstallMock).toHaveBeenCalledWith("hvsc-install");
    expect(mocks.addErrorLogMock).toHaveBeenCalledWith(
      "HVSC status fetch failed",
      expect.objectContaining({ error: "status refresh failed" }),
    );
    expect(mocks.toastMock).toHaveBeenCalledWith({ title: "HVSC update canceled" });
    expect(result.current.hvscInlineError).toBe("Canceled");
    expect(result.current.hvscDownloadStatus).toBe("idle");
    expect(result.current.hvscExtractionStatus).toBe("idle");
  });

  it("reports cancel failures", async () => {
    mocks.cancelHvscInstallMock.mockRejectedValueOnce(new Error("cancel failed"));
    const { result } = renderHook(() => useHvscLibrary(true));

    await act(async () => {
      await result.current.handleHvscCancel();
    });

    expect(mocks.reportUserErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "HVSC_CANCEL",
        title: "Cancel failed",
        description: "cancel failed",
      }),
    );
  });

  it("resets the cached library data and clears transient progress state", async () => {
    mocks.loadHvscStatusSummaryMock.mockImplementation(() =>
      createSummary({
        download: { status: "failure", errorMessage: "old error" },
        extraction: { status: "success", filesExtracted: 10 },
        lastUpdatedAt: new Date().toISOString(),
      }),
    );
    const { result } = renderHook(() => useHvscLibrary(true));

    await act(async () => {
      await result.current.handleHvscReset();
    });

    expect(mocks.resetHvscLibraryDataMock).toHaveBeenCalledTimes(1);
    expect(mocks.clearHvscStatusSummaryMock).toHaveBeenCalledTimes(1);
    expect(result.current.hvscDownloadStatus).toBe("idle");
    expect(result.current.hvscExtractionStatus).toBe("idle");
    expect(result.current.hvscInlineError).toBeNull();
    expect(result.current.selectedHvscFolder).toBe("/");
    expect(result.current.hvscSongs).toEqual([]);
    expect(mocks.toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "HVSC reset",
        description: "The cached HVSC archives and indexed library were removed.",
      }),
    );
  });

  it("derives download, extraction, and failure state from progress events", async () => {
    const { result } = renderHook(() => useHvscLibrary(true));

    await waitFor(() => expect(progressListener).not.toBeNull());

    act(() => {
      progressListener?.({
        stage: "download",
        percent: 25,
        downloadedBytes: 50,
        totalBytes: 200,
        elapsedTimeMs: 500,
        message: "Downloading HVSC",
      });
    });

    await waitFor(() => expect(result.current.hvscDownloadStatus).toBe("in-progress"));
    expect(result.current.hvscDownloadPercent).toBe(25);
    expect(result.current.hvscActionLabel).toBe("Downloading HVSC");

    act(() => {
      progressListener?.({
        stage: "songlengths",
        percent: 50,
        processedCount: 4,
        totalCount: 8,
        elapsedTimeMs: 1500,
        message: "Loading songlengths",
        archiveName: "Songlengths.txt",
      });
    });

    await waitFor(() => expect(result.current.hvscPhase).toBe("index"));
    expect(result.current.hvscSummaryFilesExtracted).toBe(4);
    expect(result.current.hvscExtractionPercent).toBe(50);
    expect(mocks.addLogMock).toHaveBeenCalledWith(
      "info",
      "HVSC songlengths source loaded",
      expect.objectContaining({ archiveName: "Songlengths.txt" }),
    );

    act(() => {
      progressListener?.({
        stage: "error",
        errorType: "network-timeout",
        errorCause: "socket timeout",
      });
    });

    await waitFor(() => expect(result.current.hvscSummaryState).toBe("failure"));
    expect(result.current.hvscSummaryFailureLabel).toBe("Network error");
    expect(result.current.hvscPhase).toBe("failed");

    act(() => {
      progressListener?.({ stage: "complete" });
    });

    await waitFor(() => expect(result.current.hvscDownloadStatus).toBe("success"));
    expect(result.current.hvscExtractionStatus).toBe("success");
  });

  it("filters visible folders case-insensitively", async () => {
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 9 }));
    mocks.getHvscFolderListingMock.mockResolvedValue({
      path: "/",
      folders: ["/DEMOS", "/Games", "/MUSICIANS"],
      songs: [],
    });

    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(result.current.hvscFolders).toHaveLength(3));

    act(() => {
      result.current.setHvscFolderFilter("ga");
    });

    expect(result.current.hvscVisibleFolders).toEqual(["/Games"]);
  });

  it("drops the installed version and folders when leaving Demo Mode removes its library while the page is open", async () => {
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 84, ingestionState: "ready" }));
    mocks.getHvscFolderListingMock.mockResolvedValue({ path: "/", folders: ["/MUSICIANS"], songs: [] });
    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(result.current.hvscFolders).toEqual(["/MUSICIANS"]));
    expect(result.current.hvscStatus?.installedVersion).toBe(84);

    mocks.getHvscStatusMock.mockResolvedValue(createStatus());
    const demoLibrary = { installedVersion: 84, librarySource: "demo" } as HvscState;
    const cleanup = createHvscDemoLibraryCleanup({
      getConnectionState: () => "OFFLINE_NO_DEMO",
      isSimulatedReleaseActive: () => false,
      isIngestionActive: () => false,
      loadState: () => demoLibrary,
      removeLibrary: async () => undefined,
      triggers: [],
    });
    await act(async () => {
      await cleanup.evaluate();
    });

    await waitFor(() => expect(result.current.hvscStatus?.installedVersion).toBe(0));
    expect(result.current.hvscInstalled).toBe(false);
    expect(result.current.hvscFolders).toEqual([]);
    expect(mocks.loadHvscStatusSummaryMock).toHaveBeenCalledTimes(2);
  });

  it("does not start the install when Stop is pressed while the update check is still running", async () => {
    let resolveCheck: ((value: unknown) => void) | null = null;
    mocks.checkForHvscUpdatesMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCheck = resolve;
        }),
    );
    const { result } = renderHook(() => useHvscLibrary(true));
    let installPromise: Promise<unknown> | null = null;
    act(() => {
      installPromise = result.current.handleHvscInstall();
    });
    await waitFor(() => expect(resolveCheck).not.toBeNull());

    await act(async () => {
      await result.current.handleHvscCancel();
    });
    await act(async () => {
      resolveCheck!({ latestVersion: 1, installedVersion: 0, requiredUpdates: [1] });
      await installPromise;
    });

    expect(mocks.installOrUpdateHvscMock).not.toHaveBeenCalled();
    expect(mocks.toastMock).not.toHaveBeenCalledWith(expect.objectContaining({ title: "HVSC ready" }));
  });

  it("reports a Stop during the update check as canceled although no ingestion was running yet", async () => {
    let resolveCheck: ((value: unknown) => void) | null = null;
    mocks.checkForHvscUpdatesMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCheck = resolve;
        }),
    );
    mocks.cancelHvscInstallMock.mockResolvedValue(false);
    const { result } = renderHook(() => useHvscLibrary(true));
    let installPromise: Promise<unknown> | null = null;
    act(() => {
      installPromise = result.current.handleHvscInstall();
    });
    await waitFor(() => expect(resolveCheck).not.toBeNull());

    await act(async () => {
      await result.current.handleHvscCancel();
    });
    await act(async () => {
      resolveCheck!({ latestVersion: 1, installedVersion: 0, requiredUpdates: [1] });
      await installPromise;
    });

    expect(mocks.toastMock).toHaveBeenCalledWith({ title: "HVSC update canceled" });
    expect(result.current.hvscInlineError).toBe("Canceled");
  });

  it("reports a Stop as canceled when the ingest it stopped ended before the cancel round trip returned", async () => {
    mocks.getHvscCacheStatusMock.mockResolvedValue({ baselineVersion: 3, updateVersions: [] });
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 3, ingestionState: "ready" }));
    let rejectIngest: (error: Error) => void = () => undefined;
    mocks.ingestCachedHvscMock.mockImplementation(() => new Promise((_, reject) => (rejectIngest = reject)));
    mocks.cancelHvscInstallMock.mockImplementation(async () => {
      rejectIngest(createHvscCancellationError());
      await Promise.resolve();
      return true;
    });
    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(result.current.hvscCanIngest).toBe(true));
    let ingest: Promise<void> = Promise.resolve();
    act(() => {
      ingest = result.current.handleHvscIngest();
    });
    await waitFor(() => expect(mocks.ingestCachedHvscMock).toHaveBeenCalled());

    await act(async () => {
      await result.current.handleHvscCancel();
      await ingest;
    });

    expect(mocks.toastMock).toHaveBeenCalledWith({ title: "HVSC update canceled" });
    expect(result.current.hvscInlineError).toBe("Canceled");
  });

  it("does not report a Stop as a cancellation when the operation had already finished", async () => {
    mocks.cancelHvscInstallMock.mockResolvedValue(false);
    mocks.getHvscStatusMock.mockResolvedValue(createStatus({ installedVersion: 85, ingestionState: "ready" }));
    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(result.current.hvscPreparationState).toBe("READY"));

    await act(async () => {
      await result.current.handleHvscCancel();
    });

    expect(mocks.toastMock).not.toHaveBeenCalledWith({ title: "HVSC update canceled" });
    expect(result.current.hvscInlineError).toBeNull();
    expect(result.current.hvscPreparationState).toBe("READY");
  });

  it("reports a fresh install canceled during indexing as an indexing stop, not a failed download", async () => {
    let rejectInstall: ((error: unknown) => void) | null = null;
    mocks.installOrUpdateHvscMock.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectInstall = reject;
        }),
    );
    const { result } = renderHook(() => useHvscLibrary(true));
    await waitFor(() => expect(progressListener).not.toBeNull());
    let installPromise: Promise<unknown> | null = null;
    act(() => {
      installPromise = result.current.handleHvscInstall();
    });
    await waitFor(() => expect(rejectInstall).not.toBeNull());
    act(() => {
      progressListener?.({ stage: "download", percent: 100, downloadedBytes: 200, totalBytes: 200 });
    });
    act(() => {
      progressListener?.({ stage: "archive_extraction", percent: 10, processedCount: 1, totalCount: 10 });
    });
    await waitFor(() => expect(result.current.hvscDownloadStatus).toBe("success"));

    await act(async () => {
      await result.current.handleHvscCancel();
    });
    await act(async () => {
      rejectInstall!(Object.assign(new Error("HVSC update canceled"), { code: "HVSC_CANCELLED" }));
      await installPromise;
    });

    expect(result.current.hvscDownloadStatus).toBe("success");
    expect(result.current.hvscPreparationFailedPhase).toBe("ingest");
  });
});
