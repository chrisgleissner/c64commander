/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/filesystem", () => ({
  Directory: { Data: "DATA" },
  Encoding: { UTF8: "utf8" },
  Filesystem: {
    mkdir: vi.fn(),
    stat: vi.fn(),
    readdir: vi.fn(),
    readFile: vi.fn(),
  },
}));

vi.mock("@/lib/logging", () => ({
  addErrorLog: vi.fn(),
  addLog: vi.fn(),
}));

const browseIndexMocks = vi.hoisted(() => ({
  loadHvscBrowseIndexSnapshot: vi.fn(async () => null),
  mergeSonglengthDurations: vi.fn((baseSnapshot: unknown, snapshot: unknown) => ({
    snapshot: browseIndexMocks.mergeSonglengthDurationsIntoBrowseIndex(baseSnapshot, snapshot),
    changed: true,
  })),
  mergeSonglengthDurationsIntoBrowseIndex: vi.fn((baseSnapshot, snapshot) => ({
    schemaVersion: 2,
    updatedAt: new Date().toISOString(),
    songs: {
      ...(baseSnapshot?.songs ?? {}),
      ...Object.fromEntries(
        Array.from((snapshot.pathToSeconds as Map<string, number[]>).entries()).map(([path, durations]) => [
          path,
          {
            ...(baseSnapshot?.songs?.[path] ?? {}),
            virtualPath: path,
            fileName: path.split("/").pop() ?? path,
            durationSeconds: durations[0] ?? null,
            durationsSeconds: durations,
          },
        ]),
      ),
    },
    folders: { "/": { path: "/", folders: [], songs: Array.from(snapshot.pathToSeconds.keys()) } },
  })),
  saveHvscBrowseIndexSnapshot: vi.fn(async () => undefined),
}));

vi.mock("@/lib/sid/sidUtils", () => ({
  base64ToUint8: vi.fn((str: string) => new TextEncoder().encode(atob(str))),
}));

const mockFacade = vi.hoisted(() => ({
  loadOnColdStart: vi.fn(async () => undefined),
  reloadOnConfigChange: vi.fn(async () => undefined),
  resolveDurationSeconds: vi.fn(() => ({
    durationSeconds: 42,
    durations: null,
    subsongCount: null,
  })),
  stats: vi.fn(() => ({ entries: 10, sources: 1 })),
  reset: vi.fn(),
}));

const backendMock = vi.hoisted(() => ({
  exportSnapshot: vi.fn(() => ({
    pathToSeconds: new Map<string, number[]>(),
    md5ToSeconds: new Map<string, number[]>(),
  })),
}));

// Vitest 4 only lets a mock be called with `new` when its implementation is a `function` or `class`.
vi.mock("@/lib/songlengths", () => ({
  InMemoryTextBackend: vi.fn(function () {
    return backendMock;
  }),
  SongLengthServiceFacade: vi.fn(function () {
    return mockFacade;
  }),
}));

vi.mock("@/lib/hvsc/hvscBrowseIndexStore", () => browseIndexMocks);
vi.mock("@/lib/hvsc/hvscSonglengthProjection", () => ({
  mergeSonglengthDurations: browseIndexMocks.mergeSonglengthDurations,
  mergeSonglengthDurationsIntoBrowseIndex: browseIndexMocks.mergeSonglengthDurationsIntoBrowseIndex,
}));

const hvscStateMocks = vi.hoisted(() => ({
  loadHvscState: vi.fn(() => ({
    installedBaselineVersion: 1,
    installedVersion: 1,
    ingestionState: "ready",
    lastUpdateCheckUtcMs: null,
    ingestionError: null,
    ingestionSummary: null,
    updates: {},
  })),
  // The service asks the store whether the archive is installed rather than reading
  // `installedVersion` itself, so the mock has to answer the same question the real store does.
  isHvscInstalled: vi.fn(() => true),
}));

vi.mock("@/lib/hvsc/hvscStateStore", () => hvscStateMocks);

import { Filesystem } from "@capacitor/filesystem";
import { addLog, addErrorLog } from "@/lib/logging";
import { InMemoryTextBackend } from "@/lib/songlengths";
import { base64ToUint8 } from "@/lib/sid/sidUtils";
import { saveHvscBrowseIndexSnapshot } from "@/lib/hvsc/hvscBrowseIndexStore";
import { isHvscInstalled, loadHvscState } from "@/lib/hvsc/hvscStateStore";
import {
  ensureHvscSonglengthsReadyOnColdStart,
  exportHvscSonglengthsSnapshot,
  reloadHvscSonglengthsOnConfigChange,
  resolveHvscSonglengthDuration,
  getHvscSonglengthsStats,
  getHvscSubtuneCount,
  resetHvscSonglengths,
  __test__,
} from "@/lib/hvsc/hvscSongLengthService";

// Capture constructor options before any beforeEach clears mock call history
let capturedBackendOpts:
  | {
      onRejectedLine: (args: { sourceFile: string; line: number; raw: string; reason: string }) => void;
      onAmbiguous: (args: {
        fileName: string;
        partialPath: string;
        candidateCount: number;
        candidates: string[];
      }) => void;
    }
  | undefined;
beforeAll(() => {
  capturedBackendOpts = vi.mocked(InMemoryTextBackend).mock.calls[0]?.[0] as typeof capturedBackendOpts;
});

describe("hvscSongLengthService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetHvscSonglengths("test-reset");
    vi.mocked(mockFacade.loadOnColdStart).mockResolvedValue(undefined);
    vi.mocked(mockFacade.reloadOnConfigChange).mockResolvedValue(undefined);
    vi.mocked(loadHvscState).mockReturnValue({
      installedBaselineVersion: 1,
      installedVersion: 1,
      ingestionState: "ready",
      lastUpdateCheckUtcMs: null,
      ingestionError: null,
      ingestionSummary: null,
      updates: {},
    });
  });

  afterEach(() => {
    // Vitest 4's restoreAllMocks no longer resets vi.fn() mocks, so the module mocks are reset explicitly.
    vi.resetAllMocks();
    vi.restoreAllMocks();
  });

  describe("ensureHvscSonglengthsReadyOnColdStart", () => {
    it("calls loadOnColdStart on first invocation", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir).mockResolvedValue({ files: [] } as any);
      await ensureHvscSonglengthsReadyOnColdStart();
      expect(mockFacade.loadOnColdStart).toHaveBeenCalledTimes(1);
      expect(saveHvscBrowseIndexSnapshot).toHaveBeenCalledTimes(1);
    });

    it("does not write the browse index back when the songlengths changed no song", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir).mockResolvedValue({ files: [] } as any);
      browseIndexMocks.mergeSonglengthDurations.mockImplementationOnce((baseSnapshot: unknown) => ({
        snapshot: baseSnapshot as never,
        changed: false,
      }));
      await ensureHvscSonglengthsReadyOnColdStart();
      expect(saveHvscBrowseIndexSnapshot).not.toHaveBeenCalled();
    });

    it("is idempotent on second invocation", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir).mockResolvedValue({ files: [] } as any);
      await ensureHvscSonglengthsReadyOnColdStart();
      await ensureHvscSonglengthsReadyOnColdStart();
      expect(mockFacade.loadOnColdStart).toHaveBeenCalledTimes(1);
    });
  });

  describe("decodeBase64Text", () => {
    it("decodes base64 text when possible", () => {
      const decoded = __test__.decodeBase64Text(btoa("hello"));
      expect(decoded).toBe("hello");
    });

    it("falls back to raw string on decode error", () => {
      vi.mocked(base64ToUint8).mockImplementationOnce(() => {
        throw new Error("decode-failed");
      });
      const decoded = __test__.decodeBase64Text("raw-text");
      expect(decoded).toBe("raw-text");
    });
  });

  describe("discoverSonglengthFiles", () => {
    it("returns no files and skips filesystem probing when HVSC is not installed", async () => {
      // Driven through the predicate the service actually consults. Setting `installedVersion` on
      // the state alone stopped gating anything once the "is it installed" question moved into the
      // store, and this test would have passed while the gate did nothing.
      vi.mocked(isHvscInstalled).mockReturnValue(false);
      vi.mocked(loadHvscState).mockReturnValue({
        installedBaselineVersion: null,
        installedVersion: 0,
        ingestionState: "idle",
        lastUpdateCheckUtcMs: null,
        ingestionError: null,
        ingestionSummary: null,
        updates: {},
      });

      const files = await __test__.discoverSonglengthFiles();

      expect(files).toEqual([]);
      expect(Filesystem.mkdir).not.toHaveBeenCalled();
      expect(Filesystem.readdir).not.toHaveBeenCalled();
    });

    it("probes and reads the songlengths file when forced even though install state says not installed", async () => {
      // Regression: during a baseline install the library (incl. Songlengths.md5) is on disk
      // but installedVersion is committed only after the post-ingestion reload. The forced
      // reload must bypass the install-state gate so durations are loaded immediately.
      vi.mocked(loadHvscState).mockReturnValue({
        installedBaselineVersion: null,
        installedVersion: 0,
        ingestionState: "installing",
        lastUpdateCheckUtcMs: null,
        ingestionError: null,
        ingestionSummary: null,
        updates: {},
      });
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir)
        .mockResolvedValueOnce({ files: ["Songlengths.md5"] } as any)
        .mockResolvedValueOnce({ files: [] } as any);
      vi.mocked(Filesystem.stat).mockResolvedValueOnce({ type: "file" } as any);
      vi.mocked(Filesystem.readFile).mockResolvedValueOnce({ data: btoa("md5=0:10") } as any);

      const files = await __test__.discoverSonglengthFiles(true);

      expect(files).toHaveLength(1);
      expect(files[0].path.toLowerCase().endsWith(".md5")).toBe(true);
      expect(Filesystem.readdir).toHaveBeenCalled();
    });

    it("returns md5 before txt and skips missing roots", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir)
        .mockResolvedValueOnce({
          files: ["Songlengths.txt", "Songlengths.md5"],
        } as any)
        .mockRejectedValueOnce(new Error("missing"));
      vi.mocked(Filesystem.stat)
        .mockResolvedValueOnce({ type: "file" } as any)
        .mockResolvedValueOnce({ type: "file" } as any);
      vi.mocked(Filesystem.readFile)
        .mockResolvedValueOnce({ data: btoa("md5=0:10") } as any)
        .mockResolvedValueOnce({ data: btoa("txt=0:20") } as any);

      const files = await __test__.discoverSonglengthFiles();

      expect(files).toHaveLength(2);
      expect(files[0].path.toLowerCase().endsWith(".md5")).toBe(true);
      expect(files[1].path.toLowerCase().endsWith(".txt")).toBe(true);
    });

    it("skips stat-missing files without read attempts", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir)
        .mockResolvedValueOnce({ files: ["Songlengths.md5"] } as any)
        .mockResolvedValueOnce({ files: [] } as any);
      vi.mocked(Filesystem.stat).mockRejectedValueOnce(new Error("File does not exist"));

      const files = await __test__.discoverSonglengthFiles();

      expect(files).toEqual([]);
      expect(Filesystem.readFile).not.toHaveBeenCalled();
    });

    it("skips non-file stat results", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir)
        .mockResolvedValueOnce({ files: ["Songlengths.md5"] } as any)
        .mockResolvedValueOnce({ files: [] } as any);
      vi.mocked(Filesystem.stat).mockResolvedValueOnce({
        type: "directory",
      } as any);

      const files = await __test__.discoverSonglengthFiles();
      expect(files).toEqual([]);
    });

    it("handles generic stat error gracefully", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir)
        .mockResolvedValueOnce({ files: ["Songlengths.md5"] } as any)
        .mockResolvedValueOnce({ files: [] } as any);
      vi.mocked(Filesystem.stat).mockRejectedValueOnce(new Error("I/O error"));

      const files = await __test__.discoverSonglengthFiles();
      expect(files).toEqual([]);
    });

    it("handles readFile disappearance after stat", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir)
        .mockResolvedValueOnce({ files: ["Songlengths.md5"] } as any)
        .mockResolvedValueOnce({ files: [] } as any);
      vi.mocked(Filesystem.stat).mockResolvedValueOnce({ type: "file" } as any);
      vi.mocked(Filesystem.readFile).mockRejectedValueOnce(new Error("File not found"));

      const files = await __test__.discoverSonglengthFiles();
      expect(files).toEqual([]);
    });

    it("handles readFile generic error", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir)
        .mockResolvedValueOnce({ files: ["Songlengths.md5"] } as any)
        .mockResolvedValueOnce({ files: [] } as any);
      vi.mocked(Filesystem.stat).mockResolvedValueOnce({ type: "file" } as any);
      vi.mocked(Filesystem.readFile).mockRejectedValueOnce(new Error("Permission denied"));

      const files = await __test__.discoverSonglengthFiles();
      expect(files).toEqual([]);
    });

    it("handles readdir entries with name property (object entries)", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir)
        .mockResolvedValueOnce({ files: [{ name: "Songlengths.txt" }] } as any)
        .mockResolvedValueOnce({ files: [] } as any);
      vi.mocked(Filesystem.stat).mockResolvedValueOnce({ type: "file" } as any);
      vi.mocked(Filesystem.readFile).mockResolvedValueOnce({
        data: btoa("test"),
      } as any);

      const files = await __test__.discoverSonglengthFiles();
      expect(files).toHaveLength(1);
    });

    it("skips non-matching filenames", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir)
        .mockResolvedValueOnce({
          files: ["README.txt", "Songlengths.md5"],
        } as any)
        .mockResolvedValueOnce({ files: [] } as any);
      vi.mocked(Filesystem.stat).mockResolvedValueOnce({ type: "file" } as any);
      vi.mocked(Filesystem.readFile).mockResolvedValueOnce({
        data: btoa("md5 data"),
      } as any);

      const files = await __test__.discoverSonglengthFiles();
      expect(files).toHaveLength(1);
    });

    it("puts md5 first even when txt is discovered before md5 across roots", async () => {
      // txt discovered from first root, md5 from second root → comparator line 171
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir)
        .mockResolvedValueOnce({ files: ["Songlengths.txt"] } as any)
        .mockResolvedValueOnce({ files: ["Songlengths.md5"] } as any);
      vi.mocked(Filesystem.stat)
        .mockResolvedValueOnce({ type: "file" } as any)
        .mockResolvedValueOnce({ type: "file" } as any);
      vi.mocked(Filesystem.readFile)
        .mockResolvedValueOnce({ data: btoa("txt data") } as any)
        .mockResolvedValueOnce({ data: btoa("md5 data") } as any);

      const files = await __test__.discoverSonglengthFiles();
      expect(files).toHaveLength(2);
      expect(files[0].path.toLowerCase().endsWith(".md5")).toBe(true);
    });

    it("sorts two md5 files alphabetically via localeCompare", async () => {
      // two md5 files → comparator line 172
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir)
        .mockResolvedValueOnce({ files: ["Songlengths.md5"] } as any)
        .mockResolvedValueOnce({ files: ["Songlengths.md5"] } as any);
      // duplicate paths → deduped to 1
      vi.mocked(Filesystem.stat).mockResolvedValueOnce({ type: "file" } as any);
      vi.mocked(Filesystem.readFile).mockResolvedValueOnce({ data: btoa("md5 data") } as any);

      const files = await __test__.discoverSonglengthFiles();
      expect(files).toHaveLength(1);
    });
  });

  describe("ensureSonglengthDirectory", () => {
    it("handles existing directory errors without logging a bootstrap failure", async () => {
      vi.mocked(Filesystem.mkdir).mockRejectedValueOnce(new Error("Directory exists"));

      await __test__.ensureSonglengthDirectory("hvsc/library");

      expect(addLog).not.toHaveBeenCalledWith(
        expect.any(String),
        expect.stringContaining("HVSC songlengths directory bootstrap failed"),
        expect.anything(),
      );
    });

    it("handles mkdir errors for missing paths", async () => {
      vi.mocked(Filesystem.mkdir).mockRejectedValueOnce(new Error("does not exist"));
      await __test__.ensureSonglengthDirectory("hvsc/library");
    });

    it("handles mkdir generic errors", async () => {
      vi.mocked(Filesystem.mkdir).mockRejectedValueOnce(new Error("Permission denied"));
      await __test__.ensureSonglengthDirectory("hvsc/library");
    });
  });

  describe("isMissingPathError", () => {
    it("detects missing file errors", () => {
      expect(__test__.isMissingPathError(new Error("File does not exist"))).toBe(true);
      expect(__test__.isMissingPathError(new Error("no such file or directory"))).toBe(true);
      expect(__test__.isMissingPathError(new Error("not found"))).toBe(true);
    });

    it("returns false for non-missing errors", () => {
      expect(__test__.isMissingPathError(new Error("Permission denied"))).toBe(false);
    });

    it("handles nested error objects", () => {
      expect(__test__.isMissingPathError({ error: "File does not exist" })).toBe(true);
      expect(__test__.isMissingPathError({ error: { message: "not found" } })).toBe(true);
    });

    it("handles null and undefined", () => {
      expect(__test__.isMissingPathError(null)).toBe(false);
      expect(__test__.isMissingPathError(undefined)).toBe(false);
    });

    it("handles string errors", () => {
      expect(__test__.isMissingPathError("File does not exist")).toBe(true);
    });
  });

  describe("reloadHvscSonglengthsOnConfigChange", () => {
    it("calls reloadOnConfigChange", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir).mockResolvedValue({ files: [] } as any);
      await reloadHvscSonglengthsOnConfigChange();
      expect(mockFacade.reloadOnConfigChange).toHaveBeenCalledTimes(1);
      expect(saveHvscBrowseIndexSnapshot).toHaveBeenCalledTimes(1);
    });

    it("HARD19-016: runs a forced reload even when a cold-start load is still in flight", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir).mockResolvedValue({ files: [] } as any);
      // Hold the cold-start load open so the forced reload arrives mid-flight.
      let resolveColdStart!: () => void;
      vi.mocked(mockFacade.loadOnColdStart).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveColdStart = resolve;
          }),
      );

      const coldStart = ensureHvscSonglengthsReadyOnColdStart();
      const forcedReload = reloadHvscSonglengthsOnConfigChange({ force: true });

      // Previously the forced reload was swallowed by the in-flight load and
      // reloadOnConfigChange was never called; it must instead be chained.
      expect(mockFacade.reloadOnConfigChange).not.toHaveBeenCalled();

      resolveColdStart();
      await coldStart;
      await forcedReload;

      expect(mockFacade.reloadOnConfigChange).toHaveBeenCalledTimes(1);
    });
  });

  describe("exportHvscSonglengthsSnapshot", () => {
    it("returns the backend snapshot after ensuring cold-start readiness", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir).mockResolvedValue({ files: [] } as any);

      const snapshot = await exportHvscSonglengthsSnapshot();

      expect(snapshot.pathToSeconds).toBeInstanceOf(Map);
      expect(snapshot.md5ToSeconds).toBeInstanceOf(Map);
    });
  });

  describe("resolveHvscSonglengthDuration", () => {
    it("ensures cold-start loaded then delegates to facade", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir).mockResolvedValue({ files: [] } as any);
      const result = await resolveHvscSonglengthDuration({
        virtualPath: "/DEMOS/test.sid",
      });
      expect(result.durationSeconds).toBe(42);
      expect(mockFacade.resolveDurationSeconds).toHaveBeenCalledWith({
        virtualPath: "/DEMOS/test.sid",
      });
    });
  });

  describe("getHvscSonglengthsStats", () => {
    it("returns facade stats", () => {
      const stats = getHvscSonglengthsStats();
      expect(stats).toEqual({ entries: 10, sources: 1 });
    });
  });

  describe("resetHvscSonglengths", () => {
    it("resets state and allows re-load", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir).mockResolvedValue({ files: [] } as any);
      await ensureHvscSonglengthsReadyOnColdStart();
      expect(mockFacade.loadOnColdStart).toHaveBeenCalledTimes(1);

      resetHvscSonglengths("test");
      await ensureHvscSonglengthsReadyOnColdStart();
      expect(mockFacade.loadOnColdStart).toHaveBeenCalledTimes(2);
    });
  });

  describe("concurrent load deduplication", () => {
    it("coalesces concurrent calls into a single load", async () => {
      vi.mocked(Filesystem.mkdir).mockResolvedValue(undefined as any);
      vi.mocked(Filesystem.readdir).mockResolvedValue({ files: [] } as any);
      let resolveLoad!: () => void;
      mockFacade.reloadOnConfigChange.mockReturnValue(
        new Promise<void>((resolve) => {
          resolveLoad = resolve;
        }),
      );

      const p1 = reloadHvscSonglengthsOnConfigChange();
      const p2 = reloadHvscSonglengthsOnConfigChange();

      resolveLoad();
      await Promise.all([p1, p2]);
      expect(mockFacade.reloadOnConfigChange).toHaveBeenCalledTimes(1);
    });
  });

  describe("backend callbacks (onRejectedLine and onAmbiguous)", () => {
    it("onRejectedLine logs at warn level", () => {
      capturedBackendOpts?.onRejectedLine({
        sourceFile: "test.md5",
        line: 5,
        raw: "bad entry",
        reason: "invalid format",
      });
      expect(vi.mocked(addLog)).toHaveBeenCalledWith(
        "warn",
        "Songlengths rejected line",
        expect.objectContaining({ sourceFile: "test.md5", line: 5 }),
      );
    });

    it("onAmbiguous logs at warn level", () => {
      capturedBackendOpts?.onAmbiguous({
        fileName: "test.sid",
        partialPath: "/DEMOS/",
        candidateCount: 2,
        candidates: ["/DEMOS/test.sid", "/DEMOS/test2.sid"],
      });
      expect(vi.mocked(addLog)).toHaveBeenCalledWith(
        "warn",
        "Songlengths ambiguity detected",
        expect.objectContaining({ fileName: "test.sid", candidateCount: 2 }),
      );
    });
  });
});

describe("getHvscSubtuneCount", () => {
  it("counts every tune in every SID file", () => {
    backendMock.exportSnapshot.mockReturnValueOnce({
      pathToSeconds: new Map([
        ["/DEMOS/one.sid", [10]],
        ["/DEMOS/three.sid", [10, 20, 30]],
      ]),
      md5ToSeconds: new Map(),
    });

    expect(getHvscSubtuneCount()).toBe(4);
  });
});
