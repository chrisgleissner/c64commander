/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Filesystem } from "@capacitor/filesystem";
import { Capacitor } from "@capacitor/core";
import {
  addHvscProgressListener,
  applyIngestionFailureAndThrow,
  applyIngestionSuccess,
  buildIngestionFailureMessage,
  cancelHvscInstall,
  checkForHvscUpdates,
  recoverStaleIngestionState,
  getHvscCacheStatus,
  getHvscFolderListing,
  getHvscSong,
  getHvscDurationByMd5Seconds,
  installOrUpdateHvsc,
  ingestCachedHvsc,
  resetHvscLibraryData,
} from "@/lib/hvsc/hvscIngestionRuntime";
import { isUpdateApplied, loadHvscState, updateHvscState } from "@/lib/hvsc/hvscStateStore";
import { HVSC_NO_NETWORK_MESSAGE, fetchLatestHvscVersions } from "@/lib/hvsc/hvscReleaseService";
import { getHvscDurationByMd5, getHvscSongByVirtualPath, listHvscFolder } from "@/lib/hvsc/hvscFilesystem";
import { getHvscIngestionRuntimeState } from "@/lib/hvsc/hvscIngestionRuntimeSupport";
import { beginHvscInstallGuard, endHvscInstallGuard } from "@/lib/hvsc/hvscInstallGuard";
import {
  deleteLibraryFile,
  resetLibraryRoot,
  resetSonglengthsCache,
  writeLibraryFile,
  readCachedArchiveMarker,
  createLibraryStagingDir,
  writeStagingFile,
  promoteLibraryStagingDir,
  cleanupStaleStagingDir,
} from "@/lib/hvsc/hvscFilesystem";
import { extractArchiveEntries } from "@/lib/hvsc/hvscArchiveExtraction";
import { addErrorLog, addLog } from "@/lib/logging";
import { getHvscSonglengthsStats, reloadHvscSonglengthsOnConfigChange } from "@/lib/hvsc/hvscSongLengthService";
import { applyIngestedSidHeaders, discardIngestedSidHeaderIndex } from "@/lib/hvsc/hvscIngestedSidHeaders";

const nativeProgressListenerRemove = vi.hoisted(() => vi.fn(async () => undefined));
const nativeHvscPlugin = vi.hoisted(() => ({
  ingestHvsc: vi.fn(async () => ({
    totalEntries: 1,
    songsIngested: 1,
    songsDeleted: 0,
    deletedVirtualPaths: [],
    failedSongs: 0,
    failedPaths: [],
    songlengthFilesWritten: 0,
    metadataRows: 1,
    metadataUpserts: 1,
    metadataDeletes: 0,
    archiveBytes: 10,
  })),
  cancelIngestion: vi.fn(async () => undefined),
  getStorageBudget: vi.fn(async () => ({
    availableBytes: 8 * 1024 * 1024 * 1024,
    libraryPresent: false,
  })),
  addListener: vi.fn(async () => ({ remove: nativeProgressListenerRemove })),
}));

const browseIndexMutable = vi.hoisted(() => ({
  upsertSong: vi.fn(),
  deleteSong: vi.fn(),
  finalize: vi.fn(async () => undefined),
}));

if (!(vi as typeof vi & { mocked?: <T>(value: T) => T }).mocked) {
  (vi as typeof vi & { mocked: <T>(value: T) => T }).mocked = (value) => value;
}

vi.mock("@capacitor/filesystem", () => ({
  Directory: { Data: "DATA" },
  Filesystem: {
    readdir: vi.fn(),
    readFile: vi.fn(),
    stat: vi.fn(),
    downloadFile: vi.fn(),
  },
}));

vi.mock("@capacitor/core", () => ({
  registerPlugin: vi.fn(() => nativeHvscPlugin),
  Capacitor: {
    isNativePlatform: vi.fn(),
    isPluginAvailable: vi.fn(() => false),
  },
}));

vi.mock("@/lib/hvsc/hvscFilesystem", () => ({
  MAX_BRIDGE_READ_BYTES: 5 * 1024 * 1024,
  ensureHvscDirs: vi.fn(async () => undefined),
  getHvscCacheDir: vi.fn(() => "hvsc/cache"),
  listHvscFolder: vi.fn(),
  getHvscSongByVirtualPath: vi.fn(),
  getHvscDurationByMd5: vi.fn(),
  resetLibraryRoot: vi.fn(),
  writeLibraryFile: vi.fn(),
  deleteLibraryFile: vi.fn(),
  resetSonglengthsCache: vi.fn(),
  writeCachedArchive: vi.fn(),
  deleteCachedArchive: vi.fn(),
  deleteCachedArchivePart: vi.fn(async () => undefined),
  readCachedArchiveMarker: vi.fn(async () => ({
    version: 5,
    type: "baseline",
  })),
  writeCachedArchiveMarker: vi.fn(),
  createLibraryStagingDir: vi.fn(async () => undefined),
  writeStagingFile: vi.fn(),
  promoteLibraryStagingDir: vi.fn(async () => undefined),
  cleanupStaleStagingDir: vi.fn(async () => undefined),
  resetHvscCache: vi.fn(async () => undefined),
  // STIL is stored beside the library and is cleared with it, so a reset touches this too.
  resetStilStore: vi.fn(async () => undefined),
  writeStilFile: vi.fn(async () => undefined),
  readStilFile: vi.fn(async () => null),
}));

vi.mock("@/lib/hvsc/hvscInstallGuard", () => ({
  beginHvscInstallGuard: vi.fn(async () => undefined),
  endHvscInstallGuard: vi.fn(async () => undefined),
}));

vi.mock("@/lib/hvsc/hvscStateStore", () => ({
  loadHvscState: vi.fn(),
  markUpdateApplied: vi.fn(),
  updateHvscState: vi.fn((patch) => patch),
  isUpdateApplied: vi.fn(() => false),
}));

vi.mock("@/lib/hvsc/hvscStatusStore", () => ({
  loadHvscStatusSummary: vi.fn(() => ({
    download: { status: "idle" },
    extraction: { status: "idle" },
    lastUpdatedAt: new Date(0).toISOString(),
  })),
  saveHvscStatusSummary: vi.fn(),
  updateHvscStatusSummaryFromEvent: vi.fn(),
  getDefaultHvscStatusSummary: vi.fn(() => ({
    download: { status: "idle" },
    extraction: { status: "idle" },
    metadata: { status: "idle", stateToken: null },
    lastUpdatedAt: null,
  })),
}));

vi.mock("@/lib/hvsc/hvscArchiveExtraction", () => ({
  extractArchiveEntries: vi.fn(),
}));

vi.mock("@/lib/hvsc/hvscSongLengthService", () => ({
  reloadHvscSonglengthsOnConfigChange: vi.fn(async () => undefined),
  getHvscSubtuneCount: vi.fn(() => 0),
  getHvscSonglengthsStats: vi.fn(() => ({
    backendStats: { rejectedLines: 0 },
  })),
}));

vi.mock("@/lib/hvsc/hvscReleaseService", () => ({
  HVSC_NO_NETWORK_MESSAGE: "No internet connection. HVSC downloads from the internet.",
  buildHvscBaselineUrl: vi.fn(() => "https://example.com/HVSC_84-all-of-them.7z"),
  buildHvscUpdateUrl: vi.fn(() => "https://example.com/HVSC_Update_84.7z"),
  fetchLatestHvscVersions: vi.fn(),
}));

vi.mock("@/lib/sid/sidUtils", () => ({
  base64ToUint8: vi.fn(() => new Uint8Array()),
  parseSidHeaderMetadata: vi.fn(() => ({
    magicId: "PSID",
    version: 2,
    songs: 1,
    startSong: 1,
    clock: "unknown",
    sid1Model: "unknown",
    sid2Model: null,
    sid3Model: null,
    sid2Adress: null,
    sid2Address: null,
    name: "demo",
    author: "unknown",
    released: "",
    rsidValid: null,
    parserWarnings: [],
  })),
  buildSidTrackSubsongs: vi.fn(() => [{ songNr: 1, isDefault: true }]),
}));

vi.mock("@/lib/hvsc/hvscIngestedSidHeaders", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hvsc/hvscIngestedSidHeaders")>()),
  applyIngestedSidHeaders: vi.fn(async () => undefined),
  discardIngestedSidHeaderIndex: vi.fn(async () => undefined),
}));

vi.mock("@/lib/hvsc/hvscBrowseIndexStore", () => ({
  createHvscBrowseIndexMutable: vi.fn(async () => browseIndexMutable),
  clearHvscBrowseIndexSnapshot: vi.fn(async () => undefined),
}));

vi.mock("@/lib/logging", () => ({
  addErrorLog: vi.fn(),
  addLog: vi.fn(),
}));

describe("hvscIngestionRuntime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Filesystem.readdir).mockResolvedValue({
      files: ["hvsc-baseline-5.complete.json"],
    });
    vi.mocked(Filesystem.readFile).mockResolvedValue({ data: "AA==" } as any);
    vi.mocked(Filesystem.stat).mockResolvedValue({
      size: 123,
      type: "file",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    });
    vi.mocked(updateHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    vi.mocked(readCachedArchiveMarker).mockResolvedValue({
      version: 5,
      type: "baseline",
    } as any);
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    vi.mocked(deleteLibraryFile).mockResolvedValue(undefined as any);
    const runtimeState = getHvscIngestionRuntimeState();
    runtimeState.activeIngestionRunning = false;
    runtimeState.cancelTokens.clear();
    runtimeState.nativeListenersByToken.clear();
    if (!globalThis.crypto) {
      (globalThis as typeof globalThis & { crypto?: Crypto }).crypto = {
        randomUUID: () => "uuid",
      } as Crypto;
    }
  });

  afterEach(() => {
    // vitest environment cleanup handled by reset/restore calls above.
  });

  it("skips cached ingest when no newer archives exist", async () => {
    const events: Array<{ message?: string }> = [];
    const listener = await addHvscProgressListener((event) => {
      events.push(event);
    });

    const status = await ingestCachedHvsc("token");
    await listener.remove();

    expect(status.installedVersion).toBe(5);
    expect(events.some((event) => event.message === "No new HVSC archives to ingest")).toBe(true);
  });

  it("re-extracts the installed baseline from cache when explicitly reinstalling", async () => {
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    await ingestCachedHvsc("token-reinstall", { reinstall: true });

    expect(extractArchiveEntries).toHaveBeenCalledOnce();
    expect(writeStagingFile).toHaveBeenCalled();
    expect(promoteLibraryStagingDir).toHaveBeenCalled();
  });

  it("summarizes cached archive versions", async () => {
    vi.mocked(Filesystem.readdir).mockResolvedValue({
      files: [
        "hvsc-baseline-84.complete.json",
        "hvsc-update-85.complete.json",
        { name: "hvsc-update-86.complete.json" },
      ],
    } as any);

    const status = await getHvscCacheStatus();

    expect(status.baselineVersion).toBe(84);
    expect(status.updateVersions).toEqual([85, 86]);
  });

  it("returns empty cache status when cache directory is missing", async () => {
    vi.mocked(Filesystem.readdir).mockRejectedValue(new Error("no dir"));

    const status = await getHvscCacheStatus();

    expect(status).toEqual({ baselineVersion: null, updateVersions: [] });
  });

  it("calculates required update versions", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 84,
      updateVersion: 86,
    } as any);
    vi.mocked(updateHvscState).mockReturnValue({ installedVersion: 84 } as any);

    const result = await checkForHvscUpdates();

    expect(result.requiredUpdates).toEqual([85, 86]);
  });

  it("returns folder listings from the HVSC filesystem", async () => {
    vi.mocked(listHvscFolder).mockResolvedValue({
      path: "/ROOT",
      folders: [{ path: "/ROOT/DEMOS", name: "DEMOS" }],
      songs: [],
    } as any);

    const listing = await getHvscFolderListing("/ROOT");

    expect(listing.folders).toHaveLength(1);
  });

  it("resolves HVSC songs by virtual path", async () => {
    vi.mocked(getHvscSongByVirtualPath).mockResolvedValue({
      id: 1,
      title: "Demo",
      path: "/demo.sid",
      data: new Uint8Array([1, 2, 3]),
    } as any);

    const song = await getHvscSong({ virtualPath: "/demo.sid" });

    expect(song.title).toBe("Demo");
  });

  it("throws when HVSC song is missing", async () => {
    vi.mocked(getHvscSongByVirtualPath).mockResolvedValue(null as any);

    await expect(getHvscSong({ virtualPath: "/missing.sid" })).rejects.toThrow("Song not found");
    await expect(getHvscSong({})).rejects.toThrow("Song not found");
  });

  it("passes through duration lookups", async () => {
    vi.mocked(getHvscDurationByMd5).mockResolvedValue(120);

    await expect(getHvscDurationByMd5Seconds("abc")).resolves.toBe(120);
  });

  it("allows cancellation tokens to be reused", async () => {
    const runtimeState = getHvscIngestionRuntimeState();
    runtimeState.activeIngestionRunning = true;
    runtimeState.cancelTokens.set("token-1", { cancelled: false });

    await expect(cancelHvscInstall("token-1")).resolves.toBe(true);
    await expect(cancelHvscInstall("token-1")).resolves.toBe(true);
    expect(runtimeState.cancelTokens.get("token-1")?.cancelled).toBe(true);
  });

  it("does not overwrite ready state when cancel is requested while idle", async () => {
    await cancelHvscInstall("idle-token");

    expect(updateHvscState).not.toHaveBeenCalledWith(
      expect.objectContaining({ ingestionState: "idle", ingestionError: "Canceled" }),
    );
    expect(addLog).toHaveBeenCalledWith(
      "info",
      "HVSC cancel ignored; no active ingestion",
      expect.objectContaining({ token: "idle-token" }),
    );
  });

  it("installs baseline from cached archive without downloading", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(updateHvscState).mockReturnValue({
      ingestionState: "ready",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEnumerate, onProgress, onEntry }) => {
      onEnumerate?.(3);
      onProgress?.(1, 3);
      await onEntry?.("HVSC/DELETE.TXT", new TextEncoder().encode("demo.sid\n"));
      await onEntry?.("HVSC/C64Music/songlengths.txt", new TextEncoder().encode("demo.sid=0:30"));
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    await installOrUpdateHvsc("token-install");

    expect(createLibraryStagingDir).toHaveBeenCalled();
    expect(writeStagingFile).toHaveBeenCalled();
    expect(promoteLibraryStagingDir).toHaveBeenCalled();
    expect(resetLibraryRoot).not.toHaveBeenCalled();
    expect(deleteLibraryFile).toHaveBeenCalledWith("/demo.sid");
    expect(resetSonglengthsCache).toHaveBeenCalled();
    // Baseline install commits installedVersion only after this reload, so discovery must
    // be forced past the install-state gate — otherwise the just-written Songlengths.md5 is
    // never loaded and every HVSC song falls back to the default playlist duration.
    expect(reloadHvscSonglengthsOnConfigChange).toHaveBeenCalledWith({ force: true });
    const transitions = vi
      .mocked(addLog)
      .mock.calls.filter((call) => call[1] === "HVSC pipeline transition")
      .map((call) => (call[2] as { toState?: string })?.toState);
    expect(transitions).toEqual(["DOWNLOADING", "DOWNLOADED", "EXTRACTING", "EXTRACTED", "INGESTING", "READY"]);
    const summaryPatch = vi
      .mocked(updateHvscState)
      .mock.calls.find((call) => (call[0] as any)?.ingestionSummary)?.[0] as any;
    expect(summaryPatch?.ingestionSummary?.ingestedSongs).toBe(1);
    expect(summaryPatch?.ingestionSummary?.failedSongs).toBe(0);
    expect(browseIndexMutable.upsertSong).toHaveBeenCalled();
    expect(browseIndexMutable.finalize).toHaveBeenCalled();
    // HARD9-046: browseIndex.finalize() (persists fileName/sidMetadata parsed
    // during extraction) must commit before the songlengths reload, whose
    // projection sync merges durations onto that persisted state - reversed,
    // finalize()'s duration-less snapshot would clobber the durations the
    // songlengths reload had just written.
    expect(vi.mocked(browseIndexMutable.finalize).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(reloadHvscSonglengthsOnConfigChange).mock.invocationCallOrder[0]!,
    );
  });

  it("fails ingestion when a SID cannot be written", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/ok.sid", new Uint8Array([1, 2, 3]));
      await onEntry?.("HVSC/C64Music/Demo/fail.sid", new Uint8Array([4, 5, 6]));
    });
    vi.mocked(writeStagingFile).mockImplementation(async (path: string) => {
      if (path.toLowerCase().endsWith("/demo/fail.sid")) {
        throw new Error("disk full");
      }
    });

    await expect(installOrUpdateHvsc("token-fail-write")).rejects.toThrow(/could not be ingested/i);
    const patchWithSummary = vi
      .mocked(updateHvscState)
      .mock.calls.map((call) => call[0] as any)
      .find((patch) => patch?.ingestionSummary?.failedSongs === 1);
    expect(patchWithSummary?.ingestionState).toBe("error");
    expect(patchWithSummary?.ingestionSummary?.ingestedSongs).toBe(1);
    expect(patchWithSummary?.ingestionSummary?.totalSongs).toBe(2);
  });

  it("keeps ingestion ready when only songlength syntax errors occur", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/ok.sid", new Uint8Array([1, 2, 3]));
    });
    vi.mocked(getHvscSonglengthsStats).mockReturnValue({
      backendStats: { rejectedLines: 3 },
    } as any);

    await installOrUpdateHvsc("token-syntax");

    const summaryPatch = vi
      .mocked(updateHvscState)
      .mock.calls.map((call) => call[0] as any)
      .find((patch) => patch?.ingestionSummary?.songlengthSyntaxErrors === 3);
    expect(summaryPatch?.ingestionState).toBe("ready");
    expect(summaryPatch?.ingestionSummary?.failedSongs).toBe(0);
  });

  // An install that stopped because the phone has no network is the phone's state, not a fault.
  it("logs an install stopped by a missing network at info rather than as an error", async () => {
    vi.mocked(fetchLatestHvscVersions).mockRejectedValueOnce(new Error(HVSC_NO_NETWORK_MESSAGE));

    await expect(installOrUpdateHvsc("token-no-network")).rejects.toThrow(HVSC_NO_NETWORK_MESSAGE);

    expect(vi.mocked(addLog)).toHaveBeenCalledWith("info", "HVSC install/update failed", expect.anything());
    expect(vi.mocked(addLog)).not.toHaveBeenCalledWith("error", "HVSC install/update failed", expect.anything());
    expect(vi.mocked(addErrorLog)).not.toHaveBeenCalledWith("HVSC install/update failed", expect.anything());
  });

  it("fails ingestion when songlength reload fails", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/ok.sid", new Uint8Array([1, 2, 3]));
    });
    vi.mocked(reloadHvscSonglengthsOnConfigChange).mockRejectedValueOnce(new Error("reload failed"));

    await expect(installOrUpdateHvsc("token-reload-fail")).rejects.toThrow("reload failed");
  });

  it("records full deletion failure manifest and throws summarized error", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    const deletionList = Array.from({ length: 11 }, (_, index) => `demo-${index + 1}.sid`).join("\n");
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/DELETE.TXT", new TextEncoder().encode(deletionList));
    });
    vi.mocked(deleteLibraryFile).mockRejectedValue(new Error("cannot delete"));

    await expect(installOrUpdateHvsc("token-deletion-fail")).rejects.toThrow(/cleanup failed/i);
    expect(vi.mocked(addErrorLog)).toHaveBeenCalledWith(
      "HVSC deletion manifest",
      expect.objectContaining({
        failureCount: 11,
        failedPaths: expect.arrayContaining(["/demo-1.sid", "/demo-11.sid"]),
      }),
    );
  });

  it("escalates repeated cached archive stat failures to diagnostics", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(Filesystem.readdir).mockResolvedValue({
      files: ["hvsc-baseline-5.complete.json"],
    } as any);
    vi.mocked(readCachedArchiveMarker).mockResolvedValue({
      version: 5,
      type: "baseline",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    let statCall = 0;
    vi.mocked(Filesystem.stat).mockImplementation(async () => {
      statCall += 1;
      if (statCall % 2 === 0) {
        throw new Error("cache stat failed");
      }
      return { size: 123, type: "file" } as any;
    });

    await ingestCachedHvsc("token-cache-a");
    await ingestCachedHvsc("token-cache-b");

    expect(vi.mocked(addErrorLog)).toHaveBeenCalledWith(
      "HVSC cache health degraded",
      expect.objectContaining({
        archiveName: "hvsc-baseline-5",
        failureCount: 2,
      }),
    );
    expect(nativeProgressListenerRemove).toHaveBeenCalled();
  });

  it("downloads archives via fetch when cache is missing", async () => {
    const originalEnv = process.env.VITE_ENABLE_TEST_PROBES;
    process.env.VITE_ENABLE_TEST_PROBES = "1";
    const originalFetch = globalThis.fetch;
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({ done: false, value: new Uint8Array([1, 2]) })
        .mockResolvedValueOnce({ done: true, value: undefined }),
    };
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { get: () => "2" },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { get: () => "2" },
        body: { getReader: () => reader },
        arrayBuffer: async () => new Uint8Array([1, 2]).buffer,
      });

    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(Filesystem.stat).mockRejectedValue(new Error("missing"));
    vi.mocked(readCachedArchiveMarker).mockResolvedValue(null as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    await installOrUpdateHvsc("token-download");

    expect(globalThis.fetch).toHaveBeenCalled();

    if (originalFetch) {
      globalThis.fetch = originalFetch;
    } else {
      delete (globalThis as { fetch?: typeof fetch }).fetch;
    }
    if (originalEnv === undefined) {
      delete process.env.VITE_ENABLE_TEST_PROBES;
    } else {
      process.env.VITE_ENABLE_TEST_PROBES = originalEnv;
    }
  });

  it("emits incremental download progress during streaming fetch", async () => {
    const originalEnv = process.env.VITE_ENABLE_TEST_PROBES;
    process.env.VITE_ENABLE_TEST_PROBES = "1";
    const originalFetch = globalThis.fetch;
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({ done: false, value: new Uint8Array([1, 2]) })
        .mockResolvedValueOnce({ done: false, value: new Uint8Array([3, 4]) })
        .mockResolvedValueOnce({ done: true, value: undefined }),
    };
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { get: () => "4" },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: { get: () => "4" },
        body: { getReader: () => reader },
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      });

    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      baselineDates: { 5: "2026-12-24" },
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(Filesystem.stat).mockRejectedValue(new Error("missing"));
    vi.mocked(readCachedArchiveMarker).mockResolvedValue(null as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    const progressEvents: Array<{ downloadedBytes?: number | null }> = [];
    const archiveRelease = vi.fn();
    const listener = await addHvscProgressListener((event) => {
      if (event.archiveRelease) archiveRelease(event.archiveRelease);
      if (event.stage === "download") {
        progressEvents.push({ downloadedBytes: event.downloadedBytes ?? null });
      }
    });

    await installOrUpdateHvsc("token-download-progress");
    await listener.remove();

    expect(archiveRelease).toHaveBeenCalledWith({ type: "baseline", version: 5, date: "2026-12-24" });
    expect(progressEvents.length).toBeGreaterThan(1);
    expect(progressEvents[0]?.downloadedBytes ?? 0).toBeLessThan(progressEvents.at(-1)?.downloadedBytes ?? 0);

    if (originalFetch) {
      globalThis.fetch = originalFetch;
    } else {
      delete (globalThis as { fetch?: typeof fetch }).fetch;
    }
    if (originalEnv === undefined) {
      delete process.env.VITE_ENABLE_TEST_PROBES;
    } else {
      process.env.VITE_ENABLE_TEST_PROBES = originalEnv;
    }
  });

  it("skips install when already up to date", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);

    const status = await installOrUpdateHvsc("token-noop");

    expect(status.installedVersion).toBe(5);
  });

  it("uses native download when available", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => "1024" },
    });
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(Filesystem.stat).mockRejectedValue(new Error("missing"));
    vi.mocked(readCachedArchiveMarker).mockResolvedValue(null as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    await installOrUpdateHvsc("token-native");

    expect(Filesystem.downloadFile).toHaveBeenCalled();

    if (originalFetch) {
      globalThis.fetch = originalFetch;
    } else {
      delete (globalThis as { fetch?: typeof fetch }).fetch;
    }
  });

  it("refuses to start a baseline install when the device lacks room for the extracted library", async () => {
    const originalFetch = globalThis.fetch;
    // 90 MB compressed. The measured HVSC baseline expands to roughly 5.5x its
    // archive on disk, so this install needs several hundred MB more than the
    // 300 MB the device reports free.
    const archiveBytes = 90 * 1024 * 1024;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => String(archiveBytes) },
    });
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    nativeHvscPlugin.getStorageBudget.mockResolvedValueOnce({
      availableBytes: 300 * 1024 * 1024,
      libraryPresent: false,
    });
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(Filesystem.stat).mockRejectedValue(new Error("missing"));
    vi.mocked(readCachedArchiveMarker).mockResolvedValue(null as any);

    await expect(installOrUpdateHvsc("token-no-space")).rejects.toThrow(/not enough free space/i);
    // The point of the gate is that the user is told before the transfer, not
    // after waiting for it.
    expect(Filesystem.downloadFile).not.toHaveBeenCalled();

    if (originalFetch) {
      globalThis.fetch = originalFetch;
    } else {
      delete (globalThis as { fetch?: typeof fetch }).fetch;
    }
  });

  it("holds the install guard across a whole install and releases it when the install finishes", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => "1024" },
    });
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(Filesystem.stat).mockRejectedValue(new Error("missing"));
    vi.mocked(readCachedArchiveMarker).mockResolvedValue(null as any);
    // The JS extraction path, so the guard can be observed while the archive is being read.
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(false);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      expect(beginHvscInstallGuard).toHaveBeenCalledTimes(1);
      expect(endHvscInstallGuard).not.toHaveBeenCalled();
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    await installOrUpdateHvsc("token-guard");

    expect(extractArchiveEntries).toHaveBeenCalled();
    expect(beginHvscInstallGuard).toHaveBeenCalledTimes(1);
    expect(endHvscInstallGuard).toHaveBeenCalledTimes(1);

    if (originalFetch) {
      globalThis.fetch = originalFetch;
    } else {
      delete (globalThis as { fetch?: typeof fetch }).fetch;
    }
  });

  it("releases the install guard when the install fails", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockRejectedValue(new Error("release feed unreachable"));

    await expect(installOrUpdateHvsc("token-guard-fail")).rejects.toThrow("release feed unreachable");

    expect(beginHvscInstallGuard).toHaveBeenCalledTimes(1);
    expect(endHvscInstallGuard).toHaveBeenCalledTimes(1);
  });

  it("holds the install guard across ingestion of an already cached archive", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(readCachedArchiveMarker).mockResolvedValue({
      version: 5,
      type: "baseline",
    } as any);
    // The JS extraction path, so the guard can be observed while the archive is being read.
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(false);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      expect(beginHvscInstallGuard).toHaveBeenCalledTimes(1);
      expect(endHvscInstallGuard).not.toHaveBeenCalled();
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    await ingestCachedHvsc("token-guard-cached");

    expect(extractArchiveEntries).toHaveBeenCalled();
    expect(beginHvscInstallGuard).toHaveBeenCalledTimes(1);
    expect(endHvscInstallGuard).toHaveBeenCalledTimes(1);
  });

  it("falls back to non-native extraction when native 7z method is unsupported", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(Filesystem.stat).mockResolvedValue({ size: 123, type: "file" } as any);
    nativeHvscPlugin.ingestHvsc.mockRejectedValueOnce(
      new Error(
        "HVSC 7z method chain [3, 4, 1] is unsupported by Android native extraction; retry will use the non-native fallback extractor",
      ),
    );
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    await installOrUpdateHvsc("token-native-fallback");

    expect(nativeHvscPlugin.ingestHvsc).toHaveBeenCalled();
    expect(vi.mocked(extractArchiveEntries)).toHaveBeenCalled();
    expect(vi.mocked(addLog)).toHaveBeenCalledWith(
      "warn",
      "HVSC native ingestion unsupported; falling back to non-native extractor",
      expect.objectContaining({ archiveName: "hvsc-baseline-5.7z" }),
    );
  });

  it("throws re-download message and deletes corrupt archive when native ingestHvsc returns corrupt error", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(Filesystem.stat).mockResolvedValue({ size: 123, type: "file" } as any);
    nativeHvscPlugin.ingestHvsc.mockRejectedValueOnce(
      new Error("HVSC archive is corrupt or truncated; please re-download"),
    );

    const { deleteCachedArchive } = await import("@/lib/hvsc/hvscFilesystem");

    await expect(installOrUpdateHvsc("token-corrupt")).rejects.toThrow(/corrupt or truncated.*re-download/i);
    expect(vi.mocked(deleteCachedArchive)).toHaveBeenCalledWith("hvsc-baseline-5.7z");
  });

  it("treats raw 'offset bytes must be larger/equal zero' IOException as corrupt archive error", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(Filesystem.stat).mockResolvedValue({ size: 123, type: "file" } as any);
    nativeHvscPlugin.ingestHvsc.mockRejectedValueOnce(new Error("offset bytes must be larger equal zero"));

    const { deleteCachedArchive } = await import("@/lib/hvsc/hvscFilesystem");

    await expect(installOrUpdateHvsc("token-offset-bytes")).rejects.toThrow(/corrupt or truncated.*re-download/i);
    expect(vi.mocked(deleteCachedArchive)).toHaveBeenCalledWith("hvsc-baseline-5.7z");
  });

  it("deletes corrupt cached archive during ingestCachedHvsc and rethrows", async () => {
    vi.mocked(Filesystem.readdir).mockResolvedValue({
      files: ["hvsc-baseline-5.complete.json"],
    } as any);
    vi.mocked(readCachedArchiveMarker).mockResolvedValue({
      version: 5,
      type: "baseline",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(Filesystem.stat).mockResolvedValue({ size: 123, type: "file" } as any);
    nativeHvscPlugin.ingestHvsc.mockRejectedValueOnce(
      new Error("HVSC archive is corrupt or truncated; please re-download"),
    );

    const { deleteCachedArchive } = await import("@/lib/hvsc/hvscFilesystem");
    vi.mocked(deleteCachedArchive).mockClear();

    await expect(ingestCachedHvsc("token-corrupt-cached")).rejects.toThrow();
    expect(vi.mocked(deleteCachedArchive)).toHaveBeenCalledWith(expect.stringContaining("hvsc-baseline-5"));
  });

  const SID_HEADER_INDEX = "hvsc/index/ingested-sid-headers.json";

  const prepareNativeIngestWithSidHeaderIndex = (
    beforeNativeIngestReturns: () => Promise<unknown> = async () => {},
  ) => {
    vi.mocked(Filesystem.readdir).mockResolvedValue({ files: ["hvsc-baseline-5.complete.json"] } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(Filesystem.stat).mockResolvedValue({ size: 123, type: "file" } as any);
    nativeHvscPlugin.ingestHvsc.mockImplementationOnce(async () => {
      await beforeNativeIngestReturns();
      return {
        totalEntries: 1,
        songsIngested: 1,
        songsDeleted: 0,
        deletedVirtualPaths: [],
        failedSongs: 0,
        failedPaths: [],
        songlengthFilesWritten: 1,
        metadataRows: 1,
        metadataUpserts: 0,
        metadataDeletes: 0,
        archiveBytes: 10,
        sidHeaderIndexPath: SID_HEADER_INDEX,
      } as Awaited<ReturnType<typeof nativeHvscPlugin.ingestHvsc>>;
    });
  };

  it("hands the SID header index a native ingest wrote to the browse index once Songlengths have listed its songs", async () => {
    prepareNativeIngestWithSidHeaderIndex();

    await ingestCachedHvsc("token-native-sid-headers");

    expect(nativeHvscPlugin.ingestHvsc).toHaveBeenCalledTimes(1);
    expect(applyIngestedSidHeaders).toHaveBeenCalledWith(SID_HEADER_INDEX, expect.any(Function), expect.any(Function));
    expect(vi.mocked(applyIngestedSidHeaders).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(reloadHvscSonglengthsOnConfigChange).mock.invocationCallOrder[0],
    );
    expect(discardIngestedSidHeaderIndex).toHaveBeenCalledWith(SID_HEADER_INDEX);
    expect(vi.mocked(discardIngestedSidHeaderIndex).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(applyIngestedSidHeaders).mock.invocationCallOrder[0],
    );
  });

  it("reports the song lengths and the SID header pass as their own steps before it announces completion", async () => {
    // After the native ingest resolved, loading the song lengths and applying the header index took
    // about 7 s on a Pixel 4 with no progress events, and the install showed the extraction as still
    // running with a falling rate.
    prepareNativeIngestWithSidHeaderIndex();
    vi.mocked(applyIngestedSidHeaders).mockImplementationOnce(async (_path, _cancelled, onProgress) => {
      onProgress?.(0, 1_000);
      onProgress?.(500, 1_000);
      onProgress?.(1_000, 1_000);
    });
    const events: Array<{ stage: string; statusToken?: string; processedCount?: number; totalCount?: number }> = [];
    const listener = await addHvscProgressListener((event) => {
      events.push(event);
    });

    await ingestCachedHvsc("token-native-tail-progress");
    await listener.remove();

    const tail = events
      .filter((event) => ["songlengths", "sid_metadata_hydration", "complete"].includes(event.stage))
      .map((event) => [event.stage, event.statusToken, event.processedCount, event.totalCount]);
    expect(tail).toEqual([
      ["songlengths", undefined, undefined, undefined],
      ["sid_metadata_hydration", "queued", 0, 1_000],
      ["sid_metadata_hydration", "running", 500, 1_000],
      ["sid_metadata_hydration", "done", 1_000, 1_000],
      ["complete", undefined, undefined, undefined],
    ]);
  });

  it("deletes the SID header index when the ingest is cancelled after the native step", async () => {
    prepareNativeIngestWithSidHeaderIndex(() => cancelHvscInstall("token-cancel-after-native"));

    await expect(ingestCachedHvsc("token-cancel-after-native")).rejects.toMatchObject({ code: "HVSC_CANCELLED" });

    expect(applyIngestedSidHeaders).not.toHaveBeenCalled();
    expect(discardIngestedSidHeaderIndex).toHaveBeenCalledWith(SID_HEADER_INDEX);
  });

  it("deletes the SID header index when the Songlengths reload after the native step fails", async () => {
    prepareNativeIngestWithSidHeaderIndex();
    vi.mocked(reloadHvscSonglengthsOnConfigChange).mockRejectedValueOnce(new Error("reload failed"));

    await expect(ingestCachedHvsc("token-native-reload-fail")).rejects.toThrow("reload failed");

    expect(applyIngestedSidHeaders).not.toHaveBeenCalled();
    expect(discardIngestedSidHeaderIndex).toHaveBeenCalledWith(SID_HEADER_INDEX);
  });

  it("stops applying the SID header index once the ingest is cancelled, and still deletes it", async () => {
    prepareNativeIngestWithSidHeaderIndex();
    vi.mocked(applyIngestedSidHeaders).mockImplementationOnce(async (_path, throwIfCancelled) => {
      await cancelHvscInstall("token-cancel-during-apply");
      throwIfCancelled?.();
    });

    await expect(ingestCachedHvsc("token-cancel-during-apply")).rejects.toMatchObject({ code: "HVSC_CANCELLED" });

    expect(discardIngestedSidHeaderIndex).toHaveBeenCalledWith(SID_HEADER_INDEX);
    expect(vi.mocked(updateHvscState).mock.calls).not.toContainEqual([
      expect.objectContaining({ ingestionState: "ready" }),
    ]);
  });

  it("rejects cached ingest when baseline is missing", async () => {
    vi.mocked(Filesystem.readdir).mockResolvedValue({ files: [] } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);

    await expect(ingestCachedHvsc("token-missing")).rejects.toThrow("No cached HVSC archives available");
  });

  it("ingests cached baseline and updates", async () => {
    vi.mocked(Filesystem.readdir).mockResolvedValue({
      files: ["hvsc-baseline-5.complete.json", "hvsc-update-6.complete.json"],
    } as any);
    vi.mocked(readCachedArchiveMarker).mockResolvedValue({
      version: 5,
      type: "baseline",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/DELETE.TXT", new TextEncoder().encode("demo.sid\n"));
      await onEntry?.("HVSC/C64Music/songlengths.txt", new TextEncoder().encode("demo.sid=0:30"));
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    await ingestCachedHvsc("token-cached");

    expect(writeLibraryFile).toHaveBeenCalled();
    expect(deleteLibraryFile).toHaveBeenCalledWith("/demo.sid");
  });

  it("skips applied updates during cached ingest", async () => {
    vi.mocked(Filesystem.readdir).mockResolvedValue({
      files: ["hvsc-baseline-5.complete.json", "hvsc-update-6.complete.json"],
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    vi.mocked(isUpdateApplied).mockReturnValue(true);

    await ingestCachedHvsc("token-skip");

    expect(extractArchiveEntries).not.toHaveBeenCalled();
  });

  it("rejects cached ingest when installed but no cached baseline and no updates", async () => {
    vi.mocked(Filesystem.readdir).mockResolvedValue({ files: [] } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);

    await expect(ingestCachedHvsc("token-no-cache-no-updates")).rejects.toThrow("No cached HVSC archives available");
  });

  it("recovers stale ingestion state on cold start", async () => {
    const { loadHvscStatusSummary, saveHvscStatusSummary } = await import("@/lib/hvsc/hvscStatusStore");
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "installing",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    vi.mocked(loadHvscStatusSummary as any).mockReturnValue({
      download: { status: "in-progress" },
      extraction: { status: "in-progress" },
      lastUpdatedAt: new Date(0).toISOString(),
    });

    const recovered = recoverStaleIngestionState();

    expect(recovered).toBe(true);
    expect(updateHvscState).toHaveBeenCalledWith(expect.objectContaining({ ingestionState: "error" }));
    expect(vi.mocked(saveHvscStatusSummary as any)).toHaveBeenCalled();
  });

  it("returns false when stale recovery is not needed", () => {
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);

    expect(recoverStaleIngestionState()).toBe(false);
  });

  it("logs warning when native cancellation fails", async () => {
    const runtimeState = getHvscIngestionRuntimeState();
    runtimeState.activeIngestionRunning = true;
    runtimeState.cancelTokens.set("token-cancel-fail", { cancelled: false });
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    nativeHvscPlugin.cancelIngestion.mockRejectedValueOnce(new Error("cancel failed"));

    await cancelHvscInstall("token-cancel-fail");

    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "Failed to cancel native HVSC ingestion",
      expect.objectContaining({ token: "token-cancel-fail" }),
    );
  });

  it("reports isIngestionRuntimeActive as false when idle", async () => {
    const { isIngestionRuntimeActive } = await import("@/lib/hvsc/hvscIngestionRuntime");
    expect(isIngestionRuntimeActive()).toBe(false);
  });

  it("getHvscStatus returns current state", async () => {
    const { getHvscStatus } = await import("@/lib/hvsc/hvscIngestionRuntime");
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "ready",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);

    const status = await getHvscStatus();
    expect(status.ingestionState).toBe("ready");
  });

  it("rejects concurrent installOrUpdateHvsc calls", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    const first = installOrUpdateHvsc("token-concurrent-1");
    await expect(installOrUpdateHvsc("token-concurrent-2")).rejects.toThrow("already running");
    await first;
  });

  it("rejects concurrent ingestCachedHvsc calls", async () => {
    vi.mocked(Filesystem.readdir).mockResolvedValue({
      files: ["hvsc-baseline-5.complete.json"],
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    const first = ingestCachedHvsc("token-cached-concurrent-1");
    await expect(ingestCachedHvsc("token-cached-concurrent-2")).rejects.toThrow("already running");
    await first;
  });

  it("keeps each listed release date so the installed one can be shown", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 6,
      baseUrl: "https://example.invalid/",
      baselineDates: { 5: "2025-06-28" },
      updateDates: { 6: "2025-12-24" },
    } as any);
    vi.mocked(updateHvscState).mockReturnValue({ installedVersion: 6 } as any);

    await checkForHvscUpdates();

    expect(updateHvscState).toHaveBeenCalledWith(
      expect.objectContaining({ releaseDates: expect.objectContaining({ 5: "2025-06-28", 6: "2025-12-24" }) }),
    );
  });

  it("checkForHvscUpdates returns empty updates when already up to date", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(updateHvscState).mockReturnValue({
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);

    const result = await checkForHvscUpdates();
    expect(result.requiredUpdates).toEqual([]);
    expect(result.latestVersion).toBe(5);
  });

  it("checkForHvscUpdates returns baseline + update range for fresh install", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 84,
      updateVersion: 87,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(updateHvscState).mockReturnValue({
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);

    const result = await checkForHvscUpdates();
    expect(result.requiredUpdates).toEqual([85, 86, 87]);
    expect(result.baselineVersion).toBe(84);
  });

  it("marks update as failed when installOrUpdateHvsc error occurs during update phase", async () => {
    const { markUpdateApplied } = await import("@/lib/hvsc/hvscStateStore");
    vi.mocked(isUpdateApplied).mockReturnValue(false);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 6,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    vi.mocked(readCachedArchiveMarker).mockResolvedValue({
      version: 6,
      type: "update",
    } as any);
    vi.mocked(extractArchiveEntries).mockRejectedValue(new Error("extraction exploded"));

    await expect(installOrUpdateHvsc("token-update-fail")).rejects.toThrow("extraction exploded");
    expect(markUpdateApplied).toHaveBeenCalledWith(6, "failed", "extraction exploded");
  });

  it("resolves cached ingest when baseline newer than installed and updates available", async () => {
    vi.mocked(isUpdateApplied).mockReturnValue(false);
    vi.mocked(Filesystem.readdir).mockResolvedValue({
      files: ["hvsc-baseline-84.complete.json", "hvsc-update-85.complete.json"],
    } as any);
    vi.mocked(readCachedArchiveMarker).mockResolvedValue({
      version: 85,
      type: "update",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 84,
      installedBaselineVersion: 84,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    await ingestCachedHvsc("token-update-cached");
    expect(writeLibraryFile).toHaveBeenCalled();
  });

  it("handles canUseNativeHvscIngestion when Capacitor throws", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockImplementation(() => {
      throw new Error("Capacitor not ready");
    });
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    await installOrUpdateHvsc("token-capacitor-error");

    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "Failed to probe HvscIngestion native plugin",
      expect.objectContaining({ error: "Capacitor not ready" }),
    );
  });

  it("cacheStatus handles mixed file name formats in readdir", async () => {
    vi.mocked(Filesystem.readdir).mockResolvedValue({
      files: [
        "hvsc-baseline-84.complete.json",
        { name: "hvsc-update-85.complete.json" },
        "random-file.txt",
        { name: "another-random" },
      ],
    } as any);

    const status = await getHvscCacheStatus();
    expect(status.baselineVersion).toBe(84);
    expect(status.updateVersions).toEqual([85]);
  });

  it("recovers stale ingestion state with updating status", async () => {
    const { loadHvscStatusSummary, saveHvscStatusSummary } = await import("@/lib/hvsc/hvscStatusStore");
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "updating",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    vi.mocked(loadHvscStatusSummary as any).mockReturnValue({
      download: { status: "completed" },
      extraction: { status: "in-progress" },
      lastUpdatedAt: new Date(0).toISOString(),
    });

    const recovered = recoverStaleIngestionState();

    expect(recovered).toBe(true);
    expect(updateHvscState).toHaveBeenCalledWith(expect.objectContaining({ ingestionState: "error" }));
    expect(vi.mocked(saveHvscStatusSummary as any)).toHaveBeenCalled();
  });

  it("keeps installOrUpdateHvsc in cancelled idle state when cancellation wins", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async () => {
      await cancelHvscInstall("token-cancel-install");
      throw new Error("HVSC update cancelled");
    });

    await expect(installOrUpdateHvsc("token-cancel-install")).rejects.toThrow("HVSC update cancelled");

    const statePatches = vi.mocked(updateHvscState).mock.calls.map(([patch]) => patch as Record<string, unknown>);
    expect(
      statePatches.some(
        (patch) => patch.ingestionState === "error" && patch.ingestionError === "HVSC update cancelled",
      ),
    ).toBe(false);
    expect(statePatches).toContainEqual(
      expect.objectContaining({ ingestionState: "idle", ingestionError: "Canceled" }),
    );
  });

  it("ends the archive size request at once when the install is stopped", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(Filesystem.stat).mockRejectedValue(new Error("missing"));
    vi.mocked(readCachedArchiveMarker).mockResolvedValue(null as any);
    const sizeRequest = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        }),
    );
    vi.stubGlobal("fetch", sizeRequest);

    try {
      const install = installOrUpdateHvsc("token-stop-size-request");
      const outcome = install.then(
        () => "completed",
        (error: Error) => error.message,
      );
      await vi.waitFor(() => expect(sizeRequest).toHaveBeenCalled());
      await cancelHvscInstall("token-stop-size-request");

      await expect(outcome).resolves.toBe("HVSC update cancelled");
      expect(sizeRequest.mock.calls[0][1].method).toBe("HEAD");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps ingestCachedHvsc in cancelled idle state when cancellation wins", async () => {
    vi.mocked(Filesystem.readdir).mockResolvedValue({
      files: ["hvsc-baseline-5.complete.json"],
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async () => {
      await cancelHvscInstall("token-cancel-cached");
      throw new Error("HVSC update cancelled");
    });

    await expect(ingestCachedHvsc("token-cancel-cached")).rejects.toThrow("HVSC update cancelled");

    const statePatches = vi.mocked(updateHvscState).mock.calls.map(([patch]) => patch as Record<string, unknown>);
    expect(
      statePatches.some(
        (patch) => patch.ingestionState === "error" && patch.ingestionError === "HVSC update cancelled",
      ),
    ).toBe(false);
    expect(statePatches).toContainEqual(
      expect.objectContaining({ ingestionState: "idle", ingestionError: "Canceled" }),
    );
  });

  it.each([
    ["installOrUpdateHvsc", () => installOrUpdateHvsc("token-cancel-spelling")],
    ["ingestCachedHvsc", () => ingestCachedHvsc("token-cancel-spelling")],
  ])("leaves the American 'Canceled' reason as the last state written after %s is canceled", async (_, run) => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(Filesystem.readdir).mockResolvedValue({ files: ["hvsc-baseline-5.complete.json"] } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async () => {
      await cancelHvscInstall("token-cancel-spelling");
      throw new Error("HVSC update cancelled");
    });

    await expect(run()).rejects.toThrow("HVSC update cancelled");

    const reasons = vi
      .mocked(updateHvscState)
      .mock.calls.map(([patch]) => (patch as Record<string, unknown>).ingestionError)
      .filter((reason) => typeof reason === "string");
    expect(reasons).not.toContain("Cancelled");
    expect(reasons.at(-1)).toBe("Canceled");
  });

  it("keeps a cancel that arrives while storage is being prepared, so the install stops before extracting", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    const filesystem = await import("@/lib/hvsc/hvscFilesystem");
    vi.mocked(filesystem.ensureHvscDirs).mockImplementationOnce(async () => {
      await cancelHvscInstall("token-cancel-during-prep");
    });

    await expect(installOrUpdateHvsc("token-cancel-during-prep")).rejects.toThrow();

    expect(extractArchiveEntries).not.toHaveBeenCalled();
  });

  const lastIngestionStatePatch = () =>
    vi
      .mocked(updateHvscState)
      .mock.calls.map(([patch]) => patch as Record<string, unknown>)
      .filter((patch) => "ingestionState" in patch)
      .at(-1);

  const installedLibraryWithCachedUpdate = () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 6,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(Filesystem.readdir).mockResolvedValue({
      files: ["hvsc-baseline-5.complete.json", "hvsc-update-6.complete.json"],
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "ready",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
  };

  it.each([
    ["ingestCachedHvsc", () => ingestCachedHvsc("token-cancel-installed")],
    ["installOrUpdateHvsc", () => installOrUpdateHvsc("token-cancel-installed")],
  ])("leaves an installed library ready when %s is canceled before it touches the library", async (_, run) => {
    installedLibraryWithCachedUpdate();
    const filesystem = await import("@/lib/hvsc/hvscFilesystem");
    vi.mocked(filesystem.ensureHvscDirs).mockImplementationOnce(async () => {
      await cancelHvscInstall("token-cancel-installed");
    });

    await expect(run()).rejects.toThrow();

    expect(extractArchiveEntries).not.toHaveBeenCalled();
    expect(lastIngestionStatePatch()).toEqual({ ingestionState: "ready", ingestionError: null });
  });

  it("keeps an earlier failure and its message when a retried update is canceled before it touches the library", async () => {
    installedLibraryWithCachedUpdate();
    const failure = "HVSC ingestion cleanup failed for 3 file(s): a.sid, b.sid, c.sid.";
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "error",
      ingestionError: failure,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    const filesystem = await import("@/lib/hvsc/hvscFilesystem");
    vi.mocked(filesystem.ensureHvscDirs).mockImplementationOnce(async () => {
      await cancelHvscInstall("token-cancel-retry");
    });

    await expect(ingestCachedHvsc("token-cancel-retry")).rejects.toThrow();

    expect(extractArchiveEntries).not.toHaveBeenCalled();
    expect(lastIngestionStatePatch()).toEqual({ ingestionState: "error", ingestionError: failure });
  });

  const deferNativeCancel = () => {
    let release: () => void = () => undefined;
    nativeHvscPlugin.cancelIngestion.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => (release = () => resolve(undefined))),
    );
    return () => release();
  };

  it("reports the Stop that ended the run and leaves a ready library ready when the native cancel round trip outlasts the run", async () => {
    installedLibraryWithCachedUpdate();
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    const releaseNativeCancel = deferNativeCancel();
    let lateCancel: Promise<boolean> = Promise.resolve(true);
    const filesystem = await import("@/lib/hvsc/hvscFilesystem");
    vi.mocked(filesystem.ensureHvscDirs).mockImplementationOnce(async () => {
      lateCancel = cancelHvscInstall("token-late-cancel");
    });

    await expect(ingestCachedHvsc("token-late-cancel")).rejects.toThrow();
    releaseNativeCancel();
    await expect(lateCancel).resolves.toBe(true);

    expect(lastIngestionStatePatch()).toEqual({ ingestionState: "ready", ingestionError: null });
  });

  it("leaves a completed update ready when Stop lands as the run finishes", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 6,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "ready",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    const releaseNativeCancel = deferNativeCancel();
    let lateCancel: Promise<boolean> = Promise.resolve(true);
    vi.mocked(endHvscInstallGuard).mockImplementationOnce(async () => {
      lateCancel = cancelHvscInstall("token-stop-at-finish");
    });

    await installOrUpdateHvsc("token-stop-at-finish");
    releaseNativeCancel();
    await expect(lateCancel).resolves.toBe(false);

    expect(lastIngestionStatePatch()).toEqual(
      expect.objectContaining({ ingestionState: "ready", installedVersion: 6 }),
    );
  });

  it("does not report a Stop as a cancel when it applies while a completed update is still finishing", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 6,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "ready",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    let stopResult: boolean | null = null;
    vi.mocked(endHvscInstallGuard).mockImplementationOnce(async () => {
      stopResult = await cancelHvscInstall("token-stop-while-finishing");
    });

    await installOrUpdateHvsc("token-stop-while-finishing");

    expect(stopResult).toBe(false);
    expect(lastIngestionStatePatch()).toEqual(
      expect.objectContaining({ ingestionState: "ready", installedVersion: 6 }),
    );
  });

  const nativeUpdatesFrom5 = (updateVersion: number) => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "ready",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
  };

  it("does not report a Stop as a cancel when it lands after the last archive was applied", async () => {
    nativeUpdatesFrom5(6);
    let stopResult: boolean | null = null;
    nativeProgressListenerRemove.mockImplementationOnce(async () => {
      stopResult = await cancelHvscInstall("token-stop-after-last-archive");
    });

    await installOrUpdateHvsc("token-stop-after-last-archive");

    expect(stopResult).toBe(false);
    expect(lastIngestionStatePatch()).toEqual(
      expect.objectContaining({ ingestionState: "ready", installedVersion: 6 }),
    );
  });

  it("does not report a Stop as a cancel when it lands after the last archive that is not already applied", async () => {
    nativeUpdatesFrom5(7);
    vi.mocked(isUpdateApplied).mockImplementation((version: number) => version === 7);
    let stopResult: boolean | null = null;
    nativeProgressListenerRemove.mockImplementationOnce(async () => {
      stopResult = await cancelHvscInstall("token-stop-before-skipped-archive");
    });

    try {
      await installOrUpdateHvsc("token-stop-before-skipped-archive");

      expect(stopResult).toBe(false);
      expect(nativeHvscPlugin.ingestHvsc).toHaveBeenCalledTimes(1);
      expect(lastIngestionStatePatch()).toEqual(
        expect.objectContaining({ ingestionState: "ready", installedVersion: 6 }),
      );
    } finally {
      vi.mocked(isUpdateApplied).mockReturnValue(false);
    }
  });

  it("does not report a Stop as a cancel when a cached ingest lands it after the last archive that is not already applied", async () => {
    nativeUpdatesFrom5(7);
    vi.mocked(Filesystem.readdir).mockResolvedValue({
      files: ["hvsc-baseline-5.complete.json", "hvsc-update-6.complete.json", "hvsc-update-7.complete.json"],
    } as any);
    vi.mocked(Filesystem.stat).mockResolvedValue({ size: 123, type: "file" } as any);
    vi.mocked(isUpdateApplied).mockImplementation((version: number) => version === 7);
    let stopResult: boolean | null = null;
    nativeProgressListenerRemove.mockImplementationOnce(async () => {
      stopResult = await cancelHvscInstall("token-cached-stop-before-skipped-archive");
    });

    try {
      await ingestCachedHvsc("token-cached-stop-before-skipped-archive");

      expect(stopResult).toBe(false);
      expect(nativeHvscPlugin.ingestHvsc).toHaveBeenCalledTimes(1);
      expect(lastIngestionStatePatch()).toEqual(
        expect.objectContaining({ ingestionState: "ready", installedVersion: 6 }),
      );
    } finally {
      vi.mocked(isUpdateApplied).mockReturnValue(false);
    }
  });

  it("keeps a failed run's error when a Stop lands while the run releases its install guard", async () => {
    nativeUpdatesFrom5(6);
    nativeHvscPlugin.ingestHvsc.mockRejectedValueOnce(new Error("native ingest failed"));
    let stopResult: boolean | null = null;
    vi.mocked(endHvscInstallGuard).mockImplementationOnce(async () => {
      stopResult = await cancelHvscInstall("token-stop-after-failure");
    });

    await expect(installOrUpdateHvsc("token-stop-after-failure")).rejects.toThrow("native ingest failed");

    expect(stopResult).toBe(false);
    expect(lastIngestionStatePatch()).toEqual(expect.objectContaining({ ingestionState: "error" }));
  });

  it("reports a Stop that lands after the first of two archives was applied as a cancel", async () => {
    nativeUpdatesFrom5(7);
    let stopResult: boolean | null = null;
    nativeProgressListenerRemove.mockImplementationOnce(async () => {
      stopResult = await cancelHvscInstall("token-stop-between-archives");
    });

    await expect(installOrUpdateHvsc("token-stop-between-archives")).rejects.toThrow();

    expect(stopResult).toBe(true);
    expect(nativeHvscPlugin.ingestHvsc).toHaveBeenCalledTimes(1);
  });

  it("reports Canceled when an update is canceled after it started writing into the installed library", async () => {
    installedLibraryWithCachedUpdate();
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
      await cancelHvscInstall("token-cancel-mid-update");
      throw new Error("HVSC update cancelled");
    });

    await expect(ingestCachedHvsc("token-cancel-mid-update")).rejects.toThrow("HVSC update cancelled");

    expect(writeLibraryFile).toHaveBeenCalled();
    expect(lastIngestionStatePatch()).toEqual({ ingestionState: "idle", ingestionError: "Canceled" });
  });

  it("reports Canceled when a native update is canceled while it is ingesting into the installed library", async () => {
    installedLibraryWithCachedUpdate();
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(Filesystem.stat).mockResolvedValue({ size: 123, type: "file" } as any);
    nativeHvscPlugin.ingestHvsc.mockImplementationOnce(async () => {
      await cancelHvscInstall("token-cancel-native-update");
      throw new Error("HVSC update cancelled");
    });

    await expect(ingestCachedHvsc("token-cancel-native-update")).rejects.toThrow();

    expect(nativeHvscPlugin.ingestHvsc).toHaveBeenCalledWith(expect.objectContaining({ mode: "update" }));
    expect(lastIngestionStatePatch()).toEqual({ ingestionState: "idle", ingestionError: "Canceled" });
  });

  it("does not start the next ingestion canceled when a stray cancel named another token during the previous one", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(readCachedArchiveMarker).mockResolvedValue({ version: 5, type: "baseline" } as any);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(false);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });
    const filesystem = await import("@/lib/hvsc/hvscFilesystem");
    vi.mocked(filesystem.ensureHvscDirs).mockImplementationOnce(async () => {
      await cancelHvscInstall("hvsc-install");
    });
    await ingestCachedHvsc("hvsc-ingest");
    vi.mocked(extractArchiveEntries).mockClear();

    await ingestCachedHvsc("hvsc-install");

    expect(extractArchiveEntries).toHaveBeenCalledTimes(1);
  });

  it("stops the deletion loop and skips promote/finalize/success after cancellation mid-loop (HARD9-084)", async () => {
    // Regression: cancellation was previously only checked inside extraction's
    // onEntry - once extraction finished, the deletion loop (up to thousands
    // of round-trips on a large update), directory promotion, songlengths
    // reload, and finalize all ran unconditionally to completion even after
    // a cancel request, so "Canceled" in the UI coexisted with an ingest
    // still mutating the library.
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/DELETE.TXT", new TextEncoder().encode("one.sid\ntwo.sid\n"));
    });
    vi.mocked(deleteLibraryFile).mockImplementation(async (path: string) => {
      if (path === "/one.sid") {
        await cancelHvscInstall("token-cancel-deletion-loop");
      }
    });

    await expect(installOrUpdateHvsc("token-cancel-deletion-loop")).rejects.toThrow();

    // Cancellation caught before the second deletion - the loop did not run
    // to completion.
    expect(deleteLibraryFile).toHaveBeenCalledTimes(1);
    expect(promoteLibraryStagingDir).not.toHaveBeenCalled();
    const statePatches = vi.mocked(updateHvscState).mock.calls.map(([patch]) => patch as Record<string, unknown>);
    expect(statePatches.some((patch) => patch.ingestionState === "ready")).toBe(false);
    expect(statePatches).toContainEqual(
      expect.objectContaining({ ingestionState: "idle", ingestionError: "Canceled" }),
    );
  });

  // Coverage: checkForHvscUpdates returns [] when already up-to-date (BRDA:212 empty array branch)
  it("returns empty requiredUpdates when already at latest version", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 84,
      updateVersion: 86,
    } as any);
    // installedVersion === updateVersion → neither condition is true → []
    vi.mocked(updateHvscState).mockReturnValue({ installedVersion: 86 } as any);

    const result = await checkForHvscUpdates();

    expect(result.requiredUpdates).toEqual([]);
  });

  // Coverage: formatPathListPreview with ≤10 paths (BRDA:154 FALSE branch — plain preview without "+N more")
  it("formats deletion failure preview without truncation for few paths", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    // Only 3 deletion failures — formatPathListPreview called with paths.length <= previewLimit (10)
    const deletionList = ["demo-1.sid", "demo-2.sid", "demo-3.sid"].join("\n");
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/DELETE.TXT", new TextEncoder().encode(deletionList));
    });
    vi.mocked(deleteLibraryFile).mockRejectedValue(new Error("cannot delete"));

    await expect(installOrUpdateHvsc("token-short-deletion")).rejects.toThrow(/cleanup failed/i);
    expect(vi.mocked(addErrorLog)).toHaveBeenCalledWith(
      "HVSC deletion manifest",
      expect.objectContaining({ failureCount: 3 }),
    );
  });

  // Coverage: recoverStaleIngestionState returns false when activeIngestionRunning (BRDA:170 TRUE)
  it("recoverStaleIngestionState returns false when ingestion is active", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(updateHvscState).mockReturnValue({
      ingestionState: "ready",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    // installOrUpdateHvsc sets activeIngestionRunning=true synchronously before first await
    const ingestionPromise = installOrUpdateHvsc("token-for-recovery-check");

    // At this point, activeIngestionRunning is true — recoverStaleIngestionState should return false
    const recovered = recoverStaleIngestionState();
    expect(recovered).toBe(false);

    // Complete the ingestion
    await ingestionPromise.catch(() => undefined);
  });

  it("installs baseline via native Android ingestion plugin when available", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(updateHvscState).mockReturnValue({
      ingestionState: "ready",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    nativeHvscPlugin.addListener.mockImplementationOnce(
      async (_event: string, callback: (event: Record<string, unknown>) => void) => {
        callback({
          stage: "archive_extraction",
          message: "Extracting archive…",
          currentFile: "test.sid",
          processedCount: 50,
          totalCount: 100,
          percent: 50,
          songsUpserted: 50,
          songsDeleted: 0,
        });
        return { remove: nativeProgressListenerRemove };
      },
    );

    const progress = vi.fn();
    const subscription = await addHvscProgressListener(progress);
    const status = await installOrUpdateHvsc("token-native-baseline");
    await subscription.remove();

    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        archiveRelease: { type: "baseline", version: 5, date: undefined },
      }),
    );

    expect(nativeHvscPlugin.ingestHvsc).toHaveBeenCalledWith(
      expect.objectContaining({
        relativeArchivePath: expect.stringContaining("hvsc-baseline-5"),
        mode: "baseline",
        resetLibrary: true,
      }),
    );
    expect(nativeProgressListenerRemove).toHaveBeenCalled();
    expect(status).toBeDefined();
  });

  it("ingests cached baseline via native Android ingestion plugin when available", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(updateHvscState).mockReturnValue({
      ingestionState: "ready",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);

    const status = await ingestCachedHvsc("token-native-cached");

    expect(nativeHvscPlugin.ingestHvsc).toHaveBeenCalledWith(
      expect.objectContaining({
        relativeArchivePath: expect.stringContaining("hvsc-baseline-5"),
        mode: "baseline",
        resetLibrary: true,
      }),
    );
    expect(nativeProgressListenerRemove).toHaveBeenCalled();
    expect(status).toBeDefined();
  });

  it("falls back to non-native extractor when native ingest throws 7z method unsupported error", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    vi.mocked(updateHvscState).mockReturnValue({
      ingestionState: "ready",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    nativeHvscPlugin.ingestHvsc.mockRejectedValueOnce(new Error("7z method chain [AES256+LZMA2] unsupported"));
    vi.mocked(extractArchiveEntries).mockImplementation(async ({ onEntry }) => {
      await onEntry?.("HVSC/C64Music/Demo/demo.sid", new Uint8Array([1, 2, 3]));
    });

    await installOrUpdateHvsc("token-native-fallback");

    expect(extractArchiveEntries).toHaveBeenCalled();
    expect(addLog).toHaveBeenCalledWith(
      "warn",
      expect.stringContaining("falling back"),
      expect.objectContaining({ archiveName: expect.any(String) }),
    );
  });

  it("reports each native update release in order", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 7,
      updateDates: { 6: "2025-12-24", 7: "2026-12-24" },
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    vi.mocked(updateHvscState).mockReturnValue({
      ingestionState: "ready",
      ingestionError: null,
      installedVersion: 6,
      installedBaselineVersion: 5,
    } as any);

    const progress = vi.fn();
    const subscription = await addHvscProgressListener(progress);
    const status = await installOrUpdateHvsc("token-native-update");
    await subscription.remove();

    expect(progress.mock.calls.flatMap(([event]) => (event.archiveRelease ? [event.archiveRelease] : []))).toEqual([
      { type: "update", version: 6, date: "2025-12-24" },
      { type: "update", version: 7, date: "2026-12-24" },
    ]);

    expect(nativeHvscPlugin.ingestHvsc).toHaveBeenCalledWith(
      expect.objectContaining({
        relativeArchivePath: expect.stringContaining("hvsc-update-6"),
        mode: "update",
        resetLibrary: false,
      }),
    );
    expect(status).toBeDefined();
  });

  // HARD18-028: the native plugin computes which songs an update deleted
  // (applyDeletionFiles) but the JS browse-index snapshot serving Play page
  // browsing/search never learned which paths to remove - only a count -
  // so deleted songs stayed listed/searchable forever and moved songs
  // appeared twice. deletedVirtualPaths must drive browseIndex.deleteSong,
  // and that must persist (finalize) BEFORE the songlengths reload below,
  // whose load-merge-save round trip only ever ADDS paths.
  it("propagates native update deletedVirtualPaths into the browse index before the songlengths reload", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 6,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    vi.mocked(updateHvscState).mockReturnValue({
      ingestionState: "ready",
      ingestionError: null,
      installedVersion: 6,
      installedBaselineVersion: 5,
    } as any);
    nativeHvscPlugin.ingestHvsc.mockResolvedValueOnce({
      totalEntries: 1,
      songsIngested: 0,
      songsDeleted: 2,
      deletedVirtualPaths: ["/MUSICIANS/T/Tester/Old.sid", "/MUSICIANS/T/Tester/Moved.sid"],
      failedSongs: 0,
      failedPaths: [],
      songlengthFilesWritten: 0,
      metadataRows: 0,
      metadataUpserts: 0,
      metadataDeletes: 2,
      archiveBytes: 10,
    });

    await installOrUpdateHvsc("token-native-update-deletions");

    expect(browseIndexMutable.deleteSong).toHaveBeenCalledWith("/MUSICIANS/T/Tester/Old.sid");
    expect(browseIndexMutable.deleteSong).toHaveBeenCalledWith("/MUSICIANS/T/Tester/Moved.sid");
    expect(browseIndexMutable.finalize).toHaveBeenCalled();
    expect(vi.mocked(browseIndexMutable.finalize).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(reloadHvscSonglengthsOnConfigChange).mock.invocationCallOrder[0]!,
    );
  });

  it("skips the browse-index deletion round trip for a native update with no deletions", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 6,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 5,
      installedBaselineVersion: 5,
    } as any);
    vi.mocked(updateHvscState).mockReturnValue({
      ingestionState: "ready",
      ingestionError: null,
      installedVersion: 6,
      installedBaselineVersion: 5,
    } as any);

    await installOrUpdateHvsc("token-native-update-no-deletions");

    expect(browseIndexMutable.deleteSong).not.toHaveBeenCalled();
    expect(browseIndexMutable.finalize).not.toHaveBeenCalled();
  });

  it("native ingest with failed songs calls applyIngestionFailureAndThrow and throws", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 5,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(loadHvscState).mockReturnValue({
      ingestionState: "idle",
      ingestionError: null,
      installedVersion: 0,
      installedBaselineVersion: null,
    } as any);
    nativeHvscPlugin.ingestHvsc.mockResolvedValueOnce({
      totalEntries: 100,
      songsIngested: 98,
      songsDeleted: 0,
      deletedVirtualPaths: [],
      failedSongs: 2,
      failedPaths: ["bad1.sid", "bad2.sid"],
      songlengthFilesWritten: 0,
      metadataRows: 100,
      metadataUpserts: 98,
      metadataDeletes: 0,
      archiveBytes: 10,
    });

    await expect(installOrUpdateHvsc("token-native-failed-songs")).rejects.toThrow(/2 of 100/);
    expect(vi.mocked(updateHvscState)).toHaveBeenCalledWith(
      expect.objectContaining({
        ingestionState: "error",
        ingestionError: expect.stringMatching(/2 of 100/),
      }),
    );
  });

  it("skips already-applied update plans during installOrUpdateHvsc", async () => {
    vi.mocked(fetchLatestHvscVersions).mockResolvedValue({
      baselineVersion: 5,
      updateVersion: 6,
      baseUrl: "https://example.com",
    } as any);
    vi.mocked(isUpdateApplied).mockReturnValue(true);

    const status = await installOrUpdateHvsc("token-skip-applied-update");

    expect(status.installedVersion).toBe(5);
    expect(nativeHvscPlugin.ingestHvsc).not.toHaveBeenCalled();
    expect(vi.mocked(extractArchiveEntries)).not.toHaveBeenCalled();
  });
});

// P0-E: shared ingestion helper functions have identical state contract at facade boundary
describe("ingestion shared helpers (P0-E)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(updateHvscState).mockReturnValue({} as any);
    vi.mocked(getHvscSonglengthsStats).mockReturnValue({
      backendStats: { rejectedLines: 0 },
    } as any);
  });

  it("buildIngestionFailureMessage formats message with count and path preview", () => {
    const msg = buildIngestionFailureMessage(3, 100, ["a.sid", "b.sid", "c.sid"]);
    expect(msg).toMatch(/3 of 100/);
    expect(msg).toMatch(/a\.sid/);
    expect(msg).toMatch(/b\.sid/);
  });

  it("buildIngestionFailureMessage emits readable placeholder when failedPaths is empty", () => {
    const msg = buildIngestionFailureMessage(5, 100, []);
    expect(msg).toMatch(/5 of 100/);
    expect(msg).toContain("no paths reported");
    expect(msg).not.toContain("()");
  });

  it("buildIngestionFailureMessage truncates path list to 10 entries", () => {
    const paths = Array.from({ length: 15 }, (_, i) => `track${i}.sid`);
    const msg = buildIngestionFailureMessage(15, 200, paths);
    expect(msg).not.toContain("track10.sid");
    expect(msg).toContain("track9.sid");
  });

  it("applyIngestionSuccess calls updateHvscState with ingestionState ready", () => {
    applyIngestionSuccess({
      plan: { type: "update", version: 84 },
      baselineInstalled: 74,
      archiveName: "HVSC_Update_84.7z",
      totalSongs: 100,
      ingestedSongs: 100,
      failedSongs: 0,
      failedPaths: [],
      cancelToken: "test-token",
      cancelTokens: new Map(),
    });
    expect(vi.mocked(updateHvscState)).toHaveBeenCalledWith(
      expect.objectContaining({
        ingestionState: "ready",
        ingestionError: null,
        installedVersion: 84,
        installedBaselineVersion: 74,
      }),
    );
  });

  it("applyIngestionSuccess does not touch stale update-applied records on an update ingest (HARD9-014)", () => {
    applyIngestionSuccess({
      plan: { type: "update", version: 84 },
      baselineInstalled: 74,
      archiveName: "HVSC_Update_84.7z",
      totalSongs: 100,
      ingestedSongs: 100,
      failedSongs: 0,
      failedPaths: [],
      cancelToken: "test-token",
      cancelTokens: new Map(),
    });
    const patch = vi.mocked(updateHvscState).mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(patch).not.toHaveProperty("updates");
  });

  it("applyIngestionSuccess clears stale update-applied records on a fresh baseline ingest (HARD9-014)", () => {
    // A new baseline invalidates any "update N already applied" records from
    // whatever library was there before - those version numbers were layered
    // on top of the OLD baseline. Without this, a direct baseline reinstall
    // (not preceded by an explicit reset) permanently skips every update.
    applyIngestionSuccess({
      plan: { type: "baseline", version: 74 },
      baselineInstalled: 74,
      archiveName: "HVSC_Baseline_74.7z",
      totalSongs: 100,
      ingestedSongs: 100,
      failedSongs: 0,
      failedPaths: [],
      cancelToken: "test-token",
      cancelTokens: new Map(),
    });
    expect(vi.mocked(updateHvscState)).toHaveBeenCalledWith(expect.objectContaining({ updates: {} }));
  });

  it("resetHvscLibraryData deletes a SID header index an interrupted native ingest left behind", async () => {
    await resetHvscLibraryData();
    expect(discardIngestedSidHeaderIndex).toHaveBeenCalledWith();
  });

  it("resetHvscLibraryData clears stale update-applied records so reinstalled updates are not skipped forever (HARD9-014)", async () => {
    await resetHvscLibraryData();
    expect(vi.mocked(updateHvscState)).toHaveBeenCalledWith(expect.objectContaining({ updates: {} }));
  });

  it("applyIngestionSuccess refuses to overwrite a cancelled state (HARD9-084)", () => {
    // A cancel that lands after the last cooperative check but before this
    // call (deletion loop, directory promotion, songlengths reload, finalize)
    // must not flip "Canceled" back to "ready".
    const cancelTokens = new Map([["cancel-me", { cancelled: true }]]);

    expect(() =>
      applyIngestionSuccess({
        plan: { type: "update", version: 84 },
        baselineInstalled: 74,
        archiveName: "HVSC_Update_84.7z",
        totalSongs: 100,
        ingestedSongs: 100,
        failedSongs: 0,
        failedPaths: [],
        cancelToken: "cancel-me",
        cancelTokens,
      }),
    ).toThrow();

    expect(vi.mocked(updateHvscState)).not.toHaveBeenCalledWith(expect.objectContaining({ ingestionState: "ready" }));
    expect(vi.mocked(updateHvscState)).toHaveBeenCalledWith(
      expect.objectContaining({ ingestionState: "idle", ingestionError: "Canceled" }),
    );
  });

  it("applyIngestionFailureAndThrow calls updateHvscState with ingestionState error and throws", () => {
    expect(() =>
      applyIngestionFailureAndThrow({
        archiveName: "HVSC_Update_84.7z",
        totalSongs: 100,
        ingestedSongs: 80,
        failedSongs: 20,
        failedPaths: ["bad.sid"],
      }),
    ).toThrow(/20 of 100/);
    expect(vi.mocked(updateHvscState)).toHaveBeenCalledWith(
      expect.objectContaining({
        ingestionState: "error",
        ingestionError: expect.stringMatching(/20 of 100/),
      }),
    );
  });
});
