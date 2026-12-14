/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SKIP_VIEW_DEFER_MAX_MS,
  USER_TRANSPORT_COALESCE_MS,
  usePlaybackController,
} from "@/pages/playFiles/hooks/usePlaybackController";
import type { PlaylistItem } from "@/pages/playFiles/types";
import { executePlayPlan } from "@/lib/playback/playbackRouter";
import { getC64API } from "@/lib/c64api";
import { SupersededMachineTransitionError } from "@/lib/deviceInteraction/machineTransitionCoordinator";
import { spiedPlaybackTime } from "../../helpers/playbackTime";
import { useSoundingTune } from "@/pages/playFiles/hooks/useSoundingTune";

vi.mock("@/lib/archive/client", () => ({
  createArchiveClient: vi.fn(),
}));

vi.mock("@/lib/archive/execution", () => ({
  buildArchivePlayPlan: vi.fn(),
}));

vi.mock("@/lib/c64api", () => ({
  getC64API: vi.fn(() => ({})),
}));

vi.mock("@/lib/playback/playbackRouter", () => ({
  PlaybackLaunchOvertakenError: class extends Error {},
  buildPlayPlan: vi.fn((request) => request),
  executePlayPlan: vi.fn(async () => undefined),
  getRememberedUltimateSidBlob: vi.fn(() => null),
  tryFetchUltimateSidBlob: vi.fn(async () => null),
}));

vi.mock("@/lib/hvsc", () => ({
  getHvscDurationByMd5Seconds: vi.fn(async () => null),
  getHvscDurationsByMd5Seconds: vi.fn(async () => null),
}));

vi.mock("@/lib/sid/sidUtils", () => ({
  getSidSongCount: vi.fn(() => 1),
  computeSidMd5: vi.fn(async () => "mock-md5"),
}));

vi.mock("@/lib/logging", () => ({
  addErrorLog: vi.fn(),
  addLog: vi.fn(),
}));

vi.mock("@/lib/uiErrors", () => ({
  reportUserError: vi.fn(),
}));

vi.mock("@/lib/config/applyConfigFileReference", () => ({
  applyConfigFileReference: vi.fn(async () => undefined),
  ensureConfigFileReferenceAccessible: vi.fn(async () => undefined),
}));

const createPlaylistItem = (id: string, path: string): PlaylistItem => ({
  id,
  request: {
    source: "ultimate",
    path,
  },
  category: "prg",
  label: path.split("/").pop() ?? path,
  path,
  durationMs: 1_000,
  sourceId: null,
  sizeBytes: null,
  modifiedAt: null,
  addedAt: new Date(0).toISOString(),
  status: "ready",
  unavailableReason: null,
});

const createDeferred = <T,>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const renderSkipController = (
  playlist: PlaylistItem[],
  setCurrentIndex: (index: number) => void = vi.fn(),
  useStatefulProps: () => Partial<Parameters<typeof usePlaybackController>[0]> = () => ({}),
) =>
  renderHook(() =>
    usePlaybackController({
      playlist,
      setPlaylist: vi.fn(),
      currentIndex: 0,
      setCurrentIndex,
      isPlaying: true,
      setIsPlaying: vi.fn(),
      isPaused: false,
      setIsPaused: vi.fn(),
      setIsPlaylistLoading: vi.fn(),
      playbackTime: useState(() => spiedPlaybackTime({ setElapsedMs: vi.fn(), setPlayedMs: vi.fn() }))[0],
      durationMs: undefined,
      setDurationMs: vi.fn(),
      setCurrentSubsongCount: vi.fn(),
      setTrackInstanceId: vi.fn(),
      repeatEnabled: false,
      localEntriesBySourceId: new Map(),
      localSourceTreeUris: new Map(),
      deviceProduct: "C64 Ultimate",
      ensurePlaybackConnection: vi.fn().mockResolvedValue(undefined),
      resolveSonglengthDurationMsForPath: vi.fn().mockResolvedValue(null),
      applySonglengthsToItems: vi.fn().mockImplementation(async (items) => items),
      restoreVolumeOverrides: vi.fn().mockResolvedValue(undefined),
      applyAudioMixerUpdates: vi.fn().mockResolvedValue(undefined),
      buildEnabledSidMuteUpdates: vi.fn().mockReturnValue({}),
      captureSidMuteSnapshot: vi.fn().mockReturnValue({ volumes: {}, enablement: {} }),
      snapshotToUpdates: vi.fn().mockReturnValue({}),
      resolveEnabledSidVolumeItems: vi.fn().mockResolvedValue([]),
      dispatchVolume: vi.fn(),
      sidEnablement: {} as never,
      pauseMuteSnapshotRef: { current: null },
      pausingFromPauseRef: { current: false },
      resumingFromPauseRef: { current: false },
      ensureUnmuted: vi.fn().mockResolvedValue(undefined),
      playedClockRef: {
        current: {
          start: vi.fn(),
          stop: vi.fn(),
          pause: vi.fn(),
          resume: vi.fn(),
          reset: vi.fn(),
          current: vi.fn().mockReturnValue(0),
        },
      },
      trackStartedAtRef: { current: null },
      ...useSoundingTune(),
      trackInstanceIdRef: { current: 0 },
      autoAdvanceGuardRef: { current: null },
      playStartInFlightRef: { current: false },
      cancelAutoAdvance: vi.fn(),
      enqueuePlayTransition: vi.fn().mockImplementation(async (task) => task()),
      durationSeconds: 45,
      setAutoAdvanceDueAtMs: vi.fn(),
      trace: (fn: (...args: unknown[]) => unknown) => fn,
      ...useStatefulProps(),
    }),
  );

describe("usePlaybackController play transition supersession", () => {
  beforeEach(() => {
    vi.mocked(getC64API).mockImplementation(() => ({}) as never);
    vi.clearAllMocks();
    vi.mocked(executePlayPlan).mockReset();
    vi.mocked(executePlayPlan).mockImplementation(async () => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces four rapid user next taps into one play of the final target", async () => {
    vi.useFakeTimers();
    const firstItem = createPlaylistItem("track-a", "/PROGRAMS/track-a.prg");
    const secondItem = createPlaylistItem("track-b", "/PROGRAMS/track-b.prg");
    const thirdItem = createPlaylistItem("track-c", "/PROGRAMS/track-c.prg");
    const fourthItem = createPlaylistItem("track-d", "/PROGRAMS/track-d.prg");
    const fifthItem = createPlaylistItem("track-e", "/PROGRAMS/track-e.prg");
    const playlist = [firstItem, secondItem, thirdItem, fourthItem, fifthItem];

    const { result } = renderHook(() =>
      usePlaybackController({
        playlist,
        setPlaylist: vi.fn(),
        currentIndex: 0,
        setCurrentIndex: vi.fn(),
        isPlaying: true,
        setIsPlaying: vi.fn(),
        isPaused: false,
        setIsPaused: vi.fn(),
        setIsPlaylistLoading: vi.fn(),
        playbackTime: useState(() => spiedPlaybackTime({ setElapsedMs: vi.fn(), setPlayedMs: vi.fn() }))[0],
        durationMs: undefined,
        setDurationMs: vi.fn(),
        setCurrentSubsongCount: vi.fn(),
        setTrackInstanceId: vi.fn(),
        repeatEnabled: false,
        localEntriesBySourceId: new Map(),
        localSourceTreeUris: new Map(),
        deviceProduct: "C64 Ultimate",
        ensurePlaybackConnection: vi.fn().mockResolvedValue(undefined),
        resolveSonglengthDurationMsForPath: vi.fn().mockResolvedValue(null),
        applySonglengthsToItems: vi.fn().mockImplementation(async (items) => items),
        restoreVolumeOverrides: vi.fn().mockResolvedValue(undefined),
        applyAudioMixerUpdates: vi.fn().mockResolvedValue(undefined),
        buildEnabledSidMuteUpdates: vi.fn().mockReturnValue({}),
        captureSidMuteSnapshot: vi.fn().mockReturnValue({ volumes: {}, enablement: {} }),
        snapshotToUpdates: vi.fn().mockReturnValue({}),
        resolveEnabledSidVolumeItems: vi.fn().mockResolvedValue([]),
        dispatchVolume: vi.fn(),
        sidEnablement: {} as never,
        pauseMuteSnapshotRef: { current: null },
        pausingFromPauseRef: { current: false },
        resumingFromPauseRef: { current: false },
        ensureUnmuted: vi.fn().mockResolvedValue(undefined),
        playedClockRef: {
          current: {
            start: vi.fn(),
            stop: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
            reset: vi.fn(),
            current: vi.fn().mockReturnValue(0),
          },
        },
        trackStartedAtRef: { current: null },
        ...useSoundingTune(),
        trackInstanceIdRef: { current: 0 },
        autoAdvanceGuardRef: { current: null },
        playStartInFlightRef: { current: false },
        cancelAutoAdvance: vi.fn(),
        enqueuePlayTransition: vi.fn().mockImplementation(async (task) => task()),
        durationSeconds: 45,
        setAutoAdvanceDueAtMs: vi.fn(),
        trace: (fn: (...args: unknown[]) => unknown) => fn,
      }),
    );

    const skips = [
      result.current.handleNext("user"),
      result.current.handleNext("user"),
      result.current.handleNext("user"),
      result.current.handleNext("user"),
    ];

    expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
    });
    await Promise.all(skips);

    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ path: "/PROGRAMS/track-e.prg" }),
      expect.anything(),
    );
  });

  it("starts a single Next at once, without waiting for further presses", async () => {
    vi.useFakeTimers();
    const firstItem = createPlaylistItem("track-a", "/PROGRAMS/track-a.prg");
    const secondItem = createPlaylistItem("track-b", "/PROGRAMS/track-b.prg");
    const thirdItem = createPlaylistItem("track-c", "/PROGRAMS/track-c.prg");
    const fourthItem = createPlaylistItem("track-d", "/PROGRAMS/track-d.prg");
    const fifthItem = createPlaylistItem("track-e", "/PROGRAMS/track-e.prg");
    const playlist = [firstItem, secondItem, thirdItem, fourthItem, fifthItem];

    const { result } = renderHook(() =>
      usePlaybackController({
        playlist,
        setPlaylist: vi.fn(),
        currentIndex: 0,
        setCurrentIndex: vi.fn(),
        isPlaying: true,
        setIsPlaying: vi.fn(),
        isPaused: false,
        setIsPaused: vi.fn(),
        setIsPlaylistLoading: vi.fn(),
        playbackTime: useState(() => spiedPlaybackTime({ setElapsedMs: vi.fn(), setPlayedMs: vi.fn() }))[0],
        durationMs: undefined,
        setDurationMs: vi.fn(),
        setCurrentSubsongCount: vi.fn(),
        setTrackInstanceId: vi.fn(),
        repeatEnabled: false,
        localEntriesBySourceId: new Map(),
        localSourceTreeUris: new Map(),
        deviceProduct: "C64 Ultimate",
        ensurePlaybackConnection: vi.fn().mockResolvedValue(undefined),
        resolveSonglengthDurationMsForPath: vi.fn().mockResolvedValue(null),
        applySonglengthsToItems: vi.fn().mockImplementation(async (items) => items),
        restoreVolumeOverrides: vi.fn().mockResolvedValue(undefined),
        applyAudioMixerUpdates: vi.fn().mockResolvedValue(undefined),
        buildEnabledSidMuteUpdates: vi.fn().mockReturnValue({}),
        captureSidMuteSnapshot: vi.fn().mockReturnValue({ volumes: {}, enablement: {} }),
        snapshotToUpdates: vi.fn().mockReturnValue({}),
        resolveEnabledSidVolumeItems: vi.fn().mockResolvedValue([]),
        dispatchVolume: vi.fn(),
        sidEnablement: {} as never,
        pauseMuteSnapshotRef: { current: null },
        pausingFromPauseRef: { current: false },
        resumingFromPauseRef: { current: false },
        ensureUnmuted: vi.fn().mockResolvedValue(undefined),
        playedClockRef: {
          current: {
            start: vi.fn(),
            stop: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
            reset: vi.fn(),
            current: vi.fn().mockReturnValue(0),
          },
        },
        trackStartedAtRef: { current: null },
        ...useSoundingTune(),
        trackInstanceIdRef: { current: 0 },
        autoAdvanceGuardRef: { current: null },
        playStartInFlightRef: { current: false },
        cancelAutoAdvance: vi.fn(),
        enqueuePlayTransition: vi.fn().mockImplementation(async (task) => task()),
        durationSeconds: 45,
        setAutoAdvanceDueAtMs: vi.fn(),
        trace: (fn: (...args: unknown[]) => unknown) => fn,
      }),
    );

    const skip = result.current.handleNext("user");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
    });
    await skip;
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ path: "/PROGRAMS/track-b.prg" }),
      expect.anything(),
    );
  });

  describe("showing the tune a skip chose", () => {
    const sidWithoutLength = (id: string): PlaylistItem => ({
      ...createPlaylistItem(id, `/MUSIC/${id}.sid`),
      category: "sid",
      durationMs: undefined,
    });

    it("waits for a single Next's launch to get under way, but never longer than its bound", async () => {
      vi.useFakeTimers();
      const length = createDeferred<number | null>();
      const setCurrentIndex = vi.fn();
      const { result } = renderSkipController(
        [sidWithoutLength("tune-a"), sidWithoutLength("tune-b")],
        setCurrentIndex,
        () => ({ resolveSonglengthDurationMsForPath: vi.fn(() => length.promise) }),
      );

      const skip = result.current.handleNext("user");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(setCurrentIndex).not.toHaveBeenCalledWith(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(SKIP_VIEW_DEFER_MAX_MS);
      });
      expect(setCurrentIndex).toHaveBeenCalledWith(1);

      length.resolve(null);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
      });
      await skip;
    });

    it("shows a single Next's tune as soon as its launch is under way, before the launch finishes", async () => {
      vi.useFakeTimers();
      const launch = createDeferred<undefined>();
      vi.mocked(executePlayPlan).mockImplementation(() => launch.promise);
      const setCurrentIndex = vi.fn();
      const { result } = renderSkipController(
        [
          createPlaylistItem("track-a", "/PROGRAMS/track-a.prg"),
          createPlaylistItem("track-b", "/PROGRAMS/track-b.prg"),
        ],
        setCurrentIndex,
      );

      const skip = result.current.handleNext("user");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });

      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
      expect(setCurrentIndex).toHaveBeenCalledWith(1);
      launch.resolve(undefined);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
      });
      await skip;
    });

    it("shows at once a press that has to wait for the skip still launching", async () => {
      vi.useFakeTimers();
      const length = createDeferred<number | null>();
      const setCurrentIndex = vi.fn();
      const { result } = renderSkipController(
        [sidWithoutLength("tune-a"), sidWithoutLength("tune-b"), sidWithoutLength("tune-c")],
        setCurrentIndex,
        () => ({ resolveSonglengthDurationMsForPath: vi.fn(() => length.promise) }),
      );

      const first = result.current.handleNext("user");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      const second = result.current.handleNext("user");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });

      expect(setCurrentIndex).toHaveBeenLastCalledWith(2);
      length.resolve(null);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SKIP_VIEW_DEFER_MAX_MS + USER_TRANSPORT_COALESCE_MS);
      });
      await Promise.all([first, second]);
    });
  });

  it("coalesces rapid previous taps into one play of the final target", async () => {
    vi.useFakeTimers();
    const firstItem = createPlaylistItem("track-a", "/PROGRAMS/track-a.prg");
    const secondItem = createPlaylistItem("track-b", "/PROGRAMS/track-b.prg");
    const thirdItem = createPlaylistItem("track-c", "/PROGRAMS/track-c.prg");
    const playlist = [firstItem, secondItem, thirdItem];

    const { result } = renderHook(() =>
      usePlaybackController({
        playlist,
        setPlaylist: vi.fn(),
        currentIndex: 2,
        setCurrentIndex: vi.fn(),
        isPlaying: true,
        setIsPlaying: vi.fn(),
        isPaused: false,
        setIsPaused: vi.fn(),
        setIsPlaylistLoading: vi.fn(),
        playbackTime: useState(() => spiedPlaybackTime({ setElapsedMs: vi.fn(), setPlayedMs: vi.fn() }))[0],
        durationMs: undefined,
        setDurationMs: vi.fn(),
        setCurrentSubsongCount: vi.fn(),
        setTrackInstanceId: vi.fn(),
        repeatEnabled: false,
        localEntriesBySourceId: new Map(),
        localSourceTreeUris: new Map(),
        deviceProduct: "C64 Ultimate",
        ensurePlaybackConnection: vi.fn().mockResolvedValue(undefined),
        resolveSonglengthDurationMsForPath: vi.fn().mockResolvedValue(null),
        applySonglengthsToItems: vi.fn().mockImplementation(async (items) => items),
        restoreVolumeOverrides: vi.fn().mockResolvedValue(undefined),
        applyAudioMixerUpdates: vi.fn().mockResolvedValue(undefined),
        buildEnabledSidMuteUpdates: vi.fn().mockReturnValue({}),
        captureSidMuteSnapshot: vi.fn().mockReturnValue({ volumes: {}, enablement: {} }),
        snapshotToUpdates: vi.fn().mockReturnValue({}),
        resolveEnabledSidVolumeItems: vi.fn().mockResolvedValue([]),
        dispatchVolume: vi.fn(),
        sidEnablement: {} as never,
        pauseMuteSnapshotRef: { current: null },
        pausingFromPauseRef: { current: false },
        resumingFromPauseRef: { current: false },
        ensureUnmuted: vi.fn().mockResolvedValue(undefined),
        playedClockRef: {
          current: {
            start: vi.fn(),
            stop: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
            reset: vi.fn(),
            current: vi.fn().mockReturnValue(0),
          },
        },
        trackStartedAtRef: { current: null },
        ...useSoundingTune(),
        trackInstanceIdRef: { current: 1 },
        autoAdvanceGuardRef: { current: null },
        playStartInFlightRef: { current: false },
        cancelAutoAdvance: vi.fn(),
        enqueuePlayTransition: vi.fn().mockImplementation(async (task) => task()),
        durationSeconds: 45,
        setAutoAdvanceDueAtMs: vi.fn(),
        trace: (fn: (...args: unknown[]) => unknown) => fn,
      }),
    );

    const skips = [result.current.handlePrevious(), result.current.handlePrevious()];

    expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
    });
    await Promise.all(skips);

    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ path: "/PROGRAMS/track-a.prg" }),
      expect.anything(),
    );
  });

  // The playlist's played clock reads ten minutes in every case: Prev must judge the current item alone.
  it.each([
    { state: "playing", itemMs: 0, presses: 1, expected: "/PROGRAMS/track-b.prg" },
    { state: "playing", itemMs: 2999, presses: 1, expected: "/PROGRAMS/track-b.prg" },
    { state: "playing", itemMs: 3000, presses: 1, expected: "/PROGRAMS/track-c.prg" },
    { state: "playing", itemMs: 45_000, presses: 1, expected: "/PROGRAMS/track-c.prg" },
    { state: "playing", itemMs: 45_000, presses: 2, expected: "/PROGRAMS/track-b.prg" },
    { state: "paused", itemMs: 1000, presses: 1, expected: "/PROGRAMS/track-b.prg" },
    { state: "paused", itemMs: 3000, presses: 1, expected: "/PROGRAMS/track-c.prg" },
  ])(
    "Prev with the current item $state at $itemMs ms, pressed $presses time(s), plays $expected",
    async ({ state, itemMs, presses, expected }) => {
      vi.useFakeTimers();
      const paused = state === "paused";
      const startedAtMs = Date.now() - (paused ? 600_000 : itemMs);
      vi.mocked(getC64API).mockImplementation(() => ({ machineResume: vi.fn().mockResolvedValue(undefined) }) as never);
      const firstItem = createPlaylistItem("track-a", "/PROGRAMS/track-a.prg");
      const secondItem = createPlaylistItem("track-b", "/PROGRAMS/track-b.prg");
      const thirdItem = createPlaylistItem("track-c", "/PROGRAMS/track-c.prg");
      const playlist = [firstItem, secondItem, thirdItem];

      const { result } = renderHook(() =>
        usePlaybackController({
          playlist,
          setPlaylist: vi.fn(),
          currentIndex: 2,
          setCurrentIndex: vi.fn(),
          isPlaying: true,
          setIsPlaying: vi.fn(),
          isPaused: paused,
          setIsPaused: vi.fn(),
          setIsPlaylistLoading: vi.fn(),
          playbackTime: useState(() =>
            spiedPlaybackTime({ elapsedMs: itemMs, setElapsedMs: vi.fn(), setPlayedMs: vi.fn() }),
          )[0],
          durationMs: undefined,
          setDurationMs: vi.fn(),
          setCurrentSubsongCount: vi.fn(),
          setTrackInstanceId: vi.fn(),
          repeatEnabled: false,
          localEntriesBySourceId: new Map(),
          localSourceTreeUris: new Map(),
          deviceProduct: "C64 Ultimate",
          ensurePlaybackConnection: vi.fn().mockResolvedValue(undefined),
          resolveSonglengthDurationMsForPath: vi.fn().mockResolvedValue(null),
          applySonglengthsToItems: vi.fn().mockImplementation(async (items) => items),
          restoreVolumeOverrides: vi.fn().mockResolvedValue(undefined),
          applyAudioMixerUpdates: vi.fn().mockResolvedValue(undefined),
          buildEnabledSidMuteUpdates: vi.fn().mockReturnValue({}),
          captureSidMuteSnapshot: vi.fn().mockReturnValue({ volumes: {}, enablement: {} }),
          snapshotToUpdates: vi.fn().mockReturnValue({}),
          resolveEnabledSidVolumeItems: vi.fn().mockResolvedValue([]),
          dispatchVolume: vi.fn(),
          sidEnablement: {} as never,
          pauseMuteSnapshotRef: { current: null },
          pausingFromPauseRef: { current: false },
          resumingFromPauseRef: { current: false },
          ensureUnmuted: vi.fn().mockResolvedValue(undefined),
          playedClockRef: {
            current: {
              start: vi.fn(),
              stop: vi.fn(),
              pause: vi.fn(),
              resume: vi.fn(),
              reset: vi.fn(),
              current: vi.fn().mockReturnValue(600_000),
            },
          },
          trackStartedAtRef: { current: startedAtMs },
          ...useSoundingTune(),
          trackInstanceIdRef: { current: 1 },
          autoAdvanceGuardRef: { current: null },
          playStartInFlightRef: { current: false },
          cancelAutoAdvance: vi.fn(),
          enqueuePlayTransition: vi.fn().mockImplementation(async (task) => task()),
          durationSeconds: 45,
          setAutoAdvanceDueAtMs: vi.fn(),
          trace: (fn: (...args: unknown[]) => unknown) => fn,
        }),
      );

      const skips = Array.from({ length: presses }, () => result.current.handlePrevious());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
      });
      await Promise.all(skips);

      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ path: expected }),
        expect.anything(),
      );
    },
  );

  it.each([
    { first: "handlePrevious", expected: ["/PROGRAMS/track-c.prg", "/PROGRAMS/track-b.prg"] },
    { first: "handleNext", expected: ["/PROGRAMS/track-d.prg", "/PROGRAMS/track-c.prg"] },
  ] as const)(
    "Prev pressed while the item chosen by $first is still launching goes back from that item",
    async ({ first, expected }) => {
      vi.useFakeTimers();
      const playlist = ["a", "b", "c", "d", "e"].map((name) =>
        createPlaylistItem(`track-${name}`, `/PROGRAMS/track-${name}.prg`),
      );
      const firstLaunch = createDeferred<void>();
      vi.mocked(executePlayPlan).mockImplementationOnce(() => firstLaunch.promise);
      const { result } = renderSkipController(playlist, vi.fn(), () => ({
        currentIndex: 2,
        trackStartedAtRef: { current: Date.now() - 45_000 },
      }));

      const skips = [result.current[first]()];
      await act(async () => {
        await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
      });
      skips.push(result.current.handlePrevious());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
        firstLaunch.resolve();
        await Promise.all(skips);
      });

      expect(vi.mocked(executePlayPlan).mock.calls.map(([, plan]) => (plan as { path: string }).path)).toEqual(
        expected,
      );
    },
  );

  it("launches only the latest of several skips that queued behind a launch still in flight", async () => {
    vi.useFakeTimers();
    const playlist = ["a", "b", "c", "d", "e"].map((name) =>
      createPlaylistItem(`track-${name}`, `/PROGRAMS/track-${name}.prg`),
    );
    const firstLaunch = createDeferred<void>();
    vi.mocked(executePlayPlan).mockImplementationOnce(() => firstLaunch.promise);

    const { result } = renderSkipController(playlist);
    const skips: Promise<void>[] = [];
    for (let tap = 0; tap < 3; tap += 1) {
      skips.push(result.current.handleNext("user"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
      });
    }
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstLaunch.resolve();
      await Promise.all(skips);
    });

    expect(vi.mocked(executePlayPlan).mock.calls.map(([, plan]) => (plan as { path: string }).path)).toEqual([
      "/PROGRAMS/track-b.prg",
      "/PROGRAMS/track-d.prg",
    ]);
  });

  // Issue #468: until the skip's launch finished, the chosen track showed the previous track's length and
  // the playlist total counted it with that length.
  it.each([
    { skip: "handleNext", from: 0, to: 1 },
    { skip: "handlePrevious", from: 1, to: 0 },
  ] as const)(
    "gives the chosen track its own length while the $skip launch is in flight",
    async ({ skip, from, to }) => {
      vi.useFakeTimers();
      const playlist = [
        { ...createPlaylistItem("commando", "/MUSICIANS/H/Hubbard_Rob/Commando.sid"), durationMs: 236_000 },
        { ...createPlaylistItem("monty", "/MUSICIANS/H/Hubbard_Rob/Monty_on_the_Run.sid"), durationMs: 350_000 },
      ];
      const { result } = renderSkipController(playlist, undefined, () => {
        const [currentIndex, setCurrentIndex] = useState(from);
        const [isPlaying, setIsPlaying] = useState(false);
        const [durationMs, setDurationMs] = useState<number | undefined>(undefined);
        return { currentIndex, setCurrentIndex, isPlaying, setIsPlaying, durationMs, setDurationMs };
      });
      await act(async () => {
        await result.current.playItem(playlist[from], { playlistIndex: from });
      });
      const skipLaunch = createDeferred<void>();
      vi.mocked(executePlayPlan).mockImplementationOnce(() => skipLaunch.promise);

      let pendingSkip: Promise<void> = Promise.resolve();
      await act(async () => {
        pendingSkip = result.current[skip]();
        await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
      });

      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(2);
      expect(result.current.playlistItemDuration(playlist[to], to)).toBe(playlist[to].durationMs);

      await act(async () => {
        skipLaunch.resolve();
        await pendingSkip;
      });

      expect(result.current.playlistItemDuration(playlist[to], to)).toBe(playlist[to].durationMs);
    },
  );

  // A chosen track without a known length showed the default length during its launch, against the elapsed time of
  // the track still playing, and then jumped to its resolved length.
  it("shows no length for a chosen track without a known length until its launch has finished", async () => {
    vi.useFakeTimers();
    const playlist = [
      { ...createPlaylistItem("commando", "/MUSICIANS/H/Hubbard_Rob/Commando.sid"), durationMs: 236_000 },
      { ...createPlaylistItem("unknown", "/GAMES/Unknown_Length.prg"), durationMs: undefined },
    ];
    const { result } = renderSkipController(playlist, undefined, () => {
      const [currentIndex, setCurrentIndex] = useState(0);
      const [isPlaying, setIsPlaying] = useState(false);
      const [durationMs, setDurationMs] = useState<number | undefined>(undefined);
      return { currentIndex, setCurrentIndex, isPlaying, setIsPlaying, durationMs, setDurationMs };
    });
    await act(async () => {
      await result.current.playItem(playlist[0], { playlistIndex: 0 });
    });
    expect(result.current.chosenTrackLaunching).toBe(false);
    const skipLaunch = createDeferred<void>();
    vi.mocked(executePlayPlan).mockImplementationOnce(() => skipLaunch.promise);

    let pendingSkip: Promise<void> = Promise.resolve();
    await act(async () => {
      pendingSkip = result.current.handleNext();
      await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
    });

    expect(result.current.playlistItemDuration(playlist[1], 1)).toBeUndefined();
    expect(result.current.chosenTrackLaunching).toBe(true);

    await act(async () => {
      skipLaunch.resolve();
      await pendingSkip;
    });

    expect(result.current.playlistItemDuration(playlist[1], 1)).toBe(45_000);
    expect(result.current.chosenTrackLaunching).toBe(false);
  });

  it("drops a skip already queued behind a launch when Stop arrives before it runs", async () => {
    vi.useFakeTimers();
    vi.mocked(getC64API).mockReturnValue({ machineReset: vi.fn().mockResolvedValue(undefined) } as never);
    const playlist = ["a", "b", "c"].map((name) => createPlaylistItem(`track-${name}`, `/PROGRAMS/track-${name}.prg`));
    const firstLaunch = createDeferred<void>();
    vi.mocked(executePlayPlan).mockImplementationOnce(() => firstLaunch.promise);
    const { result } = renderSkipController(playlist);

    const skips = [result.current.handleNext("user")];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
    });
    skips.push(result.current.handleNext("user"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
    });
    await act(async () => {
      await result.current.handleStop();
      firstLaunch.resolve();
      await Promise.all(skips);
    });

    expect(vi.mocked(executePlayPlan).mock.calls.map(([, plan]) => (plan as { path: string }).path)).toEqual([
      "/PROGRAMS/track-b.prg",
    ]);
  });

  it("counts a skip from the track the listener chose when the launch they skipped past finishes mid-gesture", async () => {
    vi.useFakeTimers();
    const playlist = ["a", "b", "c", "d", "e"].map((name) =>
      createPlaylistItem(`track-${name}`, `/PROGRAMS/track-${name}.prg`),
    );
    const firstLaunch = createDeferred<void>();
    vi.mocked(executePlayPlan).mockImplementationOnce(() => firstLaunch.promise);
    const visibleIndexes: number[] = [];
    const { result } = renderSkipController(playlist, (index) => visibleIndexes.push(index));
    const tap = async (skip: () => Promise<void>, skips: Promise<void>[]) => {
      skips.push(skip());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
      });
    };

    const skips: Promise<void>[] = [];
    await tap(() => result.current.handleNext("user"), skips);
    skips.push(result.current.handlePrevious());
    await act(async () => {
      firstLaunch.resolve();
      await firstLaunch.promise;
    });
    await tap(() => result.current.handleNext("user"), skips);
    await act(async () => {
      await Promise.all(skips);
    });

    const launchedPaths = vi.mocked(executePlayPlan).mock.calls.map(([, plan]) => (plan as { path: string }).path);
    expect(launchedPaths.at(-1)).toBe("/PROGRAMS/track-b.prg");
    expect(visibleIndexes.at(-1)).toBe(1);
  });

  it("lets a newer play request supersede an older queued transition", async () => {
    const firstItem = createPlaylistItem("track-a", "/PROGRAMS/track-a.prg");
    const secondItem = createPlaylistItem("track-b", "/PROGRAMS/track-b.prg");
    const playlist = [firstItem, secondItem];
    const setCurrentIndex = vi.fn();
    const setIsPlaying = vi.fn();
    const setIsPaused = vi.fn();
    const setElapsedMs = vi.fn();
    const setPlayedMs = vi.fn();
    const setDurationMs = vi.fn();
    const setCurrentSubsongCount = vi.fn();
    const setTrackInstanceId = vi.fn();
    const setAutoAdvanceDueAtMs = vi.fn();
    const runLatest = { current: null as null | (() => Promise<void>) };
    const rejectLatest = { current: null as null | ((error: Error) => void) };

    const enqueuePlayTransition = vi.fn((task: () => Promise<void>) => {
      if (rejectLatest.current) {
        rejectLatest.current(new SupersededMachineTransitionError("running"));
        rejectLatest.current = null;
      }
      return new Promise<void>((resolve, reject) => {
        rejectLatest.current = reject;
        runLatest.current = async () => {
          rejectLatest.current = null;
          try {
            await task();
            resolve();
          } catch (error) {
            reject(error as Error);
          }
        };
      });
    });

    const { result } = renderHook(() =>
      usePlaybackController({
        playlist,
        setPlaylist: vi.fn(),
        currentIndex: 0,
        setCurrentIndex,
        isPlaying: false,
        setIsPlaying,
        isPaused: false,
        setIsPaused,
        setIsPlaylistLoading: vi.fn(),
        playbackTime: useState(() => spiedPlaybackTime({ setElapsedMs, setPlayedMs }))[0],
        durationMs: undefined,
        setDurationMs,
        setCurrentSubsongCount,
        setTrackInstanceId,
        repeatEnabled: false,
        localEntriesBySourceId: new Map(),
        localSourceTreeUris: new Map(),
        deviceProduct: "C64 Ultimate",
        ensurePlaybackConnection: vi.fn().mockResolvedValue(undefined),
        resolveSonglengthDurationMsForPath: vi.fn().mockResolvedValue(null),
        applySonglengthsToItems: vi.fn().mockImplementation(async (items) => items),
        restoreVolumeOverrides: vi.fn().mockResolvedValue(undefined),
        applyAudioMixerUpdates: vi.fn().mockResolvedValue(undefined),
        buildEnabledSidMuteUpdates: vi.fn().mockReturnValue({}),
        captureSidMuteSnapshot: vi.fn().mockReturnValue({ volumes: {}, enablement: {} }),
        snapshotToUpdates: vi.fn().mockReturnValue({}),
        resolveEnabledSidVolumeItems: vi.fn().mockResolvedValue([]),
        dispatchVolume: vi.fn(),
        sidEnablement: {} as never,
        pauseMuteSnapshotRef: { current: null },
        pausingFromPauseRef: { current: false },
        resumingFromPauseRef: { current: false },
        ensureUnmuted: vi.fn().mockResolvedValue(undefined),
        playedClockRef: {
          current: {
            start: vi.fn(),
            stop: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
            reset: vi.fn(),
            current: vi.fn().mockReturnValue(0),
          },
        },
        trackStartedAtRef: { current: null },
        ...useSoundingTune(),
        trackInstanceIdRef: { current: 0 },
        autoAdvanceGuardRef: { current: null },
        playStartInFlightRef: { current: false },
        cancelAutoAdvance: vi.fn(),
        enqueuePlayTransition,
        durationSeconds: 45,
        setAutoAdvanceDueAtMs,
        trace: (fn: (...args: unknown[]) => unknown) => fn,
      }),
    );

    const firstPromise = result.current.playItem(firstItem, { playlistIndex: 0 });
    const firstOutcome = firstPromise.then(
      () => null,
      (error) => error,
    );
    const secondPromise = result.current.playItem(secondItem, { playlistIndex: 1 });

    expect(enqueuePlayTransition).toHaveBeenCalledTimes(2);
    expect(runLatest.current).not.toBeNull();

    await runLatest.current?.();

    await expect(firstOutcome).resolves.toBeInstanceOf(SupersededMachineTransitionError);
    await expect(secondPromise).resolves.toBeUndefined();

    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ path: "/PROGRAMS/track-b.prg", durationMs: 1_000 }),
      expect.objectContaining({}),
    );
    expect(setCurrentIndex).toHaveBeenCalledWith(1);
    expect(setIsPlaying).toHaveBeenCalledWith(true);
    expect(setIsPaused).toHaveBeenCalledWith(false);
  });

  it("cleans up a pending user skip when the controller unmounts", async () => {
    vi.useFakeTimers();
    const firstItem = createPlaylistItem("track-a", "/PROGRAMS/track-a.prg");
    const secondItem = createPlaylistItem("track-b", "/PROGRAMS/track-b.prg");
    const playlist = [firstItem, secondItem];
    const setCurrentIndex = vi.fn();
    const setIsPlaying = vi.fn();
    const setIsPaused = vi.fn();
    const setElapsedMs = vi.fn();
    const setPlayedMs = vi.fn();
    const setDurationMs = vi.fn();
    const setCurrentSubsongCount = vi.fn();
    const setTrackInstanceId = vi.fn();
    const setAutoAdvanceDueAtMs = vi.fn();
    const enqueuePlayTransition = vi.fn(async (task: () => Promise<void>) => task());

    const { result, unmount } = renderHook(() =>
      usePlaybackController({
        playlist,
        setPlaylist: vi.fn(),
        currentIndex: 0,
        setCurrentIndex,
        isPlaying: false,
        setIsPlaying,
        isPaused: false,
        setIsPaused,
        setIsPlaylistLoading: vi.fn(),
        playbackTime: useState(() => spiedPlaybackTime({ setElapsedMs, setPlayedMs }))[0],
        durationMs: undefined,
        setDurationMs,
        setCurrentSubsongCount,
        setTrackInstanceId,
        repeatEnabled: false,
        localEntriesBySourceId: new Map(),
        localSourceTreeUris: new Map(),
        deviceProduct: "C64 Ultimate",
        ensurePlaybackConnection: vi.fn().mockResolvedValue(undefined),
        resolveSonglengthDurationMsForPath: vi.fn().mockResolvedValue(null),
        applySonglengthsToItems: vi.fn().mockImplementation(async (items) => items),
        restoreVolumeOverrides: vi.fn().mockResolvedValue(undefined),
        applyAudioMixerUpdates: vi.fn().mockResolvedValue(undefined),
        buildEnabledSidMuteUpdates: vi.fn().mockReturnValue({}),
        captureSidMuteSnapshot: vi.fn().mockReturnValue({ volumes: {}, enablement: {} }),
        snapshotToUpdates: vi.fn().mockReturnValue({}),
        resolveEnabledSidVolumeItems: vi.fn().mockResolvedValue([]),
        dispatchVolume: vi.fn(),
        sidEnablement: {} as never,
        pauseMuteSnapshotRef: { current: null },
        pausingFromPauseRef: { current: false },
        resumingFromPauseRef: { current: false },
        ensureUnmuted: vi.fn().mockResolvedValue(undefined),
        playedClockRef: {
          current: {
            start: vi.fn(),
            stop: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
            reset: vi.fn(),
            current: vi.fn().mockReturnValue(0),
          },
        },
        trackStartedAtRef: { current: null },
        ...useSoundingTune(),
        trackInstanceIdRef: { current: 0 },
        autoAdvanceGuardRef: { current: null },
        playStartInFlightRef: { current: false },
        cancelAutoAdvance: vi.fn(),
        enqueuePlayTransition,
        durationSeconds: 45,
        setAutoAdvanceDueAtMs,
        trace: (fn: (...args: unknown[]) => unknown) => fn,
      }),
    );

    const pendingSkip = result.current.handleNext("user");
    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS);
    });

    await expect(pendingSkip).resolves.toBeUndefined();
    expect(enqueuePlayTransition).not.toHaveBeenCalled();
    expect(executePlayPlan).not.toHaveBeenCalled();
  });

  it("flushes a pending user skip on unmount while playback remains active", async () => {
    vi.useFakeTimers();
    const firstItem = createPlaylistItem("track-a", "/PROGRAMS/track-a.prg");
    const secondItem = createPlaylistItem("track-b", "/PROGRAMS/track-b.prg");
    const playlist = [firstItem, secondItem];
    const enqueuePlayTransition = vi.fn(async (task: () => Promise<void>) => task());

    const { result, unmount } = renderHook(() =>
      usePlaybackController({
        playlist,
        setPlaylist: vi.fn(),
        currentIndex: 0,
        setCurrentIndex: vi.fn(),
        isPlaying: true,
        setIsPlaying: vi.fn(),
        isPaused: false,
        setIsPaused: vi.fn(),
        setIsPlaylistLoading: vi.fn(),
        playbackTime: useState(() => spiedPlaybackTime({ setElapsedMs: vi.fn(), setPlayedMs: vi.fn() }))[0],
        durationMs: undefined,
        setDurationMs: vi.fn(),
        setCurrentSubsongCount: vi.fn(),
        setTrackInstanceId: vi.fn(),
        repeatEnabled: false,
        localEntriesBySourceId: new Map(),
        localSourceTreeUris: new Map(),
        deviceProduct: "C64 Ultimate",
        ensurePlaybackConnection: vi.fn().mockResolvedValue(undefined),
        resolveSonglengthDurationMsForPath: vi.fn().mockResolvedValue(null),
        applySonglengthsToItems: vi.fn().mockImplementation(async (items) => items),
        restoreVolumeOverrides: vi.fn().mockResolvedValue(undefined),
        applyAudioMixerUpdates: vi.fn().mockResolvedValue(undefined),
        buildEnabledSidMuteUpdates: vi.fn().mockReturnValue({}),
        captureSidMuteSnapshot: vi.fn().mockReturnValue({ volumes: {}, enablement: {} }),
        snapshotToUpdates: vi.fn().mockReturnValue({}),
        resolveEnabledSidVolumeItems: vi.fn().mockResolvedValue([]),
        dispatchVolume: vi.fn(),
        sidEnablement: {} as never,
        pauseMuteSnapshotRef: { current: null },
        pausingFromPauseRef: { current: false },
        resumingFromPauseRef: { current: false },
        ensureUnmuted: vi.fn().mockResolvedValue(undefined),
        playedClockRef: {
          current: {
            start: vi.fn(),
            stop: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
            reset: vi.fn(),
            current: vi.fn().mockReturnValue(0),
          },
        },
        trackStartedAtRef: { current: null },
        ...useSoundingTune(),
        trackInstanceIdRef: { current: 0 },
        autoAdvanceGuardRef: { current: null },
        playStartInFlightRef: { current: false },
        cancelAutoAdvance: vi.fn(),
        enqueuePlayTransition,
        durationSeconds: 45,
        setAutoAdvanceDueAtMs: vi.fn(),
        trace: (fn: (...args: unknown[]) => unknown) => fn,
      }),
    );

    const pendingSkip = result.current.handleNext("user");
    unmount();

    await expect(pendingSkip).resolves.toBeUndefined();
    expect(enqueuePlayTransition).toHaveBeenCalledTimes(1);
    expect(executePlayPlan).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ path: "/PROGRAMS/track-b.prg" }),
      expect.anything(),
    );
  });
});
