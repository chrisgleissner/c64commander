import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { exportHvscSonglengthsSnapshot } from "@/lib/hvsc/hvscSongLengthService";
import type { HvscStatus } from "@/lib/hvsc/hvscTypes";
import { addErrorLog } from "@/lib/logging";
import { useHvscReadyCounts } from "@/pages/playFiles/hooks/useHvscReadyCounts";

vi.mock("@/lib/hvsc/hvscSongLengthService", () => ({
  exportHvscSonglengthsSnapshot: vi.fn(),
}));

vi.mock("@/lib/logging", () => ({ addErrorLog: vi.fn() }));

type Snapshot = Awaited<ReturnType<typeof exportHvscSonglengthsSnapshot>>;

const snapshot = (entries: [string, number[]][] = []): Snapshot => ({
  pathToSeconds: new Map(entries),
  md5ToSeconds: new Map(),
});

const deferredSnapshot = () => {
  let resolve!: (value: Snapshot) => void;
  const promise = new Promise<Snapshot>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

const ready = (installedVersion = 82, completedAt?: string): HvscStatus => ({
  installedVersion,
  ingestionState: "ready",
  ...(completedAt
    ? {
        ingestionSummary: {
          totalSongs: 2,
          ingestedSongs: 2,
          failedSongs: 0,
          songlengthSyntaxErrors: 0,
          failedPaths: [],
          completedAt,
        },
      }
    : {}),
});

const renderCounts = (status: HvscStatus | null) =>
  renderHook(({ status }) => useHvscReadyCounts(status), { initialProps: { status } });

describe("useHvscReadyCounts", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(cleanup);

  it.each([null, { ...ready(), ingestionState: "updating" as const }, ready(0)])(
    "does not load counts for a missing, non-ready, or uninstalled library (%j)",
    (status) => {
      const { result } = renderCounts(status);
      expect(result.current).toBeUndefined();
      expect(exportHvscSonglengthsSnapshot).not.toHaveBeenCalled();
    },
  );

  it("counts files and all subsongs after the snapshot resolves", async () => {
    const pending = deferredSnapshot();
    vi.mocked(exportHvscSonglengthsSnapshot).mockReturnValue(pending.promise);
    const { result } = renderCounts(ready());
    expect(result.current).toBeUndefined();

    await act(async () => {
      pending.resolve(
        snapshot([
          ["/a.sid", [30, 60]],
          ["/b.sid", [90]],
        ]),
      );
    });

    expect(result.current).toEqual({ version: 82, completedAt: undefined, files: 2, tunes: 3 });
    expect(exportHvscSonglengthsSnapshot).toHaveBeenCalledTimes(1);
  });

  it("clears resolved counts when the library stops being ready", async () => {
    vi.mocked(exportHvscSonglengthsSnapshot).mockResolvedValue(snapshot());
    const { result, rerender } = renderCounts(ready());
    await act(async () => {});
    expect(result.current).toEqual({ version: 82, completedAt: undefined, files: 0, tunes: 0 });

    rerender({ status: { ...ready(), ingestionState: "updating" } });
    expect(result.current).toBeUndefined();
    expect(exportHvscSonglengthsSnapshot).toHaveBeenCalledTimes(1);
  });

  it("hides old counts and reloads when the same version has a new completion timestamp", async () => {
    const pending = deferredSnapshot();
    vi.mocked(exportHvscSonglengthsSnapshot)
      .mockResolvedValueOnce(snapshot([["/a.sid", [30]]]))
      .mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderCounts(ready(82, "2026-12-27T12:00:00Z"));
    await act(async () => {});
    expect(result.current).toEqual({ version: 82, completedAt: "2026-12-27T12:00:00Z", files: 1, tunes: 1 });

    rerender({ status: ready(82, "2026-12-28T12:00:00Z") });
    expect(result.current).toBeUndefined();
    await act(async () => {
      pending.resolve(snapshot([["/b.sid", [30, 60]]]));
    });
    expect(result.current).toEqual({ version: 82, completedAt: "2026-12-28T12:00:00Z", files: 1, tunes: 2 });
  });

  it("ignores a stale snapshot that resolves after the new version's counts", async () => {
    const oldSnapshot = deferredSnapshot();
    const newSnapshot = deferredSnapshot();
    vi.mocked(exportHvscSonglengthsSnapshot)
      .mockReturnValueOnce(oldSnapshot.promise)
      .mockReturnValueOnce(newSnapshot.promise);
    const { result, rerender } = renderCounts(ready(81));

    rerender({ status: ready(82) });
    await act(async () => {
      newSnapshot.resolve(snapshot([["/new.sid", [30, 60]]]));
    });
    expect(result.current).toEqual({ version: 82, completedAt: undefined, files: 1, tunes: 2 });

    await act(async () => {
      oldSnapshot.resolve(snapshot([["/old.sid", [90]]]));
    });
    expect(result.current).toEqual({ version: 82, completedAt: undefined, files: 1, tunes: 2 });
    expect(addErrorLog).not.toHaveBeenCalled();
  });

  it("logs the version, message, and stack when the snapshot rejects and leaves counts unavailable", async () => {
    const error = new Error("Snapshot unavailable");
    vi.mocked(exportHvscSonglengthsSnapshot).mockRejectedValue(error);
    const { result } = renderCounts(ready());
    await act(async () => {});

    expect(result.current).toBeUndefined();
    expect(addErrorLog).toHaveBeenCalledExactlyOnceWith("HVSC library counts could not be loaded", {
      version: 82,
      error: error.message,
      stack: error.stack,
    });
  });
});
