import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { saveStartupModeByUser } from "@/lib/appMode/appModeStore";
import { usePlaybackController } from "@/pages/playFiles/hooks/usePlaybackController";
import { stopRequiresReboot } from "@/lib/playback/fileTypes";
import { seededShuffleIds } from "@/pages/playFiles/playFilesUtils";
import type { PlaylistItem } from "@/pages/playFiles/types";
import {
  buildPlayPlan,
  executePlayPlan,
  getRememberedUltimateSidBlob,
  tryFetchUltimateSidBlob,
} from "@/lib/playback/playbackRouter";
import { LocalSidPlaybackController } from "@/lib/playback/localSidPlaybackController";
import { NextTunePrefetcher } from "@/pages/playFiles/nextTunePrefetch";
import { CROSSFADE_START_MARGIN_MS } from "@/pages/playFiles/crossfadeLead";
import {
  __setSidplayEzAvailabilityForTests,
  probeSidRenderers,
} from "@/lib/playback/sidRenderer/sidRendererAvailability";
import { ENGINE_FALLBACK_MESSAGES } from "@/lib/playback/playbackEngineRouting";
import { PlaybackClock } from "@/lib/playback/playbackClock";
import { saveMirrorC64Audio, savePlaybackEngine } from "@/lib/config/appSettings";
import { avMirrorSession } from "@/lib/streams/avMirrorSession";
import { getSidRadioStats, resetSidRadioStats } from "@/lib/sidRadio/sidRadioStats";
import { clearArchivePlaybackCacheForTests } from "@/lib/archive/archivePlaybackCache";
import { getC64API } from "@/lib/c64api";
import { reportUserError } from "@/lib/uiErrors";
import { toast } from "@/hooks/use-toast";
import * as remoteTuneHandover from "@/lib/playback/remoteTuneHandover";
import { publishMachineTakeover } from "@/lib/deviceInteraction/machineTakeoverEvent";
import { USER_TRANSPORT_COALESCE_MS } from "@/pages/playFiles/hooks/usePlaybackController";
import { addErrorLog, addLog } from "@/lib/logging";
import { getHvscDurationsByMd5Seconds } from "@/lib/hvsc";
import { applyConfigFileReference, ensureConfigFileReferenceAccessible } from "@/lib/config/applyConfigFileReference";
import {
  isRemotePlaybackActive,
  markRemotePlaybackStarted,
  markRemotePlaybackStopped,
} from "@/lib/playback/activePlaybackSession";
import { noteRestartedPhoneTune, takeRestartedPhoneTune } from "@/lib/playback/playbackSessionStore";
import { pollingPauseRegistry } from "@/lib/query/c64PollingGovernance";
import { recordNetworkStatus, resetNetworkStatusWatchForTests } from "@/lib/connection/networkStatusWatch";
import {
  buildEnabledSidMuteUpdates,
  buildEnabledSidUnmuteUpdates,
  buildEnabledSidVolumeSnapshot,
} from "@/lib/config/sidVolumeControl";
import { spiedPlaybackTime } from "../../helpers/playbackTime";
import { useSoundingTune } from "@/pages/playFiles/hooks/useSoundingTune";

const connectionStateOverride = vi.hoisted(() => ({ current: null as string | null }));
const deviceInfoOverride = vi.hoisted(() => ({ current: undefined as Record<string, string> | undefined }));
const storedRomsAvailable = vi.hoisted(() => ({ current: false }));
vi.mock("@/lib/connection/connectionManager", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/connection/connectionManager")>();
  return {
    ...actual,
    getConnectionSnapshot: () => ({
      ...actual.getConnectionSnapshot(),
      ...(connectionStateOverride.current ? { state: connectionStateOverride.current } : {}),
      ...(deviceInfoOverride.current ? { deviceInfo: deviceInfoOverride.current } : {}),
    }),
  };
});

const mockArchiveClient = {
  downloadBinary: vi.fn(),
};

const mockBuildArchivePlayPlan = vi.fn();

vi.mock("@/lib/archive/client", () => ({
  createArchiveClient: vi.fn(() => mockArchiveClient),
}));

vi.mock("@/lib/archive/execution", () => ({
  buildArchivePlayPlan: vi.fn((binary) => mockBuildArchivePlayPlan(binary)),
}));

vi.mock("@/lib/c64api", () => ({
  getC64API: vi.fn(() => ({})),
  getC64APIConfigSnapshot: vi.fn(() => ({ deviceHost: "c64u" })),
}));

vi.mock("@/lib/roms/romStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/roms/romStore")>();
  return { ...actual, hasCompleteRomSet: () => storedRomsAvailable.current };
});

vi.mock("@/lib/playback/playbackRouter", () => ({
  PlaybackLaunchOvertakenError: class extends Error {},
  buildPlayPlan: vi.fn((request) => request),
  executePlayPlan: vi.fn(async (_api, _plan, options) => {
    if (options?.beforeLaunch) {
      await options.beforeLaunch();
    }
  }),
  getRememberedUltimateSidBlob: vi.fn(() => null),
  tryFetchUltimateSidBlob: vi.fn(async () => null),
}));

vi.mock("@/lib/hvsc", () => ({
  getHvscDurationByMd5Seconds: vi.fn(async () => null),
  getHvscDurationsByMd5Seconds: vi.fn(async () => null),
}));

vi.mock("@/lib/sid/sidUtils", () => ({
  getSidSongCount: vi.fn(() => 3),
  computeSidMd5: vi.fn(async () => "mock-md5"),
}));

vi.mock("@/lib/logging", () => ({
  addErrorLog: vi.fn(),
  addLog: vi.fn(),
}));

vi.mock("@/lib/uiErrors", () => ({
  DEVICE_NOT_CONNECTED_MESSAGE: "Device not connected. Check connection settings.",
  reportUserError: vi.fn(),
}));

vi.mock("@/hooks/use-toast", () => ({
  toast: vi.fn(),
}));

// The Live View audio mirror, stubbed so a test can see whether playback asked it to start.
// The implementations are passed to vi.fn() rather than set with mockResolvedValue: the suite calls
// vi.clearAllMocks() between tests, and a stub that forgets how to return a promise makes the
// caller's `.catch(...)` blow up in every later test.
vi.mock("@/lib/streams/avMirrorSession", () => ({
  avMirrorSession: {
    audioLive: false,
    startAudio: vi.fn(() => Promise.resolve()),
    stopAudio: vi.fn(() => Promise.resolve()),
    setAudioWanted: vi.fn(() => Promise.resolve()),
  },
}));

vi.mock("@/lib/playback/sidRenderer/sidRendererAvailability", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/playback/sidRenderer/sidRendererAvailability")>();
  return { ...actual, probeSidRenderers: vi.fn(actual.probeSidRenderers) };
});

vi.mock("@/lib/config/applyConfigFileReference", () => ({
  applyConfigFileReference: vi.fn(async () => undefined),
  ensureConfigFileReferenceAccessible: vi.fn(async () => undefined),
  isConfigReferenceUnavailableError: vi.fn((error: unknown) =>
    Boolean((error as Error & { c64uConfigUnavailable?: boolean })?.c64uConfigUnavailable),
  ),
}));

const createPlaylistItem = (overrides: Partial<PlaylistItem> = {}): PlaylistItem => ({
  id: "item-1",
  request: {
    source: "ultimate",
    path: "/PROGRAMS/demo.prg",
  },
  category: "prg",
  label: "demo.prg",
  path: "/PROGRAMS/demo.prg",
  durationMs: undefined,
  sourceId: null,
  sizeBytes: null,
  modifiedAt: null,
  addedAt: new Date(0).toISOString(),
  status: "ready",
  unavailableReason: null,
  ...overrides,
});

const soundingSpy = { current: null as ReturnType<typeof useSoundingTune> | null };
const soundingTuneNow = () => soundingSpy.current?.soundingTuneRef.current ?? null;

const renderPlaybackController = (
  playlist: PlaylistItem[],
  options?: {
    currentIndex?: number;
    durationMs?: number;
    isPlaying?: boolean;
    isPaused?: boolean;
    repeatEnabled?: boolean;
    shuffleEnabled?: boolean;
    shuffleSeed?: number | null;
    shuffleAnchorId?: string | null;
    setPlaylist?: ReturnType<typeof vi.fn>;
    setCurrentIndex?: ReturnType<typeof vi.fn>;
    setIsPlaying?: ReturnType<typeof vi.fn>;
    setIsPaused?: ReturnType<typeof vi.fn>;
    setIsPlaylistLoading?: ReturnType<typeof vi.fn>;
    setElapsedMs?: ReturnType<typeof vi.fn>;
    setPlayedMs?: ReturnType<typeof vi.fn>;
    setDurationMs?: ReturnType<typeof vi.fn>;
    setCurrentSubsongCount?: ReturnType<typeof vi.fn>;
    setTrackInstanceId?: ReturnType<typeof vi.fn>;
    setAutoAdvanceDueAtMs?: ReturnType<typeof vi.fn>;
    ensurePlaybackConnection?: ReturnType<typeof vi.fn>;
    ensureUnmuted?: ReturnType<typeof vi.fn>;
    isManualMuteHeld?: () => boolean;
    applyAudioMixerUpdates?: ReturnType<typeof vi.fn>;
    restoreVolumeOverrides?: ReturnType<typeof vi.fn>;
    dispatchVolume?: ReturnType<typeof vi.fn>;
    resolveEnabledSidVolumeItems?: ReturnType<typeof vi.fn>;
    enabledSidVolumeItems?: Array<{ name: string; value: string; options?: string[] }>;
    pauseMuteSnapshotRef?: { current: any };
    pausingFromPauseRef?: { current: boolean };
    resumingFromPauseRef?: { current: boolean };
    trackStartedAtRef?: { current: number | null };
    trackInstanceIdRef?: { current: number };
    autoAdvanceGuardRef?: { current: any };
    playStartInFlightRef?: { current: boolean };
    playedClockRef?: {
      current: {
        start: ReturnType<typeof vi.fn>;
        stop: ReturnType<typeof vi.fn>;
        pause: ReturnType<typeof vi.fn>;
        resume: ReturnType<typeof vi.fn>;
        reset: ReturnType<typeof vi.fn>;
        current: ReturnType<typeof vi.fn>;
      };
    };
    captureSidMuteSnapshot?: ReturnType<typeof vi.fn>;
    buildEnabledSidMuteUpdates?: ReturnType<typeof vi.fn>;
    applySonglengthsToItems?: ReturnType<typeof vi.fn>;
    cancelAutoAdvance?: ReturnType<typeof vi.fn>;
    enqueuePlayTransition?: ReturnType<typeof vi.fn>;
    resolveSonglengthDurationMsForPath?: ReturnType<typeof vi.fn>;
    snapshotToUpdates?: ReturnType<typeof vi.fn>;
    archiveConfigs?: Record<string, { id: string; name: string; baseUrl: string; enabled: boolean }>;
    resolveUnavailableConfigDecision?: ReturnType<typeof vi.fn>;
    buildHvscLocalPlayFile?: ReturnType<typeof vi.fn>;
    deviceProduct?: string | null;
    localSidPlaybackController?: unknown;
    stationActiveRef?: { current: boolean };
    /** Real pause state, as the page holds it, instead of a fixed prop and a mock setter. */
    statefulPause?: boolean;
  },
) =>
  renderHook(() => {
    const [pausedState, setPausedState] = useState(options?.isPaused ?? false);
    return usePlaybackController({
      playlist,
      setPlaylist: options?.setPlaylist ?? vi.fn(),
      currentIndex: options?.currentIndex ?? 0,
      setCurrentIndex: options?.setCurrentIndex ?? vi.fn(),
      isPlaying: options?.isPlaying ?? false,
      setIsPlaying: options?.setIsPlaying ?? vi.fn(),
      isPaused: options?.statefulPause ? pausedState : (options?.isPaused ?? false),
      setIsPaused: options?.statefulPause ? setPausedState : (options?.setIsPaused ?? vi.fn()),
      setIsPlaylistLoading: options?.setIsPlaylistLoading ?? vi.fn(),
      playbackTime: useState(() =>
        spiedPlaybackTime({
          elapsedMs: options?.elapsedMs,
          setElapsedMs: options?.setElapsedMs,
          setPlayedMs: options?.setPlayedMs,
        }),
      )[0],
      durationMs: options?.durationMs,
      setDurationMs: options?.setDurationMs ?? vi.fn(),
      setCurrentSubsongCount: options?.setCurrentSubsongCount ?? vi.fn(),
      repeatEnabled: options?.repeatEnabled ?? false,
      shuffleEnabled: options?.shuffleEnabled ?? false,
      shuffleSeed: options?.shuffleSeed ?? null,
      shuffleAnchorId: options?.shuffleAnchorId,
      localEntriesBySourceId: new Map(),
      localSourceTreeUris: new Map(),
      buildHvscLocalPlayFile: options?.buildHvscLocalPlayFile,
      deviceProduct: options?.deviceProduct ?? "Ultimate 64 Elite",
      ensurePlaybackConnection: options?.ensurePlaybackConnection ?? vi.fn().mockResolvedValue(undefined),
      resolveUnavailableConfigDecision: options?.resolveUnavailableConfigDecision,
      resolveSonglengthDurationMsForPath:
        options?.resolveSonglengthDurationMsForPath ?? vi.fn().mockResolvedValue(null),
      applySonglengthsToItems: options?.applySonglengthsToItems ?? vi.fn().mockImplementation(async (items) => items),
      archiveConfigs: options?.archiveConfigs,
      restoreVolumeOverrides: options?.restoreVolumeOverrides ?? vi.fn().mockResolvedValue(undefined),
      applyAudioMixerUpdates: options?.applyAudioMixerUpdates ?? vi.fn().mockResolvedValue(undefined),
      enabledSidVolumeItems: options?.enabledSidVolumeItems ?? [],
      buildEnabledSidMuteUpdates: options?.buildEnabledSidMuteUpdates ?? vi.fn().mockReturnValue({}),
      captureSidMuteSnapshot:
        options?.captureSidMuteSnapshot ?? vi.fn().mockReturnValue({ volumes: {}, enablement: {} }),
      snapshotToUpdates: options?.snapshotToUpdates ?? vi.fn().mockReturnValue({}),
      resolveEnabledSidVolumeItems: options?.resolveEnabledSidVolumeItems ?? vi.fn().mockResolvedValue([]),
      dispatchVolume: options?.dispatchVolume ?? vi.fn(),
      sidEnablement: {} as any,
      pauseMuteSnapshotRef: options?.pauseMuteSnapshotRef ?? { current: null },
      pausingFromPauseRef: options?.pausingFromPauseRef ?? { current: false },
      resumingFromPauseRef: options?.resumingFromPauseRef ?? { current: false },
      playedClockRef:
        options?.playedClockRef ??
        ({
          current: {
            start: vi.fn(),
            stop: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
            reset: vi.fn(),
            current: vi.fn().mockReturnValue(0),
            // A seek rebases the played clock, so the stub needs this or any test that seeks throws
            // inside the hook and takes the whole render down with it.
            hydrate: vi.fn(),
          },
        } as const),
      trackStartedAtRef: options?.trackStartedAtRef ?? { current: null },
      ...(soundingSpy.current = useSoundingTune()),
      trackInstanceIdRef: options?.trackInstanceIdRef ?? { current: 0 },
      autoAdvanceGuardRef: options?.autoAdvanceGuardRef ?? { current: null },
      playStartInFlightRef: options?.playStartInFlightRef ?? { current: false },
      cancelAutoAdvance: options?.cancelAutoAdvance ?? vi.fn(),
      enqueuePlayTransition: options?.enqueuePlayTransition ?? vi.fn().mockImplementation(async (task) => task()),
      durationSeconds: 45,
      trace: (fn: (...args: unknown[]) => unknown) => fn,
      setTrackInstanceId: options?.setTrackInstanceId ?? vi.fn(),
      setAutoAdvanceDueAtMs: options?.setAutoAdvanceDueAtMs ?? vi.fn(),
      ensureUnmuted: options?.ensureUnmuted ?? vi.fn().mockResolvedValue(undefined),
      isManualMuteHeld: options?.isManualMuteHeld ?? (() => false),
      localSidPlaybackController: options?.localSidPlaybackController as any,
      stationActiveRef: options?.stationActiveRef,
    });
  });

describe("usePlaybackController", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(reportUserError).mockReset();
    storedRomsAvailable.current = false;
    clearArchivePlaybackCacheForTests();
    pollingPauseRegistry.__resetForTest();
    // "Is anything playing" is app-wide module state that outlives any page —
    // that is the point of it — so it also outlives a test. Without this, a
    // test that started remote playback leaves the next one believing a tune is
    // still running, and Stop/Pause behave as though it were.
    markRemotePlaybackStopped();
    mockArchiveClient.downloadBinary.mockResolvedValue({
      fileName: "joyride.sid",
      bytes: new Uint8Array([0x50, 0x53, 0x49, 0x44]),
      contentType: "application/octet-stream",
      url: "http://commoserve/files/joyride.sid",
    });
    mockBuildArchivePlayPlan.mockImplementation((binary) => ({
      category: "sid",
      source: "local",
      path: binary.fileName,
      file: {
        name: binary.fileName,
        lastModified: 0,
        arrayBuffer: vi.fn(async () => binary.bytes.buffer.slice(0)),
      },
    }));
  });

  it("applies fallback duration for non-song playlist rows before playback starts", () => {
    const playlist = [createPlaylistItem()];
    const { result } = renderPlaybackController(playlist);

    expect(result.current.playlistItemDuration(playlist[0], 0)).toBe(45_000);
  });

  it("returns early from pause-resume when playback is inactive", async () => {
    const playlist = [createPlaylistItem()];
    const machineResume = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API).mockReturnValue({ machineResume } as any);
    const { result } = renderPlaybackController(playlist, { isPlaying: false, isPaused: false });

    await result.current.handlePauseResume();

    expect(machineResume).not.toHaveBeenCalled();
  });

  it("preserves explicit duration for non-song items", () => {
    const playlist = [createPlaylistItem({ durationMs: 12_000 })];
    const { result } = renderPlaybackController(playlist);

    expect(result.current.playlistItemDuration(playlist[0], 0)).toBe(12_000);
  });

  it("applies fallback duration when non-song playback starts", async () => {
    const playlist = [createPlaylistItem()];
    const setPlaylist = vi.fn();
    const setDurationMs = vi.fn();
    const { result } = renderPlaybackController(playlist, { setPlaylist, setDurationMs });

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    expect(setDurationMs).toHaveBeenCalledWith(45_000);
    const playlistUpdaters = setPlaylist.mock.calls
      .map(([value]) => value)
      .filter((value): value is (items: PlaylistItem[]) => PlaylistItem[] => typeof value === "function");
    const playlistUpdater = playlistUpdaters[playlistUpdaters.length - 1];
    expect(playlistUpdater).toBeDefined();
    const nextPlaylist = playlistUpdater?.(playlist);
    expect(nextPlaylist?.[0]?.durationMs).toBe(45_000);
  });

  it("HARD19-021: marks a baked default-fallback duration as durationSource 'default' so it stays re-resolvable", async () => {
    // A SID whose songlength cannot be resolved yet (mid-install / load failure):
    // resolveSonglengthDurationMsForPath returns null and the md5 lookup returns
    // null (tryFetchUltimateSidBlob mocked null), so the fallback 45s is baked.
    // Without the marker, applySonglengthsToItems would treat the fallback as an
    // authoritative songlength and never correct it once songlengths load.
    const playlist = [
      createPlaylistItem({
        category: "sid",
        label: "unresolved.sid",
        path: "/MUSIC/unresolved.sid",
        request: { source: "ultimate", path: "/MUSIC/unresolved.sid" },
        durationMs: undefined,
      }),
    ];
    const setPlaylist = vi.fn();
    const { result } = renderPlaybackController(playlist, {
      setPlaylist,
      resolveSonglengthDurationMsForPath: vi.fn().mockResolvedValue(null),
    });

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    const playlistUpdaters = setPlaylist.mock.calls
      .map(([value]) => value)
      .filter((value): value is (items: PlaylistItem[]) => PlaylistItem[] => typeof value === "function");
    const nextPlaylist = playlistUpdaters[playlistUpdaters.length - 1]?.(playlist);
    expect(nextPlaylist?.[0]).toMatchObject({ durationMs: 45_000, durationSource: "default" });
  });

  it("HARD19-021: leaves durationSource untouched when a genuine songlength resolves", async () => {
    // Contrast case: a resolvable songlength must NOT be tagged "default" — that
    // would let a later slider/songlengths pass clobber an authoritative value.
    const playlist = [
      createPlaylistItem({
        category: "sid",
        label: "resolved.sid",
        path: "/MUSIC/resolved.sid",
        request: { source: "ultimate", path: "/MUSIC/resolved.sid" },
        durationMs: undefined,
      }),
    ];
    const setPlaylist = vi.fn();
    const { result } = renderPlaybackController(playlist, {
      setPlaylist,
      resolveSonglengthDurationMsForPath: vi.fn().mockResolvedValue(77_000),
    });

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    const playlistUpdaters = setPlaylist.mock.calls
      .map(([value]) => value)
      .filter((value): value is (items: PlaylistItem[]) => PlaylistItem[] => typeof value === "function");
    const nextPlaylist = playlistUpdaters[playlistUpdaters.length - 1]?.(playlist);
    expect(nextPlaylist?.[0]?.durationMs).toBe(77_000);
    expect(nextPlaylist?.[0]?.durationSource).not.toBe("default");
  });

  it("persists the re-resolved duration and new song number for a subsong playback start", async () => {
    const file = {
      name: "demo.sid",
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    } as unknown as File;
    const playlist = [
      createPlaylistItem({
        category: "sid",
        label: "demo.sid",
        path: "/MUSIC/demo.sid",
        request: {
          source: "local",
          path: "/MUSIC/demo.sid",
          file,
          songNr: 2,
        },
        durationMs: undefined,
        subsongCount: undefined,
      }),
    ];
    const setPlaylist = vi.fn();
    const { result } = renderPlaybackController(playlist, { setPlaylist });

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    const playlistUpdaters = setPlaylist.mock.calls
      .map(([value]) => value)
      .filter((value): value is (items: PlaylistItem[]) => PlaylistItem[] => typeof value === "function");
    const playlistUpdater = playlistUpdaters[playlistUpdaters.length - 1];
    expect(playlistUpdater).toBeDefined();
    const nextPlaylist = playlistUpdater?.(playlist);
    expect(nextPlaylist?.[0]).toMatchObject({
      durationMs: 45_000,
      subsongCount: 3,
      request: expect.objectContaining({
        songNr: 2,
        durationMs: 45_000,
      }),
    });
  });

  it("starts a new track without resetting the cumulative played clock", async () => {
    const playlist = [createPlaylistItem()];
    const playedClockRef = {
      current: {
        start: vi.fn(),
        stop: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        reset: vi.fn(),
        current: vi.fn().mockReturnValue(12_000),
      },
    };
    const { result } = renderPlaybackController(playlist, { playedClockRef });

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    expect(playedClockRef.current.start).toHaveBeenCalledWith(expect.any(Number));
  });

  it("does not update track timeline or playlist metadata when launch fails", async () => {
    const playlist = [createPlaylistItem()];
    const setPlaylist = vi.fn();
    const setElapsedMs = vi.fn();
    const setDurationMs = vi.fn();
    const setCurrentSubsongCount = vi.fn();
    const setIsPlaying = vi.fn();
    vi.mocked(executePlayPlan).mockRejectedValueOnce(new Error("launch failed"));
    const { result } = renderPlaybackController(playlist, {
      setPlaylist,
      setElapsedMs,
      setDurationMs,
      setCurrentSubsongCount,
      setIsPlaying,
    });

    await expect(result.current.playItem(playlist[0], { playlistIndex: 0 })).rejects.toThrow("launch failed");

    expect(setElapsedMs).not.toHaveBeenCalledWith(0);
    expect(setDurationMs).not.toHaveBeenCalled();
    expect(setCurrentSubsongCount).not.toHaveBeenCalled();
    expect(setPlaylist).not.toHaveBeenCalled();
    expect(setIsPlaying).not.toHaveBeenCalledWith(true);
  });

  it("preserves imported HVSC SID duration and subsong metadata in the play request", async () => {
    const hvscFile = {
      name: "demo.sid",
      arrayBuffer: vi.fn(async () => new ArrayBuffer(4)),
    };
    const playlist = [
      createPlaylistItem({
        category: "sid",
        label: "demo.sid",
        path: "/MUSICIANS/Test/demo.sid",
        request: {
          source: "hvsc",
          path: "/MUSICIANS/Test/demo.sid",
          file: hvscFile as any,
          songNr: 2,
        },
        durationMs: 12_000,
        subsongCount: 4,
        sourceId: "hvsc-library",
      }),
    ];
    const setCurrentSubsongCount = vi.fn();
    const setDurationMs = vi.fn();
    const { result } = renderPlaybackController(playlist, {
      setCurrentSubsongCount,
      setDurationMs,
    });

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    expect(hvscFile.arrayBuffer).not.toHaveBeenCalled();
    expect(setCurrentSubsongCount).toHaveBeenCalledWith(4);
    expect(setDurationMs).toHaveBeenCalledWith(12_000);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        source: "hvsc",
        path: "/MUSICIANS/Test/demo.sid",
        songNr: 2,
        durationMs: 12_000,
      }),
      expect.objectContaining({}),
    );
  });

  it("logs structured playback request details for HVSC items before execution", async () => {
    const hvscFile = {
      name: "demo.sid",
      arrayBuffer: vi.fn(async () => new ArrayBuffer(4)),
    };
    const playlist = [
      createPlaylistItem({
        id: "hvsc-item-1",
        category: "sid",
        label: "demo.sid",
        path: "/MUSICIANS/Test/demo.sid",
        request: {
          source: "hvsc",
          path: "/MUSICIANS/Test/demo.sid",
          file: hvscFile as any,
          songNr: 2,
        },
        durationMs: 12_000,
        subsongCount: 4,
        sourceId: "hvsc-library",
      }),
    ];
    const { result } = renderPlaybackController(playlist);

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    expect(vi.mocked(addLog)).toHaveBeenCalledWith(
      "info",
      "Playback request started",
      expect.objectContaining({
        itemId: "hvsc-item-1",
        label: "demo.sid",
        category: "sid",
        source: "hvsc",
        sourceId: "hvsc-library",
        path: "/MUSICIANS/Test/demo.sid",
        songNr: 2,
        durationMs: 12_000,
      }),
    );
  });

  // After the playlist ended, Previous showed the previous title with the last tune's length and a full bar.
  it.each(["handlePrevious", "handleNext"] as const)(
    "shows the chosen track's length with nothing playing after %s",
    async (skip) => {
      const playlist = [
        createPlaylistItem({ id: "a", label: "Chess II", durationMs: 208_000 }),
        createPlaylistItem({ id: "b", label: "Chess", durationMs: 38_000 }),
        createPlaylistItem({ id: "c", label: "Bangkok", durationMs: 226_000 }),
      ];
      const setDurationMs = vi.fn();
      const setElapsedMs = vi.fn();
      const { result } = renderPlaybackController(playlist, {
        currentIndex: 1,
        durationMs: 38_000,
        setDurationMs,
        setElapsedMs,
      });

      await result.current[skip]();

      expect(setDurationMs).toHaveBeenLastCalledWith(skip === "handlePrevious" ? 208_000 : 226_000);
      expect(setElapsedMs).toHaveBeenLastCalledWith(0);
      expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
    },
  );

  it("propagates songlength via SSL upload for ultimate SID playback instead of skipping it", async () => {
    const playlist = [
      createPlaylistItem({
        category: "sid",
        label: "10_Orbyte.sid",
        path: "/USB2/test-data/SID/10_Orbyte.sid",
        request: {
          source: "ultimate",
          path: "/USB2/test-data/SID/10_Orbyte.sid",
          songNr: 1,
        },
        durationMs: 77_000,
        subsongCount: 1,
      }),
    ];
    const { result } = renderPlaybackController(playlist);

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    const [, plan, options] = vi.mocked(executePlayPlan).mock.calls[0];
    expect(plan).toMatchObject({
      source: "ultimate",
      path: "/USB2/test-data/SID/10_Orbyte.sid",
      durationMs: 77_000,
    });
    // The device only learns the true song length when the SID is sent as a
    // REST payload with the SSL songlength attached (duration-propagation contract).
    expect((options as { skipSidSslPropagation?: boolean } | undefined)?.skipSidSslPropagation).toBeUndefined();
  });

  it("indexes the ultimate-source HVSC MD5 duration fallback by songNr (HARD11-004)", async () => {
    vi.mocked(tryFetchUltimateSidBlob).mockResolvedValueOnce({
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(4)),
    } as any);
    vi.mocked(getHvscDurationsByMd5Seconds).mockResolvedValueOnce([10, 20, 30]);
    const playlist = [
      createPlaylistItem({
        category: "sid",
        label: "10_Orbyte.sid",
        path: "/USB2/test-data/SID/10_Orbyte.sid",
        request: {
          source: "ultimate",
          path: "/USB2/test-data/SID/10_Orbyte.sid",
          songNr: 3,
        },
        durationMs: undefined,
        subsongCount: 3,
      }),
    ];
    const { result } = renderPlaybackController(playlist);

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ durationMs: 30_000 }),
      expect.anything(),
    );
  });

  it("reports a play start superseded by a routing change as a notice, not a destructive error", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    const abortError = new Error("Aborted");
    abortError.name = "AbortError";
    vi.mocked(executePlayPlan).mockRejectedValueOnce(abortError);
    const setIsPlaying = vi.fn();
    const { result } = renderPlaybackController(playlist, { currentIndex: 0, setIsPlaying });

    await result.current.handlePlay();

    expect(vi.mocked(reportUserError)).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "PLAYBACK_START",
        title: "Playback interrupted",
        severity: "S2",
      }),
    );
    expect(vi.mocked(reportUserError)).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Playback failed" }));
    expect(setIsPlaying).not.toHaveBeenCalledWith(true);
  });

  it("downloads CommoServe playlist items lazily when playback starts", async () => {
    const playlist = [
      createPlaylistItem({
        id: "archive-item-1",
        category: "sid",
        label: "Joyride",
        path: "joyride.sid",
        request: {
          source: "commoserve",
          path: "joyride.sid",
        },
        sourceId: "archive-commoserve",
        archiveRef: {
          sourceId: "archive-commoserve",
          resultId: "100",
          category: 40,
          entryId: 1,
          entryPath: "joyride.sid",
        },
      }),
    ];
    const { result } = renderPlaybackController(playlist, {
      archiveConfigs: {
        "archive-commoserve": {
          id: "archive-commoserve",
          name: "CommoServe",
          baseUrl: "http://commoserve.files.commodore.net",
          enabled: true,
        },
      },
    });

    expect(mockArchiveClient.downloadBinary).not.toHaveBeenCalled();

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    expect(mockArchiveClient.downloadBinary).toHaveBeenCalledWith("100", 40, 1, "joyride.sid");
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        source: "commoserve",
        path: "joyride.sid",
        file: expect.objectContaining({ name: "joyride.sid" }),
      }),
      expect.objectContaining({}),
    );
  });

  it("reuses cached CommoServe runtime files across playback attempts", async () => {
    const archiveRef = {
      sourceId: "archive-commoserve",
      resultId: "100",
      category: 40,
      entryId: 1,
      entryPath: "joyride.sid",
    };
    const firstItem = createPlaylistItem({
      id: "archive-item-1",
      category: "sid",
      label: "Joyride",
      path: "joyride.sid",
      request: {
        source: "commoserve",
        path: "joyride.sid",
      },
      sourceId: "archive-commoserve",
      archiveRef,
    });
    const secondItem = createPlaylistItem({
      id: "archive-item-2",
      category: "sid",
      label: "Joyride Again",
      path: "joyride.sid",
      request: {
        source: "commoserve",
        path: "joyride.sid",
      },
      sourceId: "archive-commoserve",
      archiveRef,
    });
    const archiveConfigs = {
      "archive-commoserve": {
        id: "archive-commoserve",
        name: "CommoServe",
        baseUrl: "http://commoserve.files.commodore.net",
        enabled: true,
      },
    };
    const { result } = renderPlaybackController([firstItem, secondItem], { archiveConfigs });

    await result.current.playItem(firstItem, { playlistIndex: 0 });
    await result.current.playItem(secondItem, { playlistIndex: 1 });

    expect(mockArchiveClient.downloadBinary).toHaveBeenCalledTimes(1);
  });

  it("normalizes extensionless archive entry path through playlist state after download succeeds", async () => {
    mockArchiveClient.downloadBinary.mockResolvedValueOnce({
      fileName: "joyride",
      bytes: new Uint8Array([0x50, 0x53, 0x49, 0x44]),
      contentType: "application/octet-stream",
      url: "http://commoserve/files/joyride",
    });
    mockBuildArchivePlayPlan.mockReturnValueOnce({
      category: "sid",
      source: "local",
      path: "joyride.sid",
      file: { name: "joyride.sid", lastModified: 0, arrayBuffer: vi.fn(async () => new ArrayBuffer(4)) },
    });
    const item = createPlaylistItem({
      id: "archive-extensionless",
      category: "sid",
      label: "Joyride",
      path: "joyride",
      request: { source: "commoserve", path: "joyride" },
      sourceId: "archive-commoserve",
      archiveRef: {
        sourceId: "archive-commoserve",
        resultId: "100",
        category: 40,
        entryId: 1,
        entryPath: "joyride",
      },
    });
    const setPlaylist = vi.fn();
    const { result } = renderPlaybackController([item], {
      setPlaylist,
      archiveConfigs: {
        "archive-commoserve": {
          id: "archive-commoserve",
          name: "CommoServe",
          baseUrl: "http://commoserve.files.commodore.net",
          enabled: true,
        },
      },
    });

    await result.current.playItem(item, { playlistIndex: 0 });

    expect(item.request.path).toBe("joyride");
    expect(item.path).toBe("joyride");
    const playlistUpdaters = setPlaylist.mock.calls
      .map(([value]) => value)
      .filter((value): value is (items: PlaylistItem[]) => PlaylistItem[] => typeof value === "function");
    const playlistUpdater = playlistUpdaters[playlistUpdaters.length - 1];
    const nextPlaylist = playlistUpdater?.([item]);
    expect(nextPlaylist?.[0]?.request.path).toBe("joyride.sid");
    expect(nextPlaylist?.[0]?.path).toBe("joyride.sid");
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ path: "joyride.sid" }),
      expect.objectContaining({}),
    );
  });

  it("normalizes extensionless archive entry path through playlist state on cache hit", async () => {
    mockArchiveClient.downloadBinary.mockResolvedValueOnce({
      fileName: "joyride",
      bytes: new Uint8Array([0x50, 0x53, 0x49, 0x44]),
      contentType: "application/octet-stream",
      url: "http://commoserve/files/joyride",
    });
    mockBuildArchivePlayPlan.mockReturnValueOnce({
      category: "sid",
      source: "local",
      path: "joyride.sid",
      file: { name: "joyride.sid", lastModified: 0, arrayBuffer: vi.fn(async () => new ArrayBuffer(4)) },
    });
    const archiveRef = {
      sourceId: "archive-commoserve",
      resultId: "100",
      category: 40,
      entryId: 1,
      entryPath: "joyride",
    };
    const archiveConfigs = {
      "archive-commoserve": {
        id: "archive-commoserve",
        name: "CommoServe",
        baseUrl: "http://commoserve.files.commodore.net",
        enabled: true,
      },
    };
    const firstItem = createPlaylistItem({
      id: "archive-ext-1",
      category: "sid",
      label: "Joyride",
      path: "joyride",
      request: { source: "commoserve", path: "joyride" },
      sourceId: "archive-commoserve",
      archiveRef,
    });
    const secondItem = createPlaylistItem({
      id: "archive-ext-2",
      category: "sid",
      label: "Joyride Again",
      path: "joyride",
      request: { source: "commoserve", path: "joyride" },
      sourceId: "archive-commoserve",
      archiveRef,
    });
    const setPlaylist = vi.fn();
    const { result } = renderPlaybackController([firstItem, secondItem], { archiveConfigs, setPlaylist });

    await result.current.playItem(firstItem, { playlistIndex: 0 });
    await result.current.playItem(secondItem, { playlistIndex: 1 });

    expect(mockArchiveClient.downloadBinary).toHaveBeenCalledTimes(1);
    expect(secondItem.request.path).toBe("joyride");
    expect(secondItem.path).toBe("joyride");
    const playlistUpdaters = setPlaylist.mock.calls
      .map(([value]) => value)
      .filter((value): value is (items: PlaylistItem[]) => PlaylistItem[] => typeof value === "function");
    const playlistUpdater = playlistUpdaters[playlistUpdaters.length - 1];
    const nextPlaylist = playlistUpdater?.([firstItem, secondItem]);
    expect(nextPlaylist?.[1]?.request.path).toBe("joyride.sid");
    expect(nextPlaylist?.[1]?.path).toBe("joyride.sid");
  });

  it("reports an archive playback error when playlist metadata is missing", async () => {
    const playlist = [
      createPlaylistItem({
        id: "archive-item-missing-ref",
        category: "sid",
        label: "Broken Archive Row",
        path: "joyride.sid",
        request: {
          source: "commoserve",
          path: "joyride.sid",
        },
        sourceId: "archive-commoserve",
        archiveRef: null,
      }),
    ];
    const { result } = renderPlaybackController(playlist, {
      archiveConfigs: {
        "archive-commoserve": {
          id: "archive-commoserve",
          name: "CommoServe",
          baseUrl: "http://commoserve.files.commodore.net",
          enabled: true,
        },
      },
    });

    await expect(result.current.playItem(playlist[0], { playlistIndex: 0 })).rejects.toThrow(
      "Archive item metadata is missing. Re-add it to the playlist.",
    );
    expect(vi.mocked(reportUserError)).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "PLAYBACK_ARCHIVE_RESOLVE",
        title: "Archive playback unavailable",
        description: "Archive item metadata is missing. Re-add it to the playlist.",
      }),
    );
  });

  it("reports an archive playback error when the source config is unavailable", async () => {
    const playlist = [
      createPlaylistItem({
        id: "archive-item-missing-config",
        category: "sid",
        label: "Configless Archive Row",
        path: "joyride.sid",
        request: {
          source: "commoserve",
          path: "joyride.sid",
        },
        sourceId: "archive-commoserve",
        archiveRef: {
          sourceId: "archive-commoserve",
          resultId: "100",
          category: 40,
          entryId: 1,
          entryPath: "joyride.sid",
        },
      }),
    ];
    const { result } = renderPlaybackController(playlist);

    await expect(result.current.playItem(playlist[0], { playlistIndex: 0 })).rejects.toThrow(
      "Archive source configuration unavailable for archive-commoserve.",
    );
    expect(vi.mocked(reportUserError)).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "PLAYBACK_ARCHIVE_RESOLVE",
        description: "Archive source configuration unavailable for archive-commoserve.",
      }),
    );
    expect(mockArchiveClient.downloadBinary).not.toHaveBeenCalled();
  });

  it("marks archive resolution failures as handled so playback start shows only one user-facing error", async () => {
    const visibleReports: Array<{ operation: string; title: string; description: string }> = [];
    vi.mocked(reportUserError).mockImplementation((report) => {
      const handled = (report.error as { c64uHandled?: boolean } | undefined)?.c64uHandled;
      if (handled) {
        return;
      }
      visibleReports.push({
        operation: report.operation,
        title: report.title,
        description: report.description,
      });
      if (report.error instanceof Error) {
        (report.error as Error & { c64uHandled?: boolean }).c64uHandled = true;
      }
    });

    const playlist = [
      createPlaylistItem({
        id: "archive-item-missing-ref",
        category: "sid",
        label: "Broken Archive Row",
        path: "joyride.sid",
        request: {
          source: "commoserve",
          path: "joyride.sid",
        },
        sourceId: "archive-commoserve",
        archiveRef: null,
      }),
    ];
    const { result } = renderPlaybackController(playlist, {
      archiveConfigs: {
        "archive-commoserve": {
          id: "archive-commoserve",
          name: "CommoServe",
          baseUrl: "http://commoserve.files.commodore.net",
          enabled: true,
        },
      },
    });

    await result.current.handlePlay();

    expect(visibleReports).toEqual([
      {
        operation: "PLAYBACK_ARCHIVE_RESOLVE",
        title: "Archive playback unavailable",
        description: "Archive item metadata is missing. Re-add it to the playlist.",
      },
    ]);
  });

  it("reports an archive playback error when the resolved archive file is not playable", async () => {
    mockBuildArchivePlayPlan.mockReturnValueOnce({
      category: "sid",
      source: "local",
      path: "joyride.sid",
      file: undefined,
    });
    const playlist = [
      createPlaylistItem({
        id: "archive-item-unplayable",
        category: "sid",
        label: "Unreadable Archive Row",
        path: "joyride.sid",
        request: {
          source: "commoserve",
          path: "joyride.sid",
        },
        sourceId: "archive-commoserve",
        archiveRef: {
          sourceId: "archive-commoserve",
          resultId: "100",
          category: 40,
          entryId: 1,
          entryPath: "joyride.sid",
        },
      }),
    ];
    const { result } = renderPlaybackController(playlist, {
      archiveConfigs: {
        "archive-commoserve": {
          id: "archive-commoserve",
          name: "CommoServe",
          baseUrl: "http://commoserve.files.commodore.net",
          enabled: true,
        },
      },
    });

    await expect(result.current.playItem(playlist[0], { playlistIndex: 0 })).rejects.toThrow(
      "Archive entry joyride.sid did not resolve to a playable file.",
    );
    expect(vi.mocked(reportUserError)).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "PLAYBACK_ARCHIVE_RESOLVE",
        description: "Archive entry joyride.sid did not resolve to a playable file.",
      }),
    );
  });

  it("proves playback connection before refreshing mute state and executing the play plan", async () => {
    const playlist = [createPlaylistItem()];
    const ensureUnmuted = vi.fn().mockResolvedValue(undefined);
    const ensurePlaybackConnection = vi.fn().mockResolvedValue(undefined);
    const { result } = renderPlaybackController(playlist, { ensurePlaybackConnection, ensureUnmuted });

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    expect(ensureUnmuted).toHaveBeenCalledTimes(1);
    expect(ensureUnmuted).toHaveBeenCalledWith({ refreshItems: true });
    expect(ensurePlaybackConnection).toHaveBeenCalledTimes(1);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    expect(ensurePlaybackConnection.mock.invocationCallOrder[0]).toBeLessThan(
      ensureUnmuted.mock.invocationCallOrder[0],
    );
    expect(ensureUnmuted.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(executePlayPlan).mock.invocationCallOrder[0],
    );
  });

  it("passes playback config through the playback beforeLaunch phase", async () => {
    const playlist = [
      createPlaylistItem({
        configRef: {
          kind: "ultimate",
          fileName: "demo.cfg",
          path: "/USB1/test-data/snapshots/demo.cfg",
        },
      }),
    ];
    const ensureUnmuted = vi.fn().mockResolvedValue(undefined);
    const ensurePlaybackConnection = vi.fn().mockResolvedValue(undefined);
    const { result } = renderPlaybackController(playlist, { ensurePlaybackConnection, ensureUnmuted });

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    expect(vi.mocked(applyConfigFileReference)).toHaveBeenCalledWith(
      expect.objectContaining({
        configRef: playlist[0].configRef,
        deviceProduct: "Ultimate 64 Elite",
      }),
    );
    expect(vi.mocked(ensureConfigFileReferenceAccessible)).toHaveBeenCalledWith(
      expect.objectContaining({
        configRef: playlist[0].configRef,
      }),
    );
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ path: "/PROGRAMS/demo.prg" }),
      expect.objectContaining({ beforeLaunch: expect.any(Function) }),
    );
    expect(ensurePlaybackConnection.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(executePlayPlan).mock.invocationCallOrder[0],
    );
  });

  it("fails playback start when the beforeLaunch playback config application fails", async () => {
    vi.mocked(applyConfigFileReference).mockRejectedValueOnce(new Error("config apply failed"));
    const playlist = [
      createPlaylistItem({
        configRef: {
          kind: "ultimate",
          fileName: "demo.cfg",
          path: "/USB1/test-data/snapshots/demo.cfg",
        },
      }),
    ];
    const { result } = renderPlaybackController(playlist);

    await expect(result.current.playItem(playlist[0], { playlistIndex: 0 })).rejects.toThrow("config apply failed");
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportUserError)).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "PLAYBACK_CONFIG_APPLY",
        title: "Config application failed",
        description: "config apply failed",
      }),
    );
  });

  it("allows playback to continue without config when the config file is unavailable and the user declines it for the session", async () => {
    const unavailableError = Object.assign(new Error("Config file demo.cfg is unavailable."), {
      c64uConfigUnavailable: true,
    });
    vi.mocked(ensureConfigFileReferenceAccessible).mockRejectedValueOnce(unavailableError);
    const resolveUnavailableConfigDecision = vi.fn().mockResolvedValue("play-without-config");
    const playlist = [
      createPlaylistItem({
        configRef: {
          kind: "ultimate",
          fileName: "demo.cfg",
          path: "/USB1/test-data/snapshots/demo.cfg",
        },
      }),
    ];
    const { result } = renderPlaybackController(playlist, { resolveUnavailableConfigDecision });

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    expect(resolveUnavailableConfigDecision).toHaveBeenCalledWith(
      playlist[0],
      expect.objectContaining({
        configFileName: "demo.cfg",
      }),
    );
    expect(vi.mocked(applyConfigFileReference)).not.toHaveBeenCalled();
    expect(vi.mocked(reportUserError)).not.toHaveBeenCalledWith(
      expect.objectContaining({ operation: "PLAYBACK_CONFIG_APPLY" }),
    );
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
  });

  it("fails playback start when unmuting before playback start fails", async () => {
    const playlist = [createPlaylistItem()];
    const ensureUnmuted = vi.fn().mockRejectedValue(new Error("unmute failed"));
    const { result } = renderPlaybackController(playlist, { ensureUnmuted });

    await expect(result.current.playItem(playlist[0], { playlistIndex: 0 })).rejects.toThrow("unmute failed");
    expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
  });

  it("resumes paused playback before restoring the pre-pause SID mixer volume", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    const callOrder: string[] = [];
    const applyAudioMixerUpdates = vi.fn().mockResolvedValue(undefined);
    const pauseMuteSnapshotRef = {
      current: {
        volumes: { "SID 1": "0 dB" },
        enablement: {},
      },
    };
    const snapshotToUpdates = vi.fn().mockReturnValue({ "SID 1": "0 dB" });
    vi.mocked(getC64API).mockReturnValue({
      machineResume: vi.fn(async () => {
        callOrder.push("resume");
      }),
    } as any);

    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: true,
      applyAudioMixerUpdates,
      pauseMuteSnapshotRef,
      enabledSidVolumeItems: [{ name: "SID 1", value: "-42 dB" }],
      snapshotToUpdates,
    });

    applyAudioMixerUpdates.mockImplementation(async () => {
      callOrder.push("unmute");
    });

    await result.current.handlePauseResume();

    expect(callOrder).toEqual(["resume", "unmute"]);
    expect(applyAudioMixerUpdates).toHaveBeenCalledWith({ "SID 1": "0 dB" }, "Resume unmute");
    expect(pauseMuteSnapshotRef.current).toBeNull();
  });

  // A session paused before the app restarted has no pause-mute snapshot, so resume unmutes through the
  // volume override, which waits for machine transitions to settle. Resume still held its own transition, so
  // on a Pixel 4 that wait ran out twice and the unmute reached the C64 Ultimate 20 s after the resume.
  it("ends the resume's machine transition before unmuting", async () => {
    vi.useFakeTimers();
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    vi.mocked(getC64API).mockReturnValue({ machineResume: vi.fn().mockResolvedValue(undefined) } as any);
    const { waitForMachineTransitionsToSettle } = await import("@/lib/deviceInteraction/deviceActivityGate");
    const ensureUnmuted = vi.fn(async () => {
      await waitForMachineTransitionsToSettle();
    });
    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: true,
      ensureUnmuted,
      pauseMuteSnapshotRef: { current: null },
    });

    let resumed = false;
    void result.current.handlePauseResume().then(() => {
      resumed = true;
    });
    await vi.advanceTimersByTimeAsync(1000);

    expect(ensureUnmuted).toHaveBeenCalledWith({ force: true, refreshItems: true });
    expect(resumed).toBe(true);
    expect(vi.mocked(addLog)).not.toHaveBeenCalledWith(
      "warn",
      "Device activity advisory gate wait timed out",
      expect.anything(),
    );
    vi.useRealTimers();
  });

  it("mutes enabled SID mixer volume before pausing active playback", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    const callOrder: string[] = [];
    const dispatchVolume = vi.fn();
    const applyAudioMixerUpdates = vi.fn().mockResolvedValue(undefined);
    const machinePause = vi.fn(async () => {
      callOrder.push("pause");
    });
    vi.mocked(getC64API).mockReturnValue({ machinePause } as any);
    const pauseMuteSnapshotRef = { current: null };
    applyAudioMixerUpdates.mockImplementation(async () => {
      callOrder.push("mute");
    });

    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: false,
      dispatchVolume,
      applyAudioMixerUpdates,
      enabledSidVolumeItems: [{ name: "SID 1", value: "0 dB", options: ["-42 dB", "0 dB"] }],
      pauseMuteSnapshotRef,
      buildEnabledSidMuteUpdates: vi.fn().mockReturnValue({ "SID 1": "-42 dB" }),
      captureSidMuteSnapshot: vi.fn().mockReturnValue({ volumes: { "SID 1": "0 dB" }, enablement: {} }),
    });

    await result.current.handlePauseResume();

    expect(callOrder).toEqual(["mute", "pause"]);
    expect(machinePause).toHaveBeenCalled();
    expect(applyAudioMixerUpdates).toHaveBeenCalledWith({ "SID 1": "-42 dB" }, "Pause mute");
    expect(dispatchVolume).toHaveBeenCalledWith({ type: "mute", reason: "pause" });
    expect(pauseMuteSnapshotRef.current).toEqual({ volumes: { "SID 1": "0 dB" }, enablement: {} });
  });

  it("shows the button as paused from the tap, before the C64 has answered, and as it was if the pause fails", async () => {
    // A button that changed only when the machine answered, a second or two later, drew a second tap that undid
    // the first.
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    let answer!: (error?: Error) => void;
    const machinePause = vi.fn(
      () => new Promise<void>((resolve, reject) => (answer = (error) => (error ? reject(error) : resolve()))),
    );
    vi.mocked(getC64API).mockReturnValue({ machinePause } as any);
    const { result } = renderPlaybackController(playlist, { isPlaying: true, isPaused: false });
    expect(result.current.pauseShown).toBe(false);

    let pausing!: Promise<void>;
    act(() => {
      pausing = result.current.handlePauseResume();
    });
    await waitFor(() => expect(machinePause).toHaveBeenCalled());
    expect(result.current.pauseShown).toBe(true);

    await act(async () => {
      answer(new Error("pause failed"));
      await pausing;
    });
    expect(result.current.pauseShown).toBe(false);
  });

  it("keeps the listener's own Mute when a failed pause rolls its mute back", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    const dispatchVolume = vi.fn();
    const applyAudioMixerUpdates = vi.fn().mockResolvedValue(undefined);
    const ensureUnmuted = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API).mockReturnValue({ machinePause: vi.fn().mockRejectedValue(new Error("pause failed")) } as any);
    const pauseMuteSnapshotRef = { current: null };

    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: false,
      dispatchVolume,
      applyAudioMixerUpdates,
      ensureUnmuted,
      isManualMuteHeld: () => true,
      enabledSidVolumeItems: [{ name: "SID 1", value: "OFF", options: ["OFF", "-42 dB", "0 dB"] }],
      pauseMuteSnapshotRef,
      buildEnabledSidMuteUpdates: vi.fn().mockReturnValue({ "SID 1": "OFF" }),
      captureSidMuteSnapshot: vi.fn().mockReturnValue({ volumes: { "SID 1": "0 dB" }, enablement: {} }),
      snapshotToUpdates: vi.fn().mockReturnValue({ "SID 1": "0 dB" }),
    });

    await result.current.handlePauseResume();

    expect(applyAudioMixerUpdates).not.toHaveBeenCalledWith(expect.anything(), "Pause mute rollback");
    expect(ensureUnmuted).not.toHaveBeenCalled();
    expect(dispatchVolume).toHaveBeenLastCalledWith({ type: "mute", reason: "manual" });
    expect(pauseMuteSnapshotRef.current).toBeNull();
  });

  it("restores the pause mute snapshot when machine pause fails after muting", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    const dispatchVolume = vi.fn();
    const applyAudioMixerUpdates = vi.fn().mockResolvedValue(undefined);
    const machinePause = vi.fn().mockRejectedValue(new Error("pause failed"));
    vi.mocked(getC64API).mockReturnValue({ machinePause } as any);
    const pauseMuteSnapshotRef = { current: null };
    const pausingFromPauseRef = { current: false };
    const resumingFromPauseRef = { current: false };
    const snapshotToUpdates = vi.fn().mockReturnValue({ "SID 1": "0 dB" });

    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: false,
      dispatchVolume,
      applyAudioMixerUpdates,
      enabledSidVolumeItems: [{ name: "SID 1", value: "0 dB", options: ["-42 dB", "0 dB"] }],
      pauseMuteSnapshotRef,
      pausingFromPauseRef,
      resumingFromPauseRef,
      buildEnabledSidMuteUpdates: vi.fn().mockReturnValue({ "SID 1": "-42 dB" }),
      captureSidMuteSnapshot: vi.fn().mockReturnValue({ volumes: { "SID 1": "0 dB" }, enablement: {} }),
      snapshotToUpdates,
    });

    await result.current.handlePauseResume();

    expect(applyAudioMixerUpdates).toHaveBeenNthCalledWith(1, { "SID 1": "-42 dB" }, "Pause mute");
    expect(applyAudioMixerUpdates).toHaveBeenNthCalledWith(2, { "SID 1": "0 dB" }, "Pause mute rollback");
    expect(dispatchVolume).toHaveBeenCalledWith({ type: "mute", reason: "pause" });
    expect(dispatchVolume).toHaveBeenCalledWith({ type: "unmute", reason: "pause" });
    expect(pauseMuteSnapshotRef.current).toBeNull();
    expect(pausingFromPauseRef.current).toBe(false);
    expect(resumingFromPauseRef.current).toBe(false);
    expect(vi.mocked(reportUserError)).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Playback control failed",
        description: "pause failed",
      }),
    );
  });

  it("HARD18-018: collapses pause-mute to a single Vol Master OFF write on master-capable firmware", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    const dispatchVolume = vi.fn();
    const applyAudioMixerUpdates = vi.fn().mockResolvedValue(undefined);
    const machinePause = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API).mockReturnValue({ machinePause } as any);
    const pauseMuteSnapshotRef = { current: null };
    const masterItem = { name: "Vol Master", value: "0 dB", options: ["OFF", "-42 dB", "0 dB", "+6 dB"] };

    // Real sidVolumeControl.ts functions, not mocks - this is the same
    // wiring PlayFilesPage.tsx uses (useVolumeOverride's enabledSidVolumeItems
    // is an alias for its master-aware playbackVolumeItems), proving the
    // pause-mute chain collapses to Vol Master end-to-end rather than
    // per-SID batches, and that the mute target is OFF, not -42 dB.
    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: false,
      dispatchVolume,
      applyAudioMixerUpdates,
      enabledSidVolumeItems: [masterItem],
      pauseMuteSnapshotRef,
      buildEnabledSidMuteUpdates,
      captureSidMuteSnapshot: vi.fn((items: any[], enablement: any) => ({
        volumes: buildEnabledSidVolumeSnapshot(items, enablement),
        enablement,
      })),
    });

    await result.current.handlePauseResume();

    expect(machinePause).toHaveBeenCalled();
    expect(applyAudioMixerUpdates).toHaveBeenCalledWith({ "Vol Master": "OFF" }, "Pause mute");
    expect(pauseMuteSnapshotRef.current).toEqual({ volumes: { "Vol Master": "0 dB" }, enablement: {} });
  });

  it("HARD18-018: restores Vol Master's prior value on resume via the generic snapshot restore path", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    const applyAudioMixerUpdates = vi.fn().mockResolvedValue(undefined);
    const pauseMuteSnapshotRef = {
      current: { volumes: { "Vol Master": "0 dB" }, enablement: {} },
    };
    vi.mocked(getC64API).mockReturnValue({ machineResume: vi.fn().mockResolvedValue(undefined) } as any);

    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: true,
      applyAudioMixerUpdates,
      pauseMuteSnapshotRef,
      enabledSidVolumeItems: [{ name: "Vol Master", value: "OFF", options: ["OFF", "-42 dB", "0 dB", "+6 dB"] }],
      snapshotToUpdates: vi.fn((snapshot: any) =>
        buildEnabledSidUnmuteUpdates(snapshot?.volumes, snapshot?.enablement ?? {}),
      ),
    });

    await result.current.handlePauseResume();

    expect(applyAudioMixerUpdates).toHaveBeenCalledWith({ "Vol Master": "0 dB" }, "Resume unmute");
    expect(pauseMuteSnapshotRef.current).toBeNull();
  });

  it("keeps the listener's own Mute on resume instead of restoring the volume saved before it", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    const applyAudioMixerUpdates = vi.fn().mockResolvedValue(undefined);
    const ensureUnmuted = vi.fn().mockResolvedValue(undefined);
    const dispatchVolume = vi.fn();
    const pauseMuteSnapshotRef = {
      current: { volumes: { "Vol Master": "0 dB" }, enablement: {} },
    };
    vi.mocked(getC64API).mockReturnValue({ machineResume: vi.fn().mockResolvedValue(undefined) } as any);

    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: true,
      applyAudioMixerUpdates,
      ensureUnmuted,
      dispatchVolume,
      isManualMuteHeld: () => true,
      pauseMuteSnapshotRef,
      enabledSidVolumeItems: [{ name: "Vol Master", value: "OFF", options: ["OFF", "-42 dB", "0 dB", "+6 dB"] }],
      snapshotToUpdates: vi.fn((snapshot: any) =>
        buildEnabledSidUnmuteUpdates(snapshot?.volumes, snapshot?.enablement ?? {}),
      ),
    });

    await result.current.handlePauseResume();

    expect(applyAudioMixerUpdates).not.toHaveBeenCalledWith(expect.anything(), "Resume unmute");
    expect(ensureUnmuted).not.toHaveBeenCalled();
    expect(dispatchVolume).toHaveBeenCalledWith({ type: "mute", reason: "manual" });
    expect(dispatchVolume).not.toHaveBeenCalledWith({ type: "unmute", reason: "pause" });
    expect(pauseMuteSnapshotRef.current).toBeNull();
  });

  it("resumes a DMA-paused machine before playing a new track (HARD9-029)", async () => {
    const playlist = [createPlaylistItem()];
    const machineResume = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API).mockReturnValue({ machineResume } as any);

    const { result } = renderPlaybackController(playlist, { isPaused: true });

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    expect(machineResume).toHaveBeenCalled();
  });

  it("does not attempt to resume when the machine was not paused", async () => {
    const playlist = [createPlaylistItem()];
    const machineResume = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API).mockReturnValue({ machineResume } as any);

    const { result } = renderPlaybackController(playlist, { isPaused: false });

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    expect(machineResume).not.toHaveBeenCalled();
  });

  it("aborts the new-track launch and reports an error if resuming from pause fails (HARD9-029)", async () => {
    const playlist = [createPlaylistItem()];
    const machineResume = vi.fn().mockRejectedValue(new Error("resume failed"));
    vi.mocked(getC64API).mockReturnValue({ machineResume } as any);

    const { result } = renderPlaybackController(playlist, { isPaused: true });

    await expect(result.current.playItem(playlist[0], { playlistIndex: 0 })).rejects.toThrow("resume failed");

    expect(vi.mocked(reportUserError)).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "PLAYBACK_RESUME",
        title: "Resume failed",
        description: "resume failed",
      }),
    );
  });

  it("reports a resume failure once when Play starts a tune on a paused machine that cannot resume", async () => {
    const playlist = [createPlaylistItem()];
    const machineResume = vi.fn().mockRejectedValue(new Error("resume failed"));
    vi.mocked(getC64API).mockReturnValue({ machineResume } as any);
    const { result } = renderPlaybackController(playlist, { currentIndex: 0, isPaused: true });

    await act(async () => {
      await result.current.handlePlay();
    });

    expect(vi.mocked(reportUserError).mock.calls.map((call) => (call[0] as { title: string }).title)).toEqual([
      "Resume failed",
    ]);
  });

  it("drops a launch request that a newer tune launch overtook while it waited", async () => {
    const playlist = [createPlaylistItem({ id: "tune-a" }), createPlaylistItem({ id: "tune-b" })];
    const { result } = renderPlaybackController(playlist, { currentIndex: 0 });
    const onLaunchStarted = vi.fn();
    const startOfWaiting = { playlistIndex: 0, expectedPlayGeneration: 0, onLaunchStarted };

    await act(async () => {
      await result.current.playItem(playlist[0], startOfWaiting);
    });
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    expect(onLaunchStarted).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.playItem(playlist[1], startOfWaiting);
    });

    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    expect(onLaunchStarted).toHaveBeenCalledTimes(1);
  });

  it("drops a request made before a later launch that failed to open", async () => {
    const playlist = [createPlaylistItem({ id: "tune-a" }), createPlaylistItem({ id: "tune-b" })];
    const { result } = renderPlaybackController(playlist, { currentIndex: 0 });
    vi.mocked(executePlayPlan).mockRejectedValueOnce(new Error("the new tune could not open"));

    await act(async () => {
      await result.current.playItem(playlist[1], { playlistIndex: 1 }).catch(() => undefined);
    });
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.playItem(playlist[0], { playlistIndex: 0, expectedPlayGeneration: 0 });
    });

    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
  });

  it("clears stale pause-mute bookkeeping refs when starting a new track (HARD9-063)", async () => {
    const playlist = [createPlaylistItem()];
    const pauseMuteSnapshotRef = { current: { volumes: { "SID 1": "0 dB" }, enablement: {} } as any };
    const pausingFromPauseRef = { current: true };
    const resumingFromPauseRef = { current: true };

    const { result } = renderPlaybackController(playlist, {
      isPaused: false,
      pauseMuteSnapshotRef,
      pausingFromPauseRef,
      resumingFromPauseRef,
    });

    await result.current.playItem(playlist[0], { playlistIndex: 0 });

    expect(pauseMuteSnapshotRef.current).toBeNull();
    expect(pausingFromPauseRef.current).toBe(false);
    expect(resumingFromPauseRef.current).toBe(false);
  });

  it("pauses without mixer writes when no enabled SID outputs are active", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    const dispatchVolume = vi.fn();
    const applyAudioMixerUpdates = vi.fn().mockResolvedValue(undefined);
    const machinePause = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API).mockReturnValue({ machinePause } as any);

    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: false,
      dispatchVolume,
      applyAudioMixerUpdates,
      resolveEnabledSidVolumeItems: vi.fn().mockResolvedValue([]),
    });

    await result.current.handlePauseResume();

    expect(machinePause).toHaveBeenCalled();
    expect(applyAudioMixerUpdates).not.toHaveBeenCalled();
    expect(dispatchVolume).not.toHaveBeenCalled();
  });

  it("takes a second tap during a slow pause as resume, not as a second pause", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    let finishPause!: () => void;
    const machinePause = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishPause = resolve;
        }),
    );
    const machineResume = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API).mockReturnValue({ machinePause, machineResume } as any);
    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: false,
      resolveEnabledSidVolumeItems: vi.fn().mockResolvedValue([]),
    });

    const first = result.current.handlePauseResume();
    await vi.waitFor(() => expect(machinePause).toHaveBeenCalled());
    const second = result.current.handlePauseResume();
    finishPause();
    await first;
    await second;

    expect(machineResume).toHaveBeenCalledTimes(1);
  });

  it("pauses the C64 once for three taps during a slow pause, and never resumes it", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    let finishPause!: () => void;
    const machinePause = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishPause = resolve;
        }),
    );
    const machineResume = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API).mockReturnValue({ machinePause, machineResume } as any);
    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: false,
      resolveEnabledSidVolumeItems: vi.fn().mockResolvedValue([]),
    });

    const taps = [result.current.handlePauseResume()];
    await vi.waitFor(() => expect(machinePause).toHaveBeenCalled());
    taps.push(result.current.handlePauseResume(), result.current.handlePauseResume());
    finishPause();
    await Promise.all(taps);

    expect(machinePause).toHaveBeenCalledTimes(1);
    expect(machineResume).not.toHaveBeenCalled();
  });

  it("pauses and then resumes a tune on the phone when the second tap comes while the pause is under way", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    const calls: string[] = [];
    let finishPause!: () => void;
    const spies = [vi.spyOn(LocalSidPlaybackController.prototype, "isActive").mockReturnValue(true)];
    spies.push(
      vi.spyOn(LocalSidPlaybackController.prototype, "pause").mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            calls.push("pause");
            finishPause = () => {
              calls.push("paused");
              resolve();
            };
          }),
      ),
    );
    spies.push(
      vi.spyOn(LocalSidPlaybackController.prototype, "resume").mockImplementation(async () => {
        calls.push("resume");
      }),
    );
    onTestFinished(() => spies.forEach((spy) => spy.mockRestore()));
    const { result } = renderPlaybackController(playlist, { isPlaying: true, isPaused: false });

    const first = result.current.handlePauseResume();
    await vi.waitFor(() => expect(calls).toEqual(["pause"]));
    const second = result.current.handlePauseResume();
    finishPause();
    await first;
    await second;

    expect(calls).toEqual(["pause", "paused", "resume"]);
  });

  it("pauses using cached SID mixer items without forcing fresh config reads", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    const dispatchVolume = vi.fn();
    const applyAudioMixerUpdates = vi.fn().mockResolvedValue(undefined);
    const machinePause = vi.fn().mockResolvedValue(undefined);
    const resolveEnabledSidVolumeItems = vi.fn().mockRejectedValue(new Error("fresh config read should not run"));
    vi.mocked(getC64API).mockReturnValue({ machinePause } as any);

    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      dispatchVolume,
      applyAudioMixerUpdates,
      resolveEnabledSidVolumeItems,
      enabledSidVolumeItems: [{ name: "SID 1", value: "0 dB", options: ["-42 dB", "0 dB"] }],
      buildEnabledSidMuteUpdates: vi.fn().mockReturnValue({ "SID 1": "-42 dB" }),
      captureSidMuteSnapshot: vi.fn().mockReturnValue({ volumes: { "SID 1": "0 dB" }, enablement: {} }),
    });

    await result.current.handlePauseResume();

    expect(machinePause).toHaveBeenCalled();
    expect(dispatchVolume).toHaveBeenCalledWith({ type: "mute", reason: "pause" });
    expect(applyAudioMixerUpdates).toHaveBeenCalledWith({ "SID 1": "-42 dB" }, "Pause mute");
    expect(resolveEnabledSidVolumeItems).not.toHaveBeenCalled();
  });

  it("prevents duplicate play starts while a single-flight request is already active", async () => {
    const playlist = [createPlaylistItem()];
    const setIsPlaylistLoading = vi.fn();
    const playStartInFlightRef = { current: true };
    const { result } = renderPlaybackController(playlist, {
      setIsPlaylistLoading,
      playStartInFlightRef,
    });

    await result.current.handlePlay();

    expect(setIsPlaylistLoading).not.toHaveBeenCalled();
    expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
  });

  it("stops the machine when Stop arrives while a launch from stopped is still in flight", async () => {
    const machineReset = vi.fn().mockResolvedValue(undefined);
    const setIsPlaying = vi.fn();
    vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
    const { result } = renderPlaybackController([createPlaylistItem()], {
      isPlaying: false,
      isPaused: false,
      setIsPlaying,
      playStartInFlightRef: { current: true },
    });

    await result.current.handleStop();

    expect(machineReset).toHaveBeenCalledTimes(1);
    expect(setIsPlaying).toHaveBeenCalledWith(false);
  });

  it("leaves no tune recorded as playing and starts no mirror when Stop overtakes a C64 launch", async () => {
    const machineReset = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
    vi.mocked(avMirrorSession.setAudioWanted).mockClear();
    let finishLaunch!: () => void;
    vi.mocked(executePlayPlan).mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishLaunch = () => resolve())),
    );
    const { result } = renderPlaybackController([createPlaylistItem()], { currentIndex: 0 });

    const launch = result.current.handlePlay();
    await vi.waitFor(() => expect(finishLaunch).toBeDefined());
    await result.current.handleStop();
    finishLaunch();
    await launch;

    expect(isRemotePlaybackActive()).toBe(false);
    expect(avMirrorSession.setAudioWanted).not.toHaveBeenCalled();
    expect(machineReset).toHaveBeenCalledTimes(2);
  });

  it("drops a play that was queued behind a launch when Stop arrives before it runs", async () => {
    vi.mocked(getC64API).mockReturnValue({
      machineReset: vi.fn().mockResolvedValue(undefined),
      machineReboot: vi.fn().mockResolvedValue(undefined),
    } as any);
    let tail: Promise<void> = Promise.resolve();
    const enqueuePlayTransition = vi.fn((task: () => Promise<void>) => (tail = tail.then(task)));
    let finishLaunch!: () => void;
    vi.mocked(executePlayPlan)
      .mockClear()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finishLaunch = () => resolve())));
    const crt = createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/demo.crt" }, category: "crt" });
    const { result } = renderPlaybackController([crt], {
      currentIndex: 0,
      enqueuePlayTransition,
      playStartInFlightRef: { current: true },
    });

    const pickerLaunch = result.current.playItem(crt, { playlistIndex: 0 });
    await vi.waitFor(() => expect(finishLaunch).toBeDefined());
    const queuedPlay = result.current.playItem(crt, { playlistIndex: 0 });
    await result.current.handleStop();
    finishLaunch();
    await Promise.all([pickerLaunch, queuedPlay]);

    expect(executePlayPlan).toHaveBeenCalledTimes(1);
  });

  it("starts nothing when Stop arrives while a playlist start is still resolving songlengths", async () => {
    vi.mocked(getC64API).mockReturnValue({ machineReset: vi.fn().mockResolvedValue(undefined) } as any);
    vi.mocked(executePlayPlan).mockClear();
    let finishSonglengths!: (items: PlaylistItem[]) => void;
    const applySonglengthsToItems = vi.fn(
      (items: PlaylistItem[]) => new Promise<PlaylistItem[]>((resolve) => (finishSonglengths = () => resolve(items))),
    );
    const playlist = [createPlaylistItem()];
    const { result } = renderPlaybackController(playlist, { applySonglengthsToItems });

    const starting = result.current.startPlaylist(playlist, 0);
    await vi.waitFor(() => expect(finishSonglengths).toBeDefined());
    await result.current.handleStop();
    finishSonglengths(playlist);
    await starting;

    expect(executePlayPlan).not.toHaveBeenCalled();
  });

  it("never starts the program when Stop arrives while its .cfg is being applied", async () => {
    vi.mocked(getC64API).mockReturnValue({
      machineReset: vi.fn().mockResolvedValue(undefined),
      machineReboot: vi.fn().mockResolvedValue(undefined),
    } as any);
    let finishConfig!: () => void;
    vi.mocked(applyConfigFileReference).mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishConfig = () => resolve())),
    );
    const runProgram = vi.fn();
    vi.mocked(executePlayPlan).mockImplementationOnce(async (_api, _plan, options) => {
      await options?.beforeLaunch?.();
      runProgram();
    });
    const crt = createPlaylistItem({
      request: { source: "ultimate", path: "/Usb0/demo.crt" },
      category: "crt",
      configRef: { kind: "ultimate", fileName: "demo.cfg", path: "/Usb0/demo.cfg" },
    });
    const { result } = renderPlaybackController([crt], {
      currentIndex: 0,
      playStartInFlightRef: { current: true },
    });

    const launch = result.current.playItem(crt, { playlistIndex: 0 });
    await vi.waitFor(() => expect(finishConfig).toBeDefined());
    await result.current.handleStop();
    finishConfig();
    await launch;

    expect(runProgram).not.toHaveBeenCalled();
    expect(isRemotePlaybackActive()).toBe(false);

    // The interrupted apply must not count as applied: the next start applies the .cfg again.
    await result.current.playItem(crt, { playlistIndex: 0 });
    expect(vi.mocked(applyConfigFileReference)).toHaveBeenCalledTimes(2);
  });

  it("reboots a cartridge that Stop overtook mid-launch, since a reset leaves it mapped", async () => {
    const machineReset = vi.fn().mockResolvedValue(undefined);
    const machineReboot = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API).mockReturnValue({ machineReset, machineReboot } as any);
    let finishLaunch!: () => void;
    vi.mocked(executePlayPlan).mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishLaunch = () => resolve())),
    );
    const crt = createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/demo.crt" }, category: "crt" });
    const { result } = renderPlaybackController([crt], { currentIndex: 0 });

    const launch = result.current.handlePlay();
    await vi.waitFor(() => expect(finishLaunch).toBeDefined());
    await result.current.handleStop();
    const rebootsBeforeLaunchReturned = machineReboot.mock.calls.length;
    finishLaunch();
    await launch;

    expect(machineReboot.mock.calls.length).toBe(rebootsBeforeLaunchReturned + 1);
  });

  it("drops a duplicate startPlaylist while a start is already in flight", async () => {
    const playlist = [createPlaylistItem()];
    const setIsPlaylistLoading = vi.fn();
    const playStartInFlightRef = { current: true };
    const { result } = renderPlaybackController(playlist, {
      setIsPlaylistLoading,
      playStartInFlightRef,
    });

    await result.current.startPlaylist(playlist, 0);

    expect(setIsPlaylistLoading).not.toHaveBeenCalled();
    expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
  });

  it("releases the startPlaylist single-flight guard so a later start succeeds", async () => {
    const playlist = [createPlaylistItem()];
    const playStartInFlightRef = { current: false };
    const { result } = renderPlaybackController(playlist, {
      playStartInFlightRef,
    });

    await result.current.startPlaylist(playlist, 0);

    expect(playStartInFlightRef.current).toBe(false);
    await result.current.startPlaylist(playlist, 0);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(2);
  });

  it("cancels the previous track's auto-advance guard before a playlist row start", async () => {
    // Regression: a paused session kept its overdue auto-advance guard; a row
    // tap (startPlaylist) flipped isPaused false without cancelling it, so
    // timeline reconciliation fired the stale guard and started the previous
    // playlist's next item (machine reboot included) over the fresh start.
    const playlist = [createPlaylistItem()];
    const cancelAutoAdvance = vi.fn();
    const { result } = renderPlaybackController(playlist, {
      cancelAutoAdvance,
    });

    await result.current.startPlaylist(playlist, 0);

    expect(cancelAutoAdvance).toHaveBeenCalled();
    const cancelOrder = cancelAutoAdvance.mock.invocationCallOrder[0];
    const playOrder = vi.mocked(executePlayPlan).mock.invocationCallOrder[0];
    expect(cancelOrder).toBeLessThan(playOrder);
  });

  it("merges resolved playlist entries with existing extras when starting playback", async () => {
    const resolvedItems = [
      createPlaylistItem({ id: "resolved-1", label: "resolved-1.prg", path: "/PROGRAMS/resolved-1.prg" }),
    ];
    const extraItem = createPlaylistItem({ id: "extra-1", label: "extra-1.prg", path: "/PROGRAMS/extra-1.prg" });
    const setPlaylist = vi.fn();
    const applySonglengthsToItems = vi.fn().mockResolvedValue(resolvedItems);
    const { result } = renderPlaybackController(resolvedItems, {
      setPlaylist,
      applySonglengthsToItems,
    });

    await result.current.startPlaylist(resolvedItems, 0);

    const mergeUpdater = setPlaylist.mock.calls.find(([value]) => typeof value === "function")?.[0] as
      ((items: PlaylistItem[]) => PlaylistItem[]) | undefined;
    expect(mergeUpdater).toBeDefined();
    expect(mergeUpdater?.([extraItem])).toEqual([...resolvedItems, extraItem]);
  });

  it("reports playback start failures from startPlaylist and clears loading state", async () => {
    const playlist = [createPlaylistItem()];
    const setIsPlaying = vi.fn();
    const setIsPaused = vi.fn();
    const setIsPlaylistLoading = vi.fn();
    const setAutoAdvanceDueAtMs = vi.fn();
    const ensureUnmuted = vi.fn().mockRejectedValue(new Error("unmute failed"));
    const trackStartedAtRef = { current: 1234 };
    const autoAdvanceGuardRef = { current: { trackInstanceId: 1 } };
    const { result } = renderPlaybackController(playlist, {
      setIsPlaying,
      setIsPaused,
      setIsPlaylistLoading,
      setAutoAdvanceDueAtMs,
      ensureUnmuted,
      trackStartedAtRef,
      autoAdvanceGuardRef,
    });

    await result.current.startPlaylist(playlist, 0);

    expect(vi.mocked(reportUserError)).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "PLAYBACK_START", title: "Playback failed" }),
    );
    expect(setIsPlaying).toHaveBeenCalledWith(false);
    expect(setIsPaused).toHaveBeenCalledWith(false);
    expect(trackStartedAtRef.current).toBeNull();
    expect(autoAdvanceGuardRef.current).toBeNull();
    expect(setAutoAdvanceDueAtMs).toHaveBeenCalledWith(null);
    expect(setIsPlaylistLoading).toHaveBeenLastCalledWith(false);
  });

  it("resumes before stopping paused disk playback and reboots the machine", async () => {
    const playlist = [
      createPlaylistItem({ category: "disk", request: { source: "ultimate", path: "/DISKS/demo.d64" } }),
    ];
    const machineResume = vi.fn().mockResolvedValue(undefined);
    const machineReboot = vi.fn().mockResolvedValue(undefined);
    const restoreVolumeOverrides = vi.fn().mockResolvedValue(undefined);
    const playedClockRef = {
      current: {
        start: vi.fn(),
        stop: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        reset: vi.fn(),
        current: vi.fn().mockReturnValue(0),
      },
    };
    const setPlayedMs = vi.fn();
    const setIsPlaying = vi.fn();
    const setIsPaused = vi.fn();
    const setElapsedMs = vi.fn();
    const setDurationMs = vi.fn();
    const setCurrentSubsongCount = vi.fn();
    const setAutoAdvanceDueAtMs = vi.fn();
    const trackStartedAtRef = { current: 1234 };
    const autoAdvanceGuardRef = { current: { trackInstanceId: 1 } };
    vi.mocked(getC64API).mockReturnValue({ machineResume, machineReboot } as any);

    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: true,
      restoreVolumeOverrides,
      playedClockRef,
      setPlayedMs,
      setIsPlaying,
      setIsPaused,
      setElapsedMs,
      setDurationMs,
      setCurrentSubsongCount,
      setAutoAdvanceDueAtMs,
      trackStartedAtRef,
      autoAdvanceGuardRef,
    });

    await result.current.handleStop();

    expect(machineResume).toHaveBeenCalled();
    expect(machineReboot).toHaveBeenCalled();
    expect(restoreVolumeOverrides).toHaveBeenCalledWith("stop");
    expect(playedClockRef.current.stop).toHaveBeenCalled();
    expect(setPlayedMs).toHaveBeenCalledWith(0);
    expect(setIsPlaying).toHaveBeenCalledWith(false);
    expect(setIsPaused).toHaveBeenCalledWith(false);
    expect(setElapsedMs).toHaveBeenCalledWith(0);
    expect(setDurationMs).toHaveBeenCalledWith(undefined);
    expect(setCurrentSubsongCount).toHaveBeenCalledWith(null);
    expect(trackStartedAtRef.current).toBeNull();
    expect(autoAdvanceGuardRef.current).toBeNull();
    expect(setAutoAdvanceDueAtMs).toHaveBeenCalledWith(null);
  });

  it.each([
    ["crt", false],
    ["crt", true],
    ["mod", false],
    ["mod", true],
  ] as const)(
    "unloads a %s on Stop instead of resetting it into its program again (paused=%s)",
    async (category, isPaused) => {
      const playlist = [
        createPlaylistItem({ category, request: { source: "ultimate", path: `/TEST/probe.${category}` } }),
      ];
      const machineResume = vi.fn().mockResolvedValue(undefined);
      const machineReboot = vi.fn().mockResolvedValue(undefined);
      const machineReset = vi.fn().mockResolvedValue(undefined);
      const setIsPlaying = vi.fn();
      const setIsPaused = vi.fn();
      vi.mocked(getC64API).mockReturnValue({ machineResume, machineReboot, machineReset } as any);
      const { result } = renderPlaybackController(playlist, { isPlaying: true, isPaused, setIsPlaying, setIsPaused });
      await result.current.handleStop();
      expect(machineReboot).toHaveBeenCalledTimes(1);
      expect(machineReset).not.toHaveBeenCalled();
      expect(machineResume).toHaveBeenCalledTimes(isPaused ? 1 : 0);
      expect(setIsPlaying).toHaveBeenCalledWith(false);
      expect(setIsPaused).toHaveBeenCalledWith(false);
    },
  );

  it("ends SID and PRG playback with a reset but disk, cartridge and MOD playback with a reboot", () => {
    expect(["sid", "prg", "disk", "crt", "mod", undefined].map(stopRequiresReboot)).toEqual([
      false,
      false,
      true,
      true,
      true,
      false,
    ]);
  });

  it("resets an inherited remote session on Stop when its playlist metadata is absent", async () => {
    const machineReset = vi.fn().mockResolvedValue(undefined);
    const machineReboot = vi.fn().mockResolvedValue(undefined);
    const setIsPlaying = vi.fn();
    vi.mocked(getC64API).mockReturnValue({ machineReset, machineReboot } as any);
    const { result } = renderPlaybackController([], { isPlaying: true, setIsPlaying });
    await result.current.handleStop();
    expect(machineReset).toHaveBeenCalledTimes(1);
    expect(machineReboot).not.toHaveBeenCalled();
    expect(setIsPlaying).toHaveBeenCalledWith(false);
  });

  it.each(["sid", "mod", "prg", "crt", "disk"] as const)(
    "keeps %s playback muted until Stop finishes, then restores the captured mixer levels",
    async (category) => {
      const playlist = [createPlaylistItem({ category })];
      const calls: string[] = [];
      const machineResume = vi.fn(async () => {
        calls.push("resume");
      });
      const machineReset = vi.fn(async () => {
        calls.push("stop");
      });
      const machineReboot = vi.fn(async () => {
        calls.push("stop");
      });
      const applyAudioMixerUpdates = vi.fn(async () => {
        calls.push("unmute");
      });
      const pauseMuteSnapshotRef = { current: { volumes: { "Vol Master": "0 dB" }, enablement: {} } as any };
      const dispatchVolume = vi.fn();
      vi.mocked(getC64API).mockReturnValue({ machineResume, machineReset, machineReboot } as any);
      const { result } = renderPlaybackController(playlist, {
        isPlaying: true,
        isPaused: true,
        pauseMuteSnapshotRef,
        dispatchVolume,
        applyAudioMixerUpdates,
        snapshotToUpdates: vi.fn().mockReturnValue({ "Vol Master": "0 dB" }),
      });
      await result.current.handleStop();
      expect(calls).toEqual(["resume", "stop", "unmute"]);
      expect(applyAudioMixerUpdates).toHaveBeenCalledWith({ "Vol Master": "0 dB" }, "Resume unmute");
      expect(pauseMuteSnapshotRef.current).toBeNull();
      expect(dispatchVolume).toHaveBeenCalledWith({ type: "unmute", reason: "pause" });
    },
  );

  it("waits for the paused tune's reset response before restoring its mixer snapshot", async () => {
    let finishStop!: () => void;
    const stopResponse = new Promise<void>((resolve) => {
      finishStop = resolve;
    });
    const machineResume = vi.fn().mockResolvedValue(undefined);
    const machineReset = vi.fn().mockReturnValue(stopResponse);
    const applyAudioMixerUpdates = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API).mockReturnValue({ machineResume, machineReset } as any);
    const { result } = renderPlaybackController([createPlaylistItem()], {
      isPlaying: true,
      isPaused: true,
      applyAudioMixerUpdates,
      pauseMuteSnapshotRef: { current: { volumes: { "Vol Master": "0 dB" }, enablement: {} } as any },
      snapshotToUpdates: vi.fn().mockReturnValue({ "Vol Master": "0 dB" }),
    });
    const stopping = result.current.handleStop();
    try {
      await waitFor(() => expect(machineReset).toHaveBeenCalledTimes(1));
      expect(applyAudioMixerUpdates).not.toHaveBeenCalled();
    } finally {
      finishStop();
      await stopping;
    }
    expect(applyAudioMixerUpdates).toHaveBeenCalledWith({ "Vol Master": "0 dB" }, "Resume unmute");
  });

  it("stops a paused U2 session without querying a mixer when Pause captured no mute snapshot", async () => {
    const machineResume = vi.fn().mockResolvedValue(undefined);
    const machineReset = vi.fn().mockResolvedValue(undefined);
    const ensureUnmuted = vi.fn();
    const applyAudioMixerUpdates = vi.fn();
    vi.mocked(getC64API).mockReturnValue({ machineResume, machineReset } as any);
    const { result } = renderPlaybackController([createPlaylistItem()], {
      isPlaying: true,
      isPaused: true,
      deviceProduct: "Ultimate II+L",
      ensureUnmuted,
      applyAudioMixerUpdates,
      pauseMuteSnapshotRef: { current: null },
    });
    await result.current.handleStop();
    expect(machineResume).toHaveBeenCalledTimes(1);
    expect(machineReset).toHaveBeenCalledTimes(1);
    expect(ensureUnmuted).not.toHaveBeenCalled();
    expect(applyAudioMixerUpdates).not.toHaveBeenCalled();
  });

  it.each([
    ["resume", new Error("resume unavailable")],
    ["resume", "native resume unavailable"],
    ["unmute", new Error("mixer restore unavailable")],
    ["unmute", "native mixer restore unavailable"],
  ] as const)(
    "still stops the cartridge and logs %s failure with its original details: %s",
    async (operation, error) => {
      const machineResume = vi.fn().mockResolvedValue(undefined);
      const machineReboot = vi.fn().mockResolvedValue(undefined);
      const applyAudioMixerUpdates = vi.fn().mockResolvedValue(undefined);
      if (operation === "resume") machineResume.mockRejectedValue(error);
      else applyAudioMixerUpdates.mockRejectedValue(error);
      const item = createPlaylistItem({ category: "crt" });
      vi.mocked(getC64API).mockReturnValue({ machineResume, machineReboot } as any);
      const { result } = renderPlaybackController([item], {
        isPlaying: true,
        isPaused: true,
        applyAudioMixerUpdates,
        pauseMuteSnapshotRef: { current: { volumes: { "Vol Master": "0 dB" }, enablement: {} } as any },
        snapshotToUpdates: vi.fn().mockReturnValue({ "Vol Master": "0 dB" }),
      });
      await result.current.handleStop();
      expect(machineReboot).toHaveBeenCalledTimes(1);
      expect(applyAudioMixerUpdates).toHaveBeenCalledTimes(1);
      expect(addErrorLog).toHaveBeenCalledWith(
        operation === "resume" ? "Resume before stop failed" : "Pause mute restore after stop failed",
        {
          error: error instanceof Error ? error.message : error,
          stack: error instanceof Error ? error.stack : undefined,
          itemId: item.id,
        },
      );
    },
  );

  it("HARD20-004: cancels a queued user skip when Stop wins the transport race", async () => {
    vi.useFakeTimers();
    try {
      const playlist = [
        createPlaylistItem({ id: "item-1", path: "/PROGRAMS/one.prg" }),
        createPlaylistItem({ id: "item-2", path: "/PROGRAMS/two.prg" }),
      ];
      const machineReset = vi.fn().mockResolvedValue(undefined);
      const setIsPlaying = vi.fn();
      vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
      const { result } = renderPlaybackController(playlist, { isPlaying: true, setIsPlaying });

      void result.current.handleNext("user");
      await result.current.handleStop();
      await act(async () => vi.advanceTimersByTimeAsync(120));

      expect(machineReset).toHaveBeenCalledTimes(1);
      expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
      expect(setIsPlaying).toHaveBeenCalledWith(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops auto-advance at the end of the playlist when repeat is disabled", async () => {
    const playlist = [createPlaylistItem()];
    const setIsPlaying = vi.fn();
    const setIsPaused = vi.fn();
    const setAutoAdvanceDueAtMs = vi.fn();
    const setPlayedMs = vi.fn();
    const playedClockRef = {
      current: {
        start: vi.fn(),
        stop: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        reset: vi.fn(),
        current: vi.fn().mockReturnValue(2500),
      },
    };
    const autoAdvanceGuardRef = {
      current: {
        trackInstanceId: 4,
        dueAtMs: 10_000,
        autoFired: false,
        userCancelled: false,
      },
    };

    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      setIsPlaying,
      setIsPaused,
      setPlayedMs,
      setAutoAdvanceDueAtMs,
      playedClockRef,
      autoAdvanceGuardRef,
    });

    await result.current.handleNext("auto", 4);

    expect(playedClockRef.current.pause).toHaveBeenCalled();
    expect(setPlayedMs).toHaveBeenCalledWith(2500);
    expect(setIsPlaying).toHaveBeenCalledWith(false);
    expect(setIsPaused).toHaveBeenCalledWith(false);
    expect(autoAdvanceGuardRef.current).toBeNull();
    expect(setAutoAdvanceDueAtMs).toHaveBeenCalledWith(null);
    expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
  });

  it("ignores stale auto-advance callbacks when the track instance no longer matches", async () => {
    const playlist = [
      createPlaylistItem(),
      createPlaylistItem({ id: "item-2", label: "demo-2.prg", path: "/PROGRAMS/demo-2.prg" }),
    ];
    const setPlayedMs = vi.fn();
    const playedClockRef = {
      current: {
        start: vi.fn(),
        stop: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        reset: vi.fn(),
        current: vi.fn().mockReturnValue(2500),
      },
    };
    const autoAdvanceGuardRef = {
      current: {
        trackInstanceId: 2,
        dueAtMs: 10_000,
        autoFired: false,
        userCancelled: false,
      },
    };

    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      setPlayedMs,
      playedClockRef,
      autoAdvanceGuardRef,
    });

    await result.current.handleNext("auto", 999);

    expect(playedClockRef.current.pause).not.toHaveBeenCalled();
    expect(setPlayedMs).not.toHaveBeenCalled();
    expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
    expect(autoAdvanceGuardRef.current.autoFired).toBe(false);
  });

  it("ignores auto-advance callbacks once the guard has already auto-fired", async () => {
    const playlist = [
      createPlaylistItem(),
      createPlaylistItem({ id: "item-2", label: "demo-2.prg", path: "/PROGRAMS/demo-2.prg" }),
    ];
    const setPlayedMs = vi.fn();
    const playedClockRef = {
      current: {
        start: vi.fn(),
        stop: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        reset: vi.fn(),
        current: vi.fn().mockReturnValue(2500),
      },
    };
    const autoAdvanceGuardRef = {
      current: {
        trackInstanceId: 2,
        dueAtMs: 10_000,
        autoFired: true,
        userCancelled: false,
      },
    };

    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      setPlayedMs,
      playedClockRef,
      autoAdvanceGuardRef,
    });

    await result.current.handleNext("auto", 2);

    expect(playedClockRef.current.pause).not.toHaveBeenCalled();
    expect(setPlayedMs).not.toHaveBeenCalled();
    expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
  });

  it("ignores auto-advance callbacks after the user cancels auto-advance", async () => {
    const playlist = [
      createPlaylistItem(),
      createPlaylistItem({ id: "item-2", label: "demo-2.prg", path: "/PROGRAMS/demo-2.prg" }),
    ];
    const setPlayedMs = vi.fn();
    const playedClockRef = {
      current: {
        start: vi.fn(),
        stop: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        reset: vi.fn(),
        current: vi.fn().mockReturnValue(2500),
      },
    };
    const autoAdvanceGuardRef = {
      current: {
        trackInstanceId: 2,
        dueAtMs: 10_000,
        autoFired: false,
        userCancelled: true,
      },
    };

    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      setPlayedMs,
      playedClockRef,
      autoAdvanceGuardRef,
    });

    await result.current.handleNext("auto", 2);

    expect(playedClockRef.current.pause).not.toHaveBeenCalled();
    expect(setPlayedMs).not.toHaveBeenCalled();
    expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
  });

  it("ignores auto-advance callbacks when no guard is active", async () => {
    const playlist = [
      createPlaylistItem(),
      createPlaylistItem({ id: "item-2", label: "demo-2.prg", path: "/PROGRAMS/demo-2.prg" }),
    ];
    const setPlayedMs = vi.fn();
    const playedClockRef = {
      current: {
        start: vi.fn(),
        stop: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        reset: vi.fn(),
        current: vi.fn().mockReturnValue(2500),
      },
    };
    const autoAdvanceGuardRef = { current: null };

    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      setPlayedMs,
      playedClockRef,
      autoAdvanceGuardRef,
    });

    await result.current.handleNext("auto", 2);

    expect(playedClockRef.current.pause).not.toHaveBeenCalled();
    expect(setPlayedMs).not.toHaveBeenCalled();
    expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
  });

  it("reports previous-track failures and clears playback state", async () => {
    const playlist = [
      createPlaylistItem(),
      createPlaylistItem({ id: "item-2", label: "demo-2.prg", path: "/PROGRAMS/demo-2.prg" }),
    ];
    const setIsPlaying = vi.fn();
    const setIsPaused = vi.fn();
    const setAutoAdvanceDueAtMs = vi.fn();
    const setPlayedMs = vi.fn();
    const cancelAutoAdvance = vi.fn();
    const playedClockRef = {
      current: {
        start: vi.fn(),
        stop: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        reset: vi.fn(),
        current: vi.fn().mockReturnValue(900),
      },
    };
    const trackStartedAtRef = { current: 1234 };
    const autoAdvanceGuardRef = { current: { trackInstanceId: 1 } };
    const ensureUnmuted = vi.fn().mockRejectedValue(new Error("unmute failed"));

    const { result } = renderPlaybackController(playlist, {
      currentIndex: 1,
      isPlaying: true,
      setIsPlaying,
      setIsPaused,
      setAutoAdvanceDueAtMs,
      setPlayedMs,
      cancelAutoAdvance,
      playedClockRef,
      trackStartedAtRef,
      autoAdvanceGuardRef,
      ensureUnmuted,
    });

    await result.current.handlePrevious();

    expect(cancelAutoAdvance).toHaveBeenCalled();
    expect(playedClockRef.current.pause).toHaveBeenCalled();
    expect(setPlayedMs).toHaveBeenCalledWith(900);
    expect(vi.mocked(reportUserError)).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "PLAYBACK_PREVIOUS", title: "Playback previous failed" }),
    );
    expect(setIsPlaying).toHaveBeenCalledWith(false);
    expect(setIsPaused).toHaveBeenCalledWith(false);
    expect(trackStartedAtRef.current).toBeNull();
    expect(autoAdvanceGuardRef.current).toBeNull();
    expect(setAutoAdvanceDueAtMs).toHaveBeenCalledWith(null);
  });

  it("falls back when local SID metadata cannot read the file", async () => {
    const { result } = renderPlaybackController([createPlaylistItem()]);
    const brokenFile = {
      name: "broken.sid",
      arrayBuffer: vi.fn().mockRejectedValue(new Error("read failed")),
    } as unknown as File;

    await expect(result.current.resolveSidMetadata(brokenFile as any, 1)).resolves.toEqual({
      durationMs: 45_000,
      subsongCount: undefined,
      readable: false,
    });
    expect(vi.mocked(addErrorLog)).toHaveBeenCalledWith(
      "Failed to read local SID file",
      expect.objectContaining({ error: "read failed" }),
    );
  });

  it("resolves local SID metadata from songlength lookup before MD5 lookup", async () => {
    const file = {
      name: "demo.sid",
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    } as unknown as File;
    const { result } = renderPlaybackController([createPlaylistItem()], {
      resolveSonglengthDurationMsForPath: vi.fn().mockResolvedValue(12_345) as any,
    } as any);

    await expect(result.current.resolveSidMetadata(file as any, 2)).resolves.toEqual({
      durationMs: 12_345,
      subsongCount: 3,
      readable: true,
    });
    expect(vi.mocked(getHvscDurationsByMd5Seconds)).not.toHaveBeenCalled();
  });

  it("falls back to HVSC MD5 duration lookup for local SID metadata", async () => {
    vi.mocked(getHvscDurationsByMd5Seconds).mockResolvedValueOnce([99]);
    const file = {
      name: "demo.sid",
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    } as unknown as File;
    const { result } = renderPlaybackController([createPlaylistItem()]);

    await expect(result.current.resolveSidMetadata(file as any, null)).resolves.toEqual({
      durationMs: 99_000,
      subsongCount: 3,
      readable: true,
    });
  });

  it("indexes the HVSC MD5 duration fallback by songNr instead of always using subsong 1 (HARD11-004)", async () => {
    // durations[0] = subsong 1, durations[2] = subsong 3.
    vi.mocked(getHvscDurationsByMd5Seconds).mockResolvedValueOnce([30, 90, 240]);
    const file = {
      name: "demo.sid",
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    } as unknown as File;
    const { result } = renderPlaybackController([createPlaylistItem()]);

    await expect(result.current.resolveSidMetadata(file as any, 3)).resolves.toEqual({
      durationMs: 240_000,
      subsongCount: 3,
      readable: true,
    });
  });

  it("falls back to the fallback duration when songNr is out of range for the HVSC MD5 durations array", async () => {
    vi.mocked(getHvscDurationsByMd5Seconds).mockResolvedValueOnce([30, 90]);
    const file = {
      name: "demo.sid",
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    } as unknown as File;
    const { result } = renderPlaybackController([createPlaylistItem()]);

    await expect(result.current.resolveSidMetadata(file as any, 5)).resolves.toEqual({
      durationMs: 45_000,
      subsongCount: 3,
      readable: true,
    });
  });

  it("preserves explicit local SID duration overrides while backfilling missing subsong metadata", async () => {
    const file = {
      name: "demo.sid",
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    } as unknown as File;
    const setCurrentSubsongCount = vi.fn();
    const localSid = createPlaylistItem({
      category: "sid",
      label: "demo.sid",
      path: "/MUSIC/demo.sid",
      sourceId: "local-1",
      durationMs: 12_000,
      subsongCount: undefined,
      request: { source: "local", path: "/MUSIC/demo.sid", file },
    });
    const { result } = renderPlaybackController([localSid], {
      setCurrentSubsongCount,
      resolveSonglengthDurationMsForPath: vi.fn().mockResolvedValue(180_000) as any,
    } as any);

    await result.current.playItem(localSid, { playlistIndex: 0 });

    expect(setCurrentSubsongCount).toHaveBeenCalledWith(3);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        source: "local",
        path: "/MUSIC/demo.sid",
        file,
        durationMs: 12_000,
      }),
      expect.anything(),
    );
  });

  it("throws when a local playlist item cannot be resolved to a file", async () => {
    const localItem = createPlaylistItem({
      category: "sid",
      sourceId: "local-1",
      path: "/MUSIC/demo.sid",
      request: { source: "local", path: "/MUSIC/demo.sid", file: undefined },
    });
    const { result } = renderPlaybackController([localItem]);

    await expect(result.current.playItem(localItem, { playlistIndex: 0 })).rejects.toThrow(
      "Local file unavailable. Re-add it to the playlist.",
    );
    expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
  });

  it("lazily resolves HVSC files only when playback starts", async () => {
    const hvscFile = {
      name: "demo.sid",
      webkitRelativePath: "/MUSICIANS/Test/demo.sid",
      lastModified: 0,
      arrayBuffer: vi.fn(async () => new ArrayBuffer(8)),
    };
    const buildHvscLocalPlayFile = vi.fn(() => hvscFile as any);
    const hvscItem = createPlaylistItem({
      category: "sid",
      label: "demo.sid",
      path: "/MUSICIANS/Test/demo.sid",
      request: { source: "hvsc", path: "/MUSICIANS/Test/demo.sid" },
      sourceId: "hvsc-library",
      durationMs: 1_000,
      subsongCount: 1,
    });
    const setPlaylist = vi.fn();
    const { result } = renderPlaybackController([hvscItem], { buildHvscLocalPlayFile, setPlaylist });

    await result.current.playItem(hvscItem, { playlistIndex: 0 });

    expect(buildHvscLocalPlayFile).toHaveBeenCalledWith("/MUSICIANS/Test/demo.sid", "demo.sid");
    expect(hvscItem.request.file).toBeUndefined();
    const playlistUpdaters = setPlaylist.mock.calls
      .map(([value]) => value)
      .filter((value): value is (items: PlaylistItem[]) => PlaylistItem[] => typeof value === "function");
    const playlistUpdater = playlistUpdaters[playlistUpdaters.length - 1];
    expect(playlistUpdater?.([hvscItem])?.[0]?.request.file).toBe(hvscFile);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        source: "hvsc",
        path: "/MUSICIANS/Test/demo.sid",
        file: hvscFile,
      }),
      expect.anything(),
    );
  });

  it("resolves HVSC runtime files when top-level playlist play starts from an unset current index", async () => {
    const hvscFile = {
      name: "demo.sid",
      webkitRelativePath: "/MUSICIANS/Test/demo.sid",
      lastModified: 0,
      arrayBuffer: vi.fn(async () => new ArrayBuffer(8)),
    };
    const buildHvscLocalPlayFile = vi.fn(() => hvscFile as any);
    const hvscItem = createPlaylistItem({
      category: "sid",
      label: "demo.sid",
      path: "/MUSICIANS/Test/demo.sid",
      request: { source: "hvsc", path: "/MUSICIANS/Test/demo.sid" },
      sourceId: "hvsc-library",
      durationMs: 1_000,
      subsongCount: 1,
    });
    const setIsPlaylistLoading = vi.fn();
    const setPlaylist = vi.fn();
    const { result } = renderPlaybackController([hvscItem], {
      currentIndex: -1,
      buildHvscLocalPlayFile,
      setIsPlaylistLoading,
      setPlaylist,
    });

    await result.current.handlePlay();

    expect(buildHvscLocalPlayFile).toHaveBeenCalledWith("/MUSICIANS/Test/demo.sid", "demo.sid");
    expect(hvscItem.request.file).toBeUndefined();
    const playlistUpdaters = setPlaylist.mock.calls
      .map(([value]) => value)
      .filter((value): value is (items: PlaylistItem[]) => PlaylistItem[] => typeof value === "function");
    const playlistUpdater = playlistUpdaters[playlistUpdaters.length - 1];
    expect(playlistUpdater?.([hvscItem])?.[0]?.request.file).toBe(hvscFile);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        source: "hvsc",
        path: "/MUSICIANS/Test/demo.sid",
        file: hvscFile,
      }),
      expect.anything(),
    );
    expect(setIsPlaylistLoading).toHaveBeenLastCalledWith(false);
  });

  it("reports connection failures before playback starts", async () => {
    const item = createPlaylistItem();
    const ensurePlaybackConnection = vi.fn().mockRejectedValue(new Error("connect failed"));
    const ensureUnmuted = vi.fn().mockResolvedValue(undefined);
    const { result } = renderPlaybackController([item], { ensurePlaybackConnection, ensureUnmuted });

    await expect(result.current.playItem(item, { playlistIndex: 0 })).rejects.toThrow("connect failed");
    expect(vi.mocked(reportUserError)).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "PLAYBACK_CONNECT", title: "Connection failed" }),
    );
    expect(ensureUnmuted).not.toHaveBeenCalled();
  });

  it("starts the playlist from scratch when the current index is unset", async () => {
    const playlist = [createPlaylistItem()];
    const setIsPlaylistLoading = vi.fn();
    const { result } = renderPlaybackController(playlist, {
      currentIndex: -1,
      setIsPlaylistLoading,
    });

    await result.current.handlePlay();

    expect(setIsPlaylistLoading).toHaveBeenCalledWith(true);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
  });

  it("does nothing when stop is requested while playback is already inactive", async () => {
    const machineReset = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
    const { result } = renderPlaybackController([createPlaylistItem()], { isPlaying: false, isPaused: false });

    await result.current.handleStop();

    expect(machineReset).not.toHaveBeenCalled();
  });

  it("reports reset failures when stopping non-disk playback", async () => {
    const machineReset = vi.fn().mockRejectedValue(new Error("reset failed"));
    const restoreVolumeOverrides = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
    const { result } = renderPlaybackController([createPlaylistItem()], {
      isPlaying: true,
      restoreVolumeOverrides,
    });

    await result.current.handleStop();

    expect(vi.mocked(reportUserError)).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "PLAYBACK_STOP", title: "Stop failed" }),
    );
    expect(restoreVolumeOverrides).toHaveBeenCalledWith("stop");
  });

  it("allows a queued machine reset to finish without emitting a false stop failure", async () => {
    vi.useFakeTimers();
    try {
      const machineReset = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, 3500);
          }),
      );
      const restoreVolumeOverrides = vi.fn().mockResolvedValue(undefined);
      vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
      const { result } = renderPlaybackController([createPlaylistItem()], {
        isPlaying: true,
        restoreVolumeOverrides,
      });

      const stopPromise = result.current.handleStop();
      await vi.advanceTimersByTimeAsync(3500);
      await stopPromise;

      expect(vi.mocked(reportUserError)).not.toHaveBeenCalled();
      expect(restoreVolumeOverrides).toHaveBeenCalledWith("stop");
    } finally {
      vi.useRealTimers();
    }
  });

  it("allows a queued machine reboot to finish without emitting a false stop failure", async () => {
    vi.useFakeTimers();
    try {
      const machineReboot = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, 3500);
          }),
      );
      const restoreVolumeOverrides = vi.fn().mockResolvedValue(undefined);
      vi.mocked(getC64API).mockReturnValue({ machineReboot } as any);
      const { result } = renderPlaybackController([createPlaylistItem({ category: "disk" })], {
        isPlaying: true,
        restoreVolumeOverrides,
      });

      const stopPromise = result.current.handleStop();
      await vi.advanceTimersByTimeAsync(3500);
      await stopPromise;

      expect(vi.mocked(reportUserError)).not.toHaveBeenCalled();
      expect(restoreVolumeOverrides).toHaveBeenCalledWith("stop");
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears local stop state before delayed volume restoration completes", async () => {
    vi.useFakeTimers();
    try {
      const machineReset = vi.fn().mockResolvedValue(undefined);
      let resolveRestoreVolume!: () => void;
      const restoreVolumeDeferred = new Promise<void>((resolve) => {
        resolveRestoreVolume = resolve;
      });
      const restoreVolumeOverrides = vi.fn().mockReturnValue(restoreVolumeDeferred);
      const setPlayedMs = vi.fn();
      const setIsPlaying = vi.fn();
      const setIsPaused = vi.fn();
      const setElapsedMs = vi.fn();
      const setDurationMs = vi.fn();
      const setCurrentSubsongCount = vi.fn();
      const setAutoAdvanceDueAtMs = vi.fn();
      const playedClockRef = {
        current: {
          start: vi.fn(),
          stop: vi.fn(),
          pause: vi.fn(),
          resume: vi.fn(),
          reset: vi.fn(),
          current: vi.fn().mockReturnValue(0),
        },
      } as const;

      vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
      const { result } = renderPlaybackController([createPlaylistItem()], {
        isPlaying: true,
        restoreVolumeOverrides,
        setPlayedMs,
        setIsPlaying,
        setIsPaused,
        setElapsedMs,
        setDurationMs,
        setCurrentSubsongCount,
        setAutoAdvanceDueAtMs,
        playedClockRef,
      });

      const stopPromise = result.current.handleStop();
      await vi.advanceTimersByTimeAsync(3500);

      expect(machineReset).toHaveBeenCalledTimes(1);
      expect(restoreVolumeOverrides).toHaveBeenCalledWith("stop");
      expect(playedClockRef.current.stop).toHaveBeenCalledTimes(1);
      expect(setPlayedMs).toHaveBeenCalledWith(0);
      expect(setIsPlaying).toHaveBeenCalledWith(false);
      expect(setIsPaused).toHaveBeenCalledWith(false);
      expect(setElapsedMs).toHaveBeenCalledWith(0);
      expect(setDurationMs).toHaveBeenCalledWith(undefined);
      expect(setCurrentSubsongCount).toHaveBeenCalledWith(null);
      expect(setAutoAdvanceDueAtMs).toHaveBeenCalledWith(null);

      resolveRestoreVolume();
      await stopPromise;
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([new Error("restore failed"), "native restore failed"])(
    "logs stop volume restore failures with full details without leaving playback active: %s",
    async (error) => {
      const machineReset = vi.fn().mockResolvedValue(undefined);
      const restoreVolumeOverrides = vi.fn().mockRejectedValue(error);
      const setIsPlaying = vi.fn();
      const setIsPaused = vi.fn();
      const setElapsedMs = vi.fn();

      vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
      const { result } = renderPlaybackController([createPlaylistItem()], {
        isPlaying: true,
        restoreVolumeOverrides,
        setIsPlaying,
        setIsPaused,
        setElapsedMs,
      });

      await result.current.handleStop();

      expect(setIsPlaying).toHaveBeenCalledWith(false);
      expect(setIsPaused).toHaveBeenCalledWith(false);
      expect(setElapsedMs).toHaveBeenCalledWith(0);
      expect(addErrorLog).toHaveBeenCalledWith(
        "Playback stop volume restore failed",
        expect.objectContaining({
          error: error instanceof Error ? error.message : error,
          stack: error instanceof Error ? error.stack : undefined,
        }),
      );
    },
  );

  it("retries resume before unmuting paused playback", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    const machineResume = vi.fn().mockRejectedValueOnce(new Error("resume once")).mockResolvedValueOnce(undefined);
    const applyAudioMixerUpdates = vi.fn().mockResolvedValue(undefined);
    const pauseMuteSnapshotRef = {
      current: {
        volumes: { "SID 1": "5 dB" },
        enablement: {},
      },
    };
    const autoAdvanceGuardRef = {
      current: {
        trackInstanceId: 1,
        dueAtMs: 0,
        autoFired: false,
        userCancelled: false,
      },
    };
    const setAutoAdvanceDueAtMs = vi.fn();
    vi.mocked(getC64API).mockReturnValue({ machineResume } as any);

    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: true,
      elapsedMs: 0 as any,
      durationMs: 30_000,
      applyAudioMixerUpdates,
      resolveEnabledSidVolumeItems: vi
        .fn()
        .mockResolvedValue([{ name: "SID 1", value: "0 dB", options: ["OFF", "-42 dB", "5 dB"] }]),
      snapshotToUpdates: vi.fn().mockReturnValue({ "SID 1": "5 dB" }) as any,
      pauseMuteSnapshotRef,
      autoAdvanceGuardRef,
      setAutoAdvanceDueAtMs,
    } as any);

    await result.current.handlePauseResume();

    expect(machineResume).toHaveBeenCalledTimes(2);
    expect(vi.mocked(addErrorLog)).toHaveBeenCalledWith(
      "Machine resume first attempt failed",
      expect.objectContaining({ error: "resume once" }),
    );
    expect(applyAudioMixerUpdates).toHaveBeenCalledWith({ "SID 1": "5 dB" }, "Resume unmute");
    const lastResumeOrder = machineResume.mock.invocationCallOrder[machineResume.mock.invocationCallOrder.length - 1];
    expect(lastResumeOrder).toBeLessThan(applyAudioMixerUpdates.mock.invocationCallOrder[0]);
    expect(setAutoAdvanceDueAtMs).toHaveBeenCalled();
  });

  it("does not issue SID mixer writes during pause resume toggles", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    const machinePause = vi.fn().mockResolvedValue(undefined);
    const machineResume = vi.fn().mockResolvedValue(undefined);
    const applyAudioMixerUpdates = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getC64API)
      .mockReturnValueOnce({ machinePause } as any)
      .mockReturnValueOnce({ machineResume } as any);

    const pauseRender = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: false,
      applyAudioMixerUpdates,
    });

    await pauseRender.result.current.handlePauseResume();

    const resumeRender = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: true,
      applyAudioMixerUpdates,
    });

    await resumeRender.result.current.handlePauseResume();

    expect(machinePause).toHaveBeenCalledTimes(1);
    expect(machineResume).toHaveBeenCalledTimes(1);
    expect(applyAudioMixerUpdates).not.toHaveBeenCalled();
  });

  it("pauses background polling while pause or resume requests are in flight", async () => {
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    let resolvePause: (() => void) | null = null;
    const machinePause = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvePause = resolve;
        }),
    );
    vi.mocked(getC64API).mockReturnValue({ machinePause } as any);

    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: false,
    });

    const pending = result.current.handlePauseResume();
    expect(pollingPauseRegistry.isPollingPaused()).toBe(true);

    resolvePause?.();
    await pending;

    expect(machinePause).toHaveBeenCalledTimes(1);
    expect(pollingPauseRegistry.isPollingPaused()).toBe(false);
  });

  it("wraps to the first playlist item when repeat is enabled", async () => {
    const playlist = [
      createPlaylistItem({ id: "item-1", label: "one.prg", path: "/PROGRAMS/one.prg" }),
      createPlaylistItem({ id: "item-2", label: "two.prg", path: "/PROGRAMS/two.prg" }),
    ];
    const setCurrentIndex = vi.fn();
    const { result } = renderPlaybackController(playlist, {
      currentIndex: 1,
      isPlaying: true,
      repeatEnabled: true,
      setCurrentIndex,
    });

    await result.current.handleNext("user");

    expect(setCurrentIndex).toHaveBeenCalledWith(0);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
  });

  it("wraps previous to the last playlist item when repeat is enabled", async () => {
    const playlist = [
      createPlaylistItem({ id: "item-1", label: "one.prg", path: "/PROGRAMS/one.prg" }),
      createPlaylistItem({ id: "item-2", label: "two.prg", path: "/PROGRAMS/two.prg" }),
    ];
    const setCurrentIndex = vi.fn();
    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      repeatEnabled: true,
      setCurrentIndex,
    });

    await result.current.handlePrevious();

    expect(setCurrentIndex).toHaveBeenCalledWith(1);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
  });

  it("Next after enabling shuffle on the old shuffled tail plays another tune instead of ending", async () => {
    const playlist = ["a", "b", "c"].map((id) =>
      createPlaylistItem({ id, label: id + ".prg", path: "/PROGRAMS/" + id + ".prg" }),
    );
    const order = seededShuffleIds(
      playlist.map((item) => item.id),
      42,
    );
    const anchor = order.at(-1)!;
    const setCurrentIndex = vi.fn();
    const { result } = renderPlaybackController(playlist, {
      currentIndex: playlist.findIndex((item) => item.id === anchor),
      isPlaying: true,
      shuffleEnabled: true,
      shuffleSeed: 42,
      shuffleAnchorId: anchor,
      setCurrentIndex,
    });
    await result.current.handleNext("user");
    expect(setCurrentIndex).toHaveBeenCalledWith(playlist.findIndex((item) => item.id === order[0]));
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
  });

  it("handleNext walks the shuffled order instead of the curated array order when shuffle is enabled (HARD9-007)", async () => {
    const playlist = [
      createPlaylistItem({ id: "item-1", label: "one.prg", path: "/PROGRAMS/one.prg" }),
      createPlaylistItem({ id: "item-2", label: "two.prg", path: "/PROGRAMS/two.prg" }),
      createPlaylistItem({ id: "item-3", label: "three.prg", path: "/PROGRAMS/three.prg" }),
    ];
    const seed = 4242;
    const order = seededShuffleIds(
      playlist.map((item) => item.id),
      seed,
    );
    const startIndex = playlist.findIndex((item) => item.id === order[0]);
    const expectedNextIndex = playlist.findIndex((item) => item.id === order[1]);
    const setCurrentIndex = vi.fn();
    const { result } = renderPlaybackController(playlist, {
      currentIndex: startIndex,
      isPlaying: true,
      shuffleEnabled: true,
      shuffleSeed: seed,
      setCurrentIndex,
    });

    await result.current.handleNext("user");

    expect(setCurrentIndex).toHaveBeenCalledWith(expectedNextIndex);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
  });

  it("handlePrevious walks the shuffled order backward when shuffle is enabled (HARD9-007)", async () => {
    const playlist = [
      createPlaylistItem({ id: "item-1", label: "one.prg", path: "/PROGRAMS/one.prg" }),
      createPlaylistItem({ id: "item-2", label: "two.prg", path: "/PROGRAMS/two.prg" }),
      createPlaylistItem({ id: "item-3", label: "three.prg", path: "/PROGRAMS/three.prg" }),
    ];
    const seed = 4242;
    const order = seededShuffleIds(
      playlist.map((item) => item.id),
      seed,
    );
    const startIndex = playlist.findIndex((item) => item.id === order[1]);
    const expectedPrevIndex = playlist.findIndex((item) => item.id === order[0]);
    const setCurrentIndex = vi.fn();
    const { result } = renderPlaybackController(playlist, {
      currentIndex: startIndex,
      isPlaying: true,
      shuffleEnabled: true,
      shuffleSeed: seed,
      setCurrentIndex,
    });

    await result.current.handlePrevious();

    expect(setCurrentIndex).toHaveBeenCalledWith(expectedPrevIndex);
    expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
  });

  describe("a running station owns the play order", () => {
    // Shuffle and Repeat are hidden from the screen while a station runs, but hiding a control says
    // nothing about the traversal — the stored values were still being read. A listener who had left
    // Shuffle on before starting a station therefore heard the station's queue out of order, which
    // also broke the refill lookahead (it counts the tracks after the cursor) and served tunes the
    // station had already played.
    const threeTracks = () => [
      createPlaylistItem({ id: "item-1", label: "one.prg", path: "/PROGRAMS/one.prg" }),
      createPlaylistItem({ id: "item-2", label: "two.prg", path: "/PROGRAMS/two.prg" }),
      createPlaylistItem({ id: "item-3", label: "three.prg", path: "/PROGRAMS/three.prg" }),
    ];

    it("advances in queue order even when the listener left shuffle on", async () => {
      const playlist = threeTracks();
      const seed = 4242;
      const shuffled = seededShuffleIds(
        playlist.map((item) => item.id),
        seed,
      );
      const startIndex = playlist.findIndex((item) => item.id === shuffled[0]);
      // The test is only meaningful where the two orders disagree.
      expect(startIndex + 1).not.toBe(playlist.findIndex((item) => item.id === shuffled[1]));
      const setCurrentIndex = vi.fn();
      const { result } = renderPlaybackController(playlist, {
        currentIndex: startIndex,
        isPlaying: true,
        shuffleEnabled: true,
        shuffleSeed: seed,
        setCurrentIndex,
        stationActiveRef: { current: true },
      });

      await result.current.handleNext("user");

      expect(setCurrentIndex).toHaveBeenCalledWith(startIndex + 1);
    });

    it("steps back in queue order even when the listener left shuffle on", async () => {
      const playlist = threeTracks();
      const setCurrentIndex = vi.fn();
      const { result } = renderPlaybackController(playlist, {
        currentIndex: 2,
        isPlaying: true,
        shuffleEnabled: true,
        shuffleSeed: 4242,
        setCurrentIndex,
        stationActiveRef: { current: true },
      });

      await result.current.handlePrevious();

      expect(setCurrentIndex).toHaveBeenCalledWith(1);
    });

    it("wraps the retained station queue when the listener explicitly enables repeat playlist", async () => {
      // Repeat playlist has the same explicit meaning for a station queue.
      const playlist = threeTracks();
      const setCurrentIndex = vi.fn();
      const { result } = renderPlaybackController(playlist, {
        currentIndex: 2,
        isPlaying: true,
        repeatEnabled: true,
        setCurrentIndex,
        stationActiveRef: { current: true },
      });

      await result.current.handleNext("user");

      expect(setCurrentIndex).toHaveBeenCalledWith(0);
    });

    it("hands the order back the moment the station stops", async () => {
      const playlist = threeTracks();
      const seed = 4242;
      const shuffled = seededShuffleIds(
        playlist.map((item) => item.id),
        seed,
      );
      const startIndex = playlist.findIndex((item) => item.id === shuffled[0]);
      const expectedNextIndex = playlist.findIndex((item) => item.id === shuffled[1]);
      const setCurrentIndex = vi.fn();
      // The same ref the page mirrors `sidRadio.active` into, flipped as a Stop would flip it.
      const stationActiveRef = { current: true };
      const { result } = renderPlaybackController(playlist, {
        currentIndex: startIndex,
        isPlaying: true,
        shuffleEnabled: true,
        shuffleSeed: seed,
        setCurrentIndex,
        stationActiveRef,
      });

      stationActiveRef.current = false;
      await result.current.handleNext("user");

      expect(setCurrentIndex).toHaveBeenCalledWith(expectedNextIndex);
    });
  });

  it("does not reorder the curated playlist when shuffle-walking to the next track", async () => {
    const playlist = [
      createPlaylistItem({ id: "item-1", label: "one.prg", path: "/PROGRAMS/one.prg" }),
      createPlaylistItem({ id: "item-2", label: "two.prg", path: "/PROGRAMS/two.prg" }),
      createPlaylistItem({ id: "item-3", label: "three.prg", path: "/PROGRAMS/three.prg" }),
    ];
    const originalOrder = playlist.map((item) => item.id);
    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      shuffleEnabled: true,
      shuffleSeed: 4242,
    });

    await result.current.handleNext("user");

    expect(playlist.map((item) => item.id)).toEqual(originalOrder);
  });

  describe("Track B — local playback engine routing", () => {
    const psid = () => new Uint8Array([0x50, 0x53, 0x49, 0x44, 0, 2, 0, 0x7c]).buffer; // "PSID"
    const rsid = () => {
      const bytes = new Uint8Array(0x7c);
      bytes.set([0x52, 0x53, 0x49, 0x44, 0, 2, 0, 0x7c]);
      bytes[0x77] = 2; // RSID BASIC declaration; RSID alone does not declare ROM dependence.
      return bytes.buffer;
    };

    // `songNr` is one-based, as it is everywhere it is stored, shown or looked up. Tune 1 is the
    // default because that is what a file with a single tune, and a file whose header names no
    // other, actually plays.
    const sidItem = (bytes: () => ArrayBuffer, songNr = 1, id = "sid-1"): PlaylistItem =>
      createPlaylistItem({
        id,
        category: "sid",
        label: "tune.sid",
        path: "/HVSC/tune.sid",
        durationMs: 120_000,
        request: {
          source: "local",
          path: "/HVSC/tune.sid",
          songNr,
          file: { name: "tune.sid", lastModified: 0, arrayBuffer: vi.fn(async () => bytes()) },
        } as any,
      });

    // Active from a play until a stop, as the real engine is: the engine switch asks it whether a tune plays here.
    const fakeController = () => {
      let active = false;
      return {
        play: vi.fn(async () => {
          active = true;
          return { romRequired: false, started: true, sampleRate: 48000, channels: 2, tuneInfo: null };
        }),
        stop: vi.fn(() => {
          active = false;
        }),
        pause: vi.fn(async () => undefined),
        resume: vi.fn(async () => undefined),
        getStats: vi.fn(() => null),
        dispose: vi.fn(),
        warmLeadIn: vi.fn(),
        supersedeWarms: vi.fn(),
        prerender: vi.fn(),
        isActive: vi.fn(() => active),
      };
    };

    const enableLocal = () => {
      localStorage.setItem("c64u_local_engine_enabled", "1");
      localStorage.setItem("c64u_playback_engine", "local");
      vi.spyOn(LocalSidPlaybackController, "isSupported").mockReturnValue(true);
    };

    beforeEach(() => localStorage.clear());
    afterEach(() => {
      localStorage.clear();
      connectionStateOverride.current = null;
      vi.restoreAllMocks();
    });

    // After a force-stop the Play page came back paused over a tune that had played on the phone, and Resume
    // resumed the C64's machine instead: the page showed the tune playing while nothing could be heard.
    it("starts a tune restored after a restart again where it was when Resume is pressed", async () => {
      enableLocal();
      const controller = {
        ...fakeController(),
        positionSeconds: vi.fn(() => 0.1),
        seekBy: vi.fn(async () => undefined),
      };
      const machineResume = vi.fn().mockResolvedValue(undefined);
      vi.mocked(getC64API).mockReturnValue({ machineResume } as any);
      const playlist = [sidItem(psid)];
      noteRestartedPhoneTune("sid-1");
      const { result } = renderPlaybackController(playlist, {
        localSidPlaybackController: controller,
        isPlaying: true,
        isPaused: true,
        elapsedMs: 20_000,
      } as any);

      await result.current.handlePauseResume();

      expect(controller.play).toHaveBeenCalledTimes(1);
      expect(controller.seekBy).toHaveBeenCalledTimes(1);
      expect((controller.seekBy.mock.calls[0] as unknown as [number])[0]).toBeCloseTo(19.9, 1);
      expect(machineResume).not.toHaveBeenCalled();
    });

    // Away from home the bytes of a tune kept on the Ultimate are gone after a restart, so it cannot start yet.
    it("keeps a restored tune ready to start again when Resume cannot start it yet", async () => {
      vi.mocked(executePlayPlan).mockRejectedValueOnce(new Error("Device not connected. Check connection settings."));
      const machineResume = vi.fn().mockResolvedValue(undefined);
      vi.mocked(getC64API).mockReturnValue({ machineResume } as any);
      const playlist = [sidItem(psid)];
      noteRestartedPhoneTune("sid-1");
      const { result } = renderPlaybackController(playlist, {
        isPlaying: true,
        isPaused: true,
        elapsedMs: 20_000,
      } as any);

      await expect(result.current.handlePauseResume()).resolves.toBeUndefined();

      expect(vi.mocked(reportUserError)).toHaveBeenCalledWith(
        expect.objectContaining({ operation: "PLAYBACK_RESUME", title: "Resume failed" }),
      );
      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
      expect(takeRestartedPhoneTune()).toBe("sid-1");
    });

    it("routes a ROM-independent PSID to the local engine, not the C64", async () => {
      enableLocal();
      const controller = fakeController();
      const playlist = [sidItem(psid)];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      await result.current.playItem(playlist[0], { playlistIndex: 0 });

      expect(controller.play).toHaveBeenCalledTimes(1);
      expect(controller.play.mock.calls[0][1]).toBe(0); // tune 1, zero-based
      expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
    });

    // The listener-facing tune number and the engine's tune index count from different places, and
    // for a while the controller handed one straight to the other. Every multi-tune SID then played
    // the tune after the one selected, the first tune of a file could not be reached at all, and the
    // songlength driving auto-advance belonged to a different tune than the one being heard. It was
    // invisible on single-tune files and on the last tune of a file, where the engine clamps.
    it("hands the engine a zero-based tune index, not the one-based tune number", async () => {
      enableLocal();
      const controller = fakeController();
      const playlist = [sidItem(psid, 3)];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      await result.current.playItem(playlist[0], { playlistIndex: 0 });

      expect(controller.play).toHaveBeenCalledTimes(1);
      expect(controller.play.mock.calls[0][1]).toBe(2);
    });

    describe("next tune prefetch target", () => {
      const threeSids = () => [sidItem(psid, 1, "sid-1"), sidItem(psid, 1, "sid-2"), sidItem(psid, 1, "sid-3")];
      const lastScheduled = (schedule: { mock: { calls: unknown[][] } }) => schedule.mock.calls.at(-1);

      it("prefetches the successor of the tune being started, not of the tune it replaces", async () => {
        enableLocal();
        const schedule = vi.spyOn(NextTunePrefetcher.prototype, "schedule");
        const playlist = threeSids();
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: fakeController(),
          currentIndex: 0,
        });

        await result.current.playItem(playlist[1], { playlistIndex: 1 });

        expect((lastScheduled(schedule)?.[0] as PlaylistItem).id).toBe("sid-3");
        expect(lastScheduled(schedule)?.[1]).toBe(120_000);
      });

      it("prefetches the tune that follows in shuffled order", async () => {
        enableLocal();
        const schedule = vi.spyOn(NextTunePrefetcher.prototype, "schedule");
        const playlist = threeSids();
        const seed = 4242;
        const order = seededShuffleIds(
          playlist.map((item) => item.id),
          seed,
        );
        const startIndex = playlist.findIndex((item) => item.id === order[0]);
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: fakeController(),
          shuffleEnabled: true,
          shuffleSeed: seed,
        });

        await result.current.playItem(playlist[startIndex], { playlistIndex: startIndex });

        expect(order[1]).not.toBe(playlist[(startIndex + 1) % 3].id);
        expect((lastScheduled(schedule)?.[0] as PlaylistItem).id).toBe(order[1]);
      });

      it("wraps to the first tune when repeat is on and schedules nothing after the last tune otherwise", async () => {
        enableLocal();
        const schedule = vi.spyOn(NextTunePrefetcher.prototype, "schedule");
        const playlist = threeSids();
        const repeating = renderPlaybackController(playlist, {
          localSidPlaybackController: fakeController(),
          repeatEnabled: true,
        });
        await repeating.result.current.playItem(playlist[2], { playlistIndex: 2 });
        expect((lastScheduled(schedule)?.[0] as PlaylistItem).id).toBe("sid-1");

        const once = renderPlaybackController(playlist, { localSidPlaybackController: fakeController() });
        await once.result.current.playItem(playlist[2], { playlistIndex: 2 });
        expect(lastScheduled(schedule)?.[0]).toBeNull();
      });

      it("schedules the prefetch again on resume from the time the tune has left", async () => {
        enableLocal();
        const schedule = vi.spyOn(NextTunePrefetcher.prototype, "schedule");
        const playlist = threeSids();
        vi.spyOn(LocalSidPlaybackController.prototype, "isActive").mockReturnValue(true);
        const controller = fakeController();
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
          isPaused: true,
          durationMs: 120_000,
          elapsedMs: 50_000,
        } as any);

        await act(async () => {
          await result.current.handlePauseResume();
        });

        expect(schedule).toHaveBeenCalledTimes(1);
        expect((lastScheduled(schedule)?.[0] as PlaylistItem).id).toBe("sid-2");
        expect(lastScheduled(schedule)?.[1]).toBe(70_000);
      });
    });

    it("keys the pre-render by the renderer the probe settles on, not the one assumed before it answers", async () => {
      enableLocal();
      __setSidplayEzAvailabilityForTests(null);
      vi.mocked(probeSidRenderers).mockImplementationOnce(async () => __setSidplayEzAvailabilityForTests(true));
      const controller = fakeController();
      const playlist = [sidItem(psid)];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      await result.current.playItem(playlist[0], { playlistIndex: 0 });

      expect((controller.play.mock.calls[0][3] as { prerenderKey: string }).prerenderKey).toMatch(/\/sidplayez(\/|$)/);
      __setSidplayEzAvailabilityForTests(false);
    });

    it("keys the pre-render by the tune the engine was asked to render", async () => {
      enableLocal();
      const controller = fakeController();
      const playlist = [sidItem(psid, 3)];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      await result.current.playItem(playlist[0], { playlistIndex: 0 });

      // A key built from the one-based number would name a tune the engine never rendered, so a
      // seek would be served PCM from the neighbouring tune.
      expect((controller.play.mock.calls[0][3] as { prerenderKey: string }).prerenderKey).toMatch(/^sid-1#2@/);
    });

    it("warms the next track at the same zero-based index it will later be played at", async () => {
      // The lead-in is handed over to live rendering part-way through the track. If the warm and the
      // play disagree about which tune they mean, the handover is a cut to different music.
      enableLocal();
      const controller = fakeController();
      const playlist = [sidItem(psid, 1, "sid-1"), sidItem(psid, 3, "sid-2")];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      await result.current.playItem(playlist[0], { playlistIndex: 0 });
      await waitFor(() => expect(controller.warmLeadIn).toHaveBeenCalled());

      const warmed = controller.warmLeadIn.mock.calls.find((call) => String(call[0]).startsWith("sid-2#"));
      expect(warmed).toBeDefined();
      expect(warmed![0]).toMatch(/^sid-2#2@/);
      expect(warmed![2]).toBe(2);
    });

    it("reads a tune off the Ultimate so the on-device engine can have it", async () => {
      // `effectiveRequest.file` is resolved for the commoserve, HVSC and local sources and for no
      // other, so an Ultimate-hosted SID reached the engine decision with no bytes — and the local
      // branch is guarded on having them. "Listen on: this device" therefore played every such tune
      // on the C64, with no error and nothing in the log to say the choice had been ignored. The
      // fetch it needed already existed; it was only ever used to look a duration up.
      enableLocal();
      const controller = fakeController();
      vi.mocked(tryFetchUltimateSidBlob).mockResolvedValue(new Blob([psid]) as never);
      const playlist = [
        createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
      ];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      await result.current.playItem(playlist[0], { playlistIndex: 0 });

      expect(controller.play).toHaveBeenCalledTimes(1);
      expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
    });

    it("starts the next Ultimate-hosted tune from the bytes read ahead instead of reading them again", async () => {
      enableLocal();
      connectionStateOverride.current = "REAL_CONNECTED";
      const deviceState = await import("@/lib/deviceInteraction/deviceStateStore");
      deviceState.updateDeviceConnectionState("REAL_CONNECTED");
      deviceState.markDeviceRequestStart();
      deviceState.markDeviceRequestEnd({ success: true });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const controller = fakeController();
        vi.mocked(tryFetchUltimateSidBlob).mockClear();
        vi.mocked(tryFetchUltimateSidBlob).mockResolvedValue(new Blob([psid()]) as never);
        const next = createPlaylistItem({
          id: "sid-2",
          category: "sid",
          label: "next.sid",
          path: "/Usb0/Demos/next.sid",
          durationMs: 120_000,
          subsongCount: 1,
          request: { source: "ultimate", path: "/Usb0/Demos/next.sid", songNr: 1 },
        });
        const playlist = [sidItem(psid, 1, "sid-1"), next];
        const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        expect(tryFetchUltimateSidBlob).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(80_000);

        expect(tryFetchUltimateSidBlob).toHaveBeenCalledTimes(1);
        expect(tryFetchUltimateSidBlob).toHaveBeenCalledWith(
          "/Usb0/Demos/next.sid",
          undefined,
          expect.objectContaining({ intent: "background" }),
        );
        expect(controller.warmLeadIn.mock.calls.some((call) => String(call[0]).startsWith("sid-2#"))).toBe(true);

        await result.current.playItem(next, { playlistIndex: 1 });

        expect(controller.play).toHaveBeenCalledTimes(2);
        expect(tryFetchUltimateSidBlob).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
        connectionStateOverride.current = null;
      }
    });

    it("says so when a tune set to play on this device cannot be read off the Ultimate", async () => {
      enableLocal();
      const controller = fakeController();
      vi.mocked(tryFetchUltimateSidBlob).mockResolvedValue(null);
      const playlist = [
        createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
      ];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      await result.current.playItem(playlist[0], { playlistIndex: 0 });

      expect(controller.play).not.toHaveBeenCalled();
      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(toast)).toHaveBeenCalledWith(
        expect.objectContaining({ description: ENGINE_FALLBACK_MESSAGES["sid-unreadable-on-c64"] }),
      );
    });

    // The simulated device has no C64 to read the tune from, so "cannot be read off the Ultimate" would be wrong.
    it("does not say a tune cannot be read off the Ultimate when the device is simulated", async () => {
      enableLocal();
      connectionStateOverride.current = "DEMO_ACTIVE";
      const controller = fakeController();
      vi.mocked(tryFetchUltimateSidBlob).mockResolvedValue(null);
      const playlist = [
        createPlaylistItem({
          path: "/Usb0/Demos/demo.sid",
          request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" },
          category: "sid",
        }),
      ];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      try {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      } finally {
        connectionStateOverride.current = null;
      }

      expect(vi.mocked(tryFetchUltimateSidBlob)).toHaveBeenCalledWith("/Usb0/Demos/demo.sid");
      expect(controller.play).not.toHaveBeenCalled();
      expect(vi.mocked(toast)).not.toHaveBeenCalledWith(
        expect.objectContaining({ description: ENGINE_FALLBACK_MESSAGES["sid-unreadable-on-c64"] }),
      );
    });

    it("plays a SID on this device, without trying to connect, when no C64 Ultimate is connected", async () => {
      // Engine left on "C64" (the default). Offline with Demo Mode declined, this failed with two
      // "Device not connected" errors instead of playing a tune the phone can play itself.
      localStorage.setItem("c64u_local_engine_enabled", "0");
      vi.spyOn(LocalSidPlaybackController, "isSupported").mockReturnValue(true);
      connectionStateOverride.current = "OFFLINE_NO_DEMO";
      const controller = fakeController();
      const ensurePlaybackConnection = vi.fn(async () => {
        throw new Error("Device not connected. Check connection settings.");
      });
      const playlist = [sidItem(psid)];
      const { result } = renderPlaybackController(playlist, {
        localSidPlaybackController: controller,
        ensurePlaybackConnection,
      });

      try {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      } finally {
        connectionStateOverride.current = null;
      }

      expect(controller.play).toHaveBeenCalledTimes(1);
      expect(ensurePlaybackConnection).not.toHaveBeenCalled();
      expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
      expect(vi.mocked(toast)).toHaveBeenCalledWith(
        expect.objectContaining({ description: expect.stringContaining("No C64 Ultimate is connected") }),
      );
    });

    // Leaving home with a playlist of tunes kept on the Ultimate: the next tune cannot be reached, and
    // trying to meant failed FTP and REST calls, error logs and a red "Playback next failed" toast.
    describe("when the phone has no network", () => {
      const ultimateSid = (id: string) =>
        createPlaylistItem({
          id,
          category: "sid",
          label: `${id}.sid`,
          path: `/USB2/MUSICIANS/${id}.sid`,
          durationMs: 120_000,
          request: { source: "ultimate", path: `/USB2/MUSICIANS/${id}.sid` },
        });
      const armedGuard = (trackInstanceId: number) => ({
        current: { trackInstanceId, dueAtMs: 0, autoFired: false, userCancelled: false },
      });

      afterEach(() => {
        resetNetworkStatusWatchForTests();
        saveStartupModeByUser("default");
      });

      it("stops an auto-advance onto a tune kept on the Ultimate without asking the device or reporting an error", async () => {
        const ensurePlaybackConnection = vi.fn().mockResolvedValue(undefined);
        const setIsPlaying = vi.fn();
        const playlist = [ultimateSid("one"), ultimateSid("two")];
        const { result } = renderPlaybackController(playlist, {
          isPlaying: true,
          setIsPlaying,
          ensurePlaybackConnection,
          trackInstanceIdRef: { current: 1 },
          autoAdvanceGuardRef: armedGuard(1),
        });
        recordNetworkStatus({ online: true, supported: true });
        recordNetworkStatus({ online: false, supported: true });

        await act(async () => {
          await result.current.handleNext("auto", 1);
        });

        expect(ensurePlaybackConnection).not.toHaveBeenCalled();
        expect(vi.mocked(tryFetchUltimateSidBlob)).not.toHaveBeenCalled();
        expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
        // Nothing after it can play without the device: the playlist stops, and leaving home is not an error.
        expect(vi.mocked(reportUserError)).not.toHaveBeenCalled();
        expect(setIsPlaying).toHaveBeenCalledWith(false);
      });

      it("moves an auto-advance past tunes kept on the Ultimate to the next one that plays on the phone", async () => {
        enableLocal();
        const controller = fakeController();
        const playlist = [ultimateSid("one"), ultimateSid("two"), sidItem(psid, 1, "three")];
        const { result } = renderPlaybackController(playlist, {
          isPlaying: true,
          localSidPlaybackController: controller,
          trackInstanceIdRef: { current: 1 },
          autoAdvanceGuardRef: armedGuard(1),
        });
        recordNetworkStatus({ online: true, supported: true });
        recordNetworkStatus({ online: false, supported: true });

        await act(async () => {
          await result.current.handleNext("auto", 1);
        });

        expect(controller.play).toHaveBeenCalledTimes(1);
        expect(vi.mocked(reportUserError)).not.toHaveBeenCalled();
        expect(vi.mocked(addLog)).toHaveBeenCalledWith(
          "info",
          "Playback request started",
          expect.objectContaining({ itemId: "three" }),
        );
      });

      it("SPM-PLAY-03 pressing a row that needs the device starts the next SID that plays on the phone", async () => {
        enableLocal();
        saveStartupModeByUser("sid-player");
        const controller = fakeController();
        const playlist = [ultimateSid("one"), sidItem(psid, 1, "two")];
        const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });
        recordNetworkStatus({ online: true, supported: true });
        recordNetworkStatus({ online: false, supported: true });

        await act(async () => {
          await result.current.startPlaylist(playlist, 0);
        });

        expect(controller.play).toHaveBeenCalledTimes(1);
        expect(vi.mocked(addLog)).toHaveBeenCalledWith(
          "info",
          "Playback request started",
          expect.objectContaining({ itemId: "two" }),
        );
        expect(vi.mocked(reportUserError)).not.toHaveBeenCalled();
      });

      it("SPM-PLAY-03 the Full App keeps its own behavior: a row that needs the device is not skipped", async () => {
        enableLocal();
        saveStartupModeByUser("default");
        const controller = fakeController();
        const playlist = [ultimateSid("one"), sidItem(psid, 1, "two")];
        const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });
        recordNetworkStatus({ online: true, supported: true });
        recordNetworkStatus({ online: false, supported: true });

        await act(async () => {
          await result.current.startPlaylist(playlist, 0);
        });

        expect(controller.play).not.toHaveBeenCalled();
      });

      it("SPM-PLAY-03 the play button on a row that needs the device plays the next SID instead", async () => {
        enableLocal();
        saveStartupModeByUser("sid-player");
        const controller = fakeController();
        const playlist = [ultimateSid("one"), sidItem(psid, 1, "two")];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          currentIndex: 0,
        });
        recordNetworkStatus({ online: true, supported: true });
        recordNetworkStatus({ online: false, supported: true });

        await act(async () => {
          await result.current.handlePlay();
        });

        expect(controller.play).toHaveBeenCalledTimes(1);
        expect(vi.mocked(reportUserError)).not.toHaveBeenCalled();
      });

      it("plays a tune kept on the Ultimate on the phone when it was read before the network went", async () => {
        enableLocal();
        const controller = fakeController();
        const playlist = [ultimateSid("one"), ultimateSid("two")];
        vi.mocked(getRememberedUltimateSidBlob).mockImplementation((path: string) =>
          path.endsWith("two.sid") ? new Blob([psid()]) : null,
        );
        const { result } = renderPlaybackController(playlist, {
          isPlaying: true,
          localSidPlaybackController: controller,
          trackInstanceIdRef: { current: 1 },
          autoAdvanceGuardRef: armedGuard(1),
        });
        recordNetworkStatus({ online: true, supported: true });
        recordNetworkStatus({ online: false, supported: true });

        await act(async () => {
          await result.current.handleNext("auto", 1);
        });

        expect(controller.play).toHaveBeenCalledTimes(1);
        expect(vi.mocked(tryFetchUltimateSidBlob)).not.toHaveBeenCalled();
        expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
        vi.mocked(getRememberedUltimateSidBlob).mockReturnValue(null);
      });

      it("closes the finished tune on the phone when the playlist stops on a failed auto-advance", async () => {
        enableLocal();
        const controller = fakeController();
        const trackInstanceIdRef = { current: 0 };
        const autoAdvanceGuardRef = armedGuard(-1);
        const playlist = [sidItem(psid), ultimateSid("two")];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          trackInstanceIdRef,
          autoAdvanceGuardRef,
        });
        await act(async () => {
          await result.current.playItem(playlist[0], { playlistIndex: 0 });
        });
        expect(controller.play).toHaveBeenCalledTimes(1);
        controller.stop.mockClear();
        autoAdvanceGuardRef.current = armedGuard(trackInstanceIdRef.current).current;
        recordNetworkStatus({ online: true, supported: true });
        recordNetworkStatus({ online: false, supported: true });

        await act(async () => {
          await result.current.handleNext("auto", trackInstanceIdRef.current);
        });

        // Left open, the finished tune's watchdog re-opened it after the playlist had stopped.
        expect(controller.stop).toHaveBeenCalled();
      });
    });

    // The C64 keeps a tune playing past its songlength; the phone renders only up to it. Left open at the
    // end of the playlist, the engine went silent, called that a stall and re-opened the tune.
    it("stops the phone's engine when the playlist ends on a tune it was playing", async () => {
      enableLocal();
      const controller = fakeController();
      const trackInstanceIdRef = { current: 0 };
      const autoAdvanceGuardRef = { current: null as unknown };
      const setIsPlaying = vi.fn();
      const playlist = [sidItem(psid)];
      const { result } = renderPlaybackController(playlist, {
        localSidPlaybackController: controller,
        trackInstanceIdRef,
        autoAdvanceGuardRef,
        setIsPlaying,
      });
      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });
      controller.stop.mockClear();
      setIsPlaying.mockClear();
      autoAdvanceGuardRef.current = {
        trackInstanceId: trackInstanceIdRef.current,
        dueAtMs: 0,
        autoFired: false,
        userCancelled: false,
      };

      await act(async () => {
        await result.current.handleNext("auto", trackInstanceIdRef.current);
      });

      expect(controller.stop).toHaveBeenCalled();
      expect(setIsPlaying).toHaveBeenCalledWith(false);
    });

    // A tune played from its whole-tune pre-render has no audio past its songlength. Advancing at the
    // songlength left nothing to fade: the first tune stopped dead and the next faded in from silence.
    it("starts the next tune a crossfade and a margin before the songlength on the phone", async () => {
      enableLocal();
      localStorage.setItem("c64u_playback_crossfade_ms", "1500");
      const controller = fakeController();
      const autoAdvanceGuardRef = { current: null as { dueAtMs: number } | null };
      const playlist = [sidItem(psid), sidItem(psid, 1, "sid-2")];
      const { result } = renderPlaybackController(playlist, {
        localSidPlaybackController: controller,
        autoAdvanceGuardRef,
      } as any);
      const before = Date.now();

      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });

      const dueInMs = autoAdvanceGuardRef.current!.dueAtMs - before;
      expect(dueInMs).toBeGreaterThan(120_000 - 1500 - CROSSFADE_START_MARGIN_MS - 1000);
      expect(dueInMs).toBeLessThanOrEqual(120_000 - 1500 - CROSSFADE_START_MARGIN_MS + 1000);
    });

    it("starts the next tune the start margin before the songlength when the crossfade is off", async () => {
      enableLocal();
      const controller = fakeController();
      const autoAdvanceGuardRef = { current: null as { dueAtMs: number } | null };
      const playlist = [sidItem(psid), sidItem(psid, 1, "sid-2")];
      const { result } = renderPlaybackController(playlist, {
        localSidPlaybackController: controller,
        autoAdvanceGuardRef,
      } as any);
      const before = Date.now();

      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });

      const dueInMs = autoAdvanceGuardRef.current!.dueAtMs - before;
      expect(dueInMs).toBeGreaterThan(120_000 - CROSSFADE_START_MARGIN_MS - 1000);
      expect(dueInMs).toBeLessThanOrEqual(120_000 - CROSSFADE_START_MARGIN_MS + 1000);
    });

    it("lets the last tune play to its songlength when it was due early for a crossfade", async () => {
      enableLocal();
      localStorage.setItem("c64u_playback_crossfade_ms", "1500");
      const controller = fakeController();
      const trackInstanceIdRef = { current: 0 };
      const trackStartedAtRef = { current: null as number | null };
      const autoAdvanceGuardRef = { current: null as { dueAtMs: number; autoFired: boolean } | null };
      const setIsPlaying = vi.fn();
      const playlist = [sidItem(psid)];
      const { result } = renderPlaybackController(playlist, {
        localSidPlaybackController: controller,
        trackInstanceIdRef,
        trackStartedAtRef,
        autoAdvanceGuardRef,
        setIsPlaying,
        durationMs: 120_000,
      } as any);
      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });
      controller.stop.mockClear();
      setIsPlaying.mockClear();

      await act(async () => {
        await result.current.handleNext("auto", trackInstanceIdRef.current);
      });

      expect(controller.stop).not.toHaveBeenCalled();
      expect(setIsPlaying).not.toHaveBeenCalledWith(false);
      expect(autoAdvanceGuardRef.current!.autoFired).toBe(false);
      expect(autoAdvanceGuardRef.current!.dueAtMs).toBe(trackStartedAtRef.current! + 120_000);
    });

    // The next tune starts the start margin before the songlength. With the crossfade off the phone has to
    // play the outgoing tune on to that songlength, so it needs to know where that is.
    it("tells the phone where the outgoing tune ends when the playlist moves on by itself", async () => {
      enableLocal();
      const controller = fakeController();
      const trackInstanceIdRef = { current: 0 };
      const autoAdvanceGuardRef = { current: null as unknown };
      const playlist = [sidItem(psid), sidItem(psid, 1, "sid-2")];
      const { result } = renderPlaybackController(playlist, {
        localSidPlaybackController: controller,
        trackInstanceIdRef,
        autoAdvanceGuardRef,
        durationMs: 120_000,
      } as any);
      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });
      expect((controller.play.mock.calls[0] as unknown[])[3]).toMatchObject({
        outgoingEndsAtSeconds: undefined,
        transition: "listener-change",
      });
      autoAdvanceGuardRef.current = {
        trackInstanceId: trackInstanceIdRef.current,
        dueAtMs: 0,
        autoFired: false,
        userCancelled: false,
      };

      await act(async () => {
        await result.current.handleNext("auto", trackInstanceIdRef.current);
      });

      expect(controller.play).toHaveBeenCalledTimes(2);
      expect((controller.play.mock.calls[1] as unknown[])[3]).toMatchObject({
        outgoingEndsAtSeconds: 120,
        transition: "playlist-advance",
      });
    });

    it("ends the last tune when it comes due again after being deferred once, as when its playhead has stalled", async () => {
      enableLocal();
      localStorage.setItem("c64u_playback_crossfade_ms", "1500");
      const controller = fakeController();
      const trackInstanceIdRef = { current: 0 };
      const trackStartedAtRef = { current: null as number | null };
      const autoAdvanceGuardRef = { current: null as { dueAtMs: number; autoFired: boolean } | null };
      const setIsPlaying = vi.fn();
      const playlist = [sidItem(psid)];
      const { result } = renderPlaybackController(playlist, {
        localSidPlaybackController: controller,
        trackInstanceIdRef,
        trackStartedAtRef,
        autoAdvanceGuardRef,
        setIsPlaying,
        durationMs: 120_000,
      } as any);
      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });
      await act(async () => {
        await result.current.handleNext("auto", trackInstanceIdRef.current);
      });
      trackStartedAtRef.current = Date.now() - 30_000;
      setIsPlaying.mockClear();

      await act(async () => {
        await result.current.handleNext("auto", trackInstanceIdRef.current);
      });

      expect(setIsPlaying).toHaveBeenCalledWith(false);
    });

    it("tries a clear-BASIC-flag RSID locally when ROMs are unavailable", async () => {
      enableLocal();
      const controller = fakeController();
      const clearRsid = () => {
        const bytes = new Uint8Array(rsid());
        bytes[0x77] = 0;
        return bytes.buffer;
      };
      const playlist = [sidItem(clearRsid)];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });
      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });
      expect(controller.play).toHaveBeenCalledTimes(1);
      expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
    });

    it("falls a ROM-dependent RSID back to the C64 when its ROMs are unavailable", async () => {
      enableLocal();
      connectionStateOverride.current = "REAL_CONNECTED";
      const controller = fakeController();
      const playlist = [sidItem(rsid)];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });

      expect(controller.play).not.toHaveBeenCalled();
      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    });

    it("restarts a searched HVSC RSID here after switching from the C64 when its ROMs are stored", async () => {
      storedRomsAvailable.current = true;
      localStorage.setItem("c64u_local_engine_enabled", "1");
      localStorage.setItem("c64u_playback_engine", "c64");
      vi.spyOn(LocalSidPlaybackController, "isSupported").mockReturnValue(true);
      const controller = fakeController();
      const machineReset = vi.fn().mockResolvedValue(undefined);
      const buildHvscLocalPlayFile = vi.fn(() => ({
        name: "Giana_2.sid",
        lastModified: 0,
        arrayBuffer: vi.fn(async () => rsid()),
      }));
      vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
      const playlist = [
        createPlaylistItem({
          id: "hvsc-giana-2",
          category: "sid",
          label: "Giana_2.sid",
          path: "/MUSICIANS/G/Galway_M/Giana_2.sid",
          durationMs: 120_000,
          request: { source: "hvsc", path: "/MUSICIANS/G/Galway_M/Giana_2.sid" } as any,
        }),
      ];
      const { result } = renderPlaybackController(playlist, {
        buildHvscLocalPlayFile,
        isPlaying: true,
        localSidPlaybackController: controller,
      });

      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });
      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);

      await act(async () => {
        savePlaybackEngine("local");
      });

      await waitFor(() => expect(controller.play).toHaveBeenCalledTimes(1));
      expect(buildHvscLocalPlayFile).toHaveBeenCalledWith("/MUSICIANS/G/Galway_M/Giana_2.sid", "Giana_2.sid");
      expect(machineReset).toHaveBeenCalledTimes(1);
      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);

      await result.current.handleStop();
      expect(controller.stop).toHaveBeenCalled();
    });

    // An RSID without its required ROMs falls back to the C64; the next local tune must stop it first.
    it("stops the C64 tune when the next tune plays on this device", async () => {
      enableLocal();
      connectionStateOverride.current = "REAL_CONNECTED";
      const controller = fakeController();
      const machineReset = vi.fn().mockResolvedValue(undefined);
      vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
      const playlist = [sidItem(rsid, 1, "rsid-1"), sidItem(psid, 1, "psid-1")];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });
      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
      expect(isRemotePlaybackActive()).toBe(true);
      expect(machineReset).not.toHaveBeenCalled();

      await act(async () => {
        await result.current.playItem(playlist[1], { playlistIndex: 1 });
      });

      expect(controller.play).toHaveBeenCalledTimes(1);
      expect(machineReset).toHaveBeenCalledTimes(1);
      expect(machineReset.mock.invocationCallOrder[0]).toBeLessThan(controller.play.mock.invocationCallOrder[0]);
      expect(isRemotePlaybackActive()).toBe(false);
    });

    it("tells the user and stops the transport when the tune cannot restart on the engine just chosen", async () => {
      enableLocal();
      const controller = fakeController();
      const setIsPlaying = vi.fn();
      const setIsPaused = vi.fn();
      const setAutoAdvanceDueAtMs = vi.fn();
      const trackStartedAtRef = { current: null as number | null };
      const autoAdvanceGuardRef = { current: null as unknown };
      const playlist = [sidItem(psid)];
      const { result } = renderPlaybackController(playlist, {
        localSidPlaybackController: controller,
        isPlaying: true,
        setIsPlaying,
        setIsPaused,
        setAutoAdvanceDueAtMs,
        trackStartedAtRef,
        autoAdvanceGuardRef,
      });
      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });
      expect(controller.isActive()).toBe(true);
      expect(trackStartedAtRef.current).not.toBeNull();
      expect(autoAdvanceGuardRef.current).not.toBeNull();
      vi.mocked(executePlayPlan).mockRejectedValueOnce(new Error("The C64 could not be reached"));

      await act(async () => {
        savePlaybackEngine("c64");
      });

      await waitFor(() =>
        expect(vi.mocked(reportUserError)).toHaveBeenCalledWith(
          expect.objectContaining({ operation: "PLAYBACK_START", title: "Playback failed" }),
        ),
      );
      expect(setIsPlaying).toHaveBeenCalledWith(false);
      expect(setIsPaused).toHaveBeenCalledWith(false);
      expect(trackStartedAtRef.current).toBeNull();
      expect(autoAdvanceGuardRef.current).toBeNull();
      expect(setAutoAdvanceDueAtMs).toHaveBeenLastCalledWith(null);
      expect(vi.mocked(reportUserError)).toHaveBeenCalledTimes(1);
    });

    it("reports a connection failure once when the tune cannot restart on the C64", async () => {
      enableLocal();
      const controller = fakeController();
      const playlist = [sidItem(psid)];
      const ensurePlaybackConnection = vi.fn().mockRejectedValue(new Error("The C64 could not be reached"));
      const { result } = renderPlaybackController(playlist, {
        localSidPlaybackController: controller,
        isPlaying: true,
        ensurePlaybackConnection,
      });
      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });

      await act(async () => {
        savePlaybackEngine("c64");
      });

      await waitFor(() => expect(ensurePlaybackConnection).toHaveBeenCalled());
      await waitFor(() =>
        expect(vi.mocked(reportUserError).mock.calls.map((call) => (call[0] as { title: string }).title)).toEqual([
          "Connection failed",
        ]),
      );
    });

    it("reports a connection failure once when Play cannot reach the C64", async () => {
      localStorage.setItem("c64u_playback_engine", "c64");
      const playlist = [sidItem(psid)];
      const ensurePlaybackConnection = vi.fn().mockRejectedValue(new Error("The C64 could not be reached"));
      const { result } = renderPlaybackController(playlist, { currentIndex: 0, ensurePlaybackConnection });

      await act(async () => {
        await result.current.handlePlay();
      });

      expect(vi.mocked(reportUserError).mock.calls.map((call) => (call[0] as { title: string }).title)).toEqual([
        "Connection failed",
      ]);
    });

    // A paused tune leaves the C64 frozen; the reset that stops it has to reach a running machine.
    it("resumes a paused C64 before resetting it for a tune that plays on this device", async () => {
      enableLocal();
      const controller = fakeController();
      const machineResume = vi.fn().mockResolvedValue(undefined);
      const machineReset = vi.fn().mockResolvedValue(undefined);
      vi.mocked(getC64API).mockReturnValue({ machineResume, machineReset } as any);
      markRemotePlaybackStarted();
      const playlist = [sidItem(psid)];
      const { result } = renderPlaybackController(playlist, {
        localSidPlaybackController: controller,
        isPlaying: true,
        isPaused: true,
      });

      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });

      expect(machineResume).toHaveBeenCalledTimes(1);
      expect(machineReset).toHaveBeenCalledTimes(1);
      expect(machineResume.mock.invocationCallOrder[0]).toBeLessThan(machineReset.mock.invocationCallOrder[0]);
      expect(controller.play).toHaveBeenCalledTimes(1);
      expect(isRemotePlaybackActive()).toBe(false);
    });

    it("restores the C64's volume after stopping its tune for one that plays on this device", async () => {
      enableLocal();
      connectionStateOverride.current = "REAL_CONNECTED";
      const controller = fakeController();
      const machineReset = vi.fn().mockResolvedValue(undefined);
      vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
      const restoreVolumeOverrides = vi.fn().mockResolvedValue(undefined);
      const playlist = [sidItem(rsid, 1, "rsid-1"), sidItem(psid, 1, "psid-1")];
      const { result } = renderPlaybackController(playlist, {
        localSidPlaybackController: controller,
        restoreVolumeOverrides,
      });
      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });
      restoreVolumeOverrides.mockClear();

      await act(async () => {
        await result.current.playItem(playlist[1], { playlistIndex: 1 });
      });

      expect(restoreVolumeOverrides).toHaveBeenCalledWith("stop");
      expect(machineReset.mock.invocationCallOrder[0]).toBeLessThan(restoreVolumeOverrides.mock.invocationCallOrder[0]);
    });

    // Carrying a tune on to the phone when the C64 goes out of reach must leave the tune marked as playing
    // there, so it is reset when the device comes back instead of looping on.
    it("leaves the C64 tune to the reconnect path when the C64 is out of reach", async () => {
      enableLocal();
      connectionStateOverride.current = "OFFLINE_NO_DEMO";
      const controller = fakeController();
      const machineReset = vi.fn().mockResolvedValue(undefined);
      vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
      markRemotePlaybackStarted();
      const playlist = [sidItem(psid)];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      try {
        await act(async () => {
          await result.current.playItem(playlist[0], { playlistIndex: 0, origin: "auto" });
        });

        expect(controller.play).toHaveBeenCalledTimes(1);
        expect(machineReset).not.toHaveBeenCalled();
        expect(isRemotePlaybackActive()).toBe(true);
      } finally {
        connectionStateOverride.current = null;
      }
    });

    it("does not reset the C64 again once the stop has failed", async () => {
      enableLocal();
      connectionStateOverride.current = "REAL_CONNECTED";
      const controller = fakeController();
      const machineReset = vi.fn().mockRejectedValue(new Error("Reset timed out"));
      vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
      const playlist = [sidItem(rsid, 1, "rsid-1"), sidItem(psid, 1, "psid-1")];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });
      await act(async () => {
        await result.current.playItem(playlist[1], { playlistIndex: 1 });
      });

      expect(machineReset).toHaveBeenCalledTimes(1);
      expect(controller.play).toHaveBeenCalledTimes(1);
      expect(isRemotePlaybackActive()).toBe(false);
    });

    it("routes a non-SID item to the C64 with a notice when the local engine is selected", async () => {
      enableLocal();
      const controller = fakeController();
      const playlist = [
        createPlaylistItem({ category: "prg", request: { source: "ultimate", path: "/x.prg" } as any }),
      ];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });

      expect(controller.play).not.toHaveBeenCalled();
      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    });

    it("falls back to the C64 when the local engine is unsupported in this environment", async () => {
      localStorage.setItem("c64u_local_engine_enabled", "1");
      localStorage.setItem("c64u_playback_engine", "local");
      vi.spyOn(LocalSidPlaybackController, "isSupported").mockReturnValue(false);
      const controller = fakeController();
      const playlist = [sidItem(psid)];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      await result.current.playItem(playlist[0], { playlistIndex: 0 });

      expect(controller.play).not.toHaveBeenCalled();
      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    });

    it("uses the C64 for SIDs when the local engine is disabled (default)", async () => {
      // Flag off: byte-for-byte the C64 path.
      const controller = fakeController();
      const playlist = [sidItem(psid)];
      const { result } = renderPlaybackController(playlist, { localSidPlaybackController: controller });

      await result.current.playItem(playlist[0], { playlistIndex: 0 });

      expect(controller.play).not.toHaveBeenCalled();
      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    });

    it("Stop halts the local engine and skips the device stop for a local track", async () => {
      enableLocal();
      const controller = fakeController();
      const machineOff = vi.fn().mockResolvedValue(undefined);
      const machineReset = vi.fn().mockResolvedValue(undefined);
      vi.mocked(getC64API).mockReturnValue({ machineOff, machineReset } as any);
      const playlist = [sidItem(psid)];
      const { result } = renderPlaybackController(playlist, {
        localSidPlaybackController: controller,
        isPlaying: true,
      });

      await result.current.playItem(playlist[0], { playlistIndex: 0 });
      await result.current.handleStop();

      expect(controller.stop).toHaveBeenCalled();
      // No device stop was issued for the local track.
      expect(machineOff).not.toHaveBeenCalled();
      expect(machineReset).not.toHaveBeenCalled();
    });

    it("falls back to the C64 when the SID bytes cannot be read", async () => {
      enableLocal();
      const controller = fakeController();
      const unreadable = createPlaylistItem({
        id: "sid-bad",
        category: "sid",
        label: "broken.sid",
        path: "/HVSC/broken.sid",
        durationMs: 120_000,
        subsongCount: 1, // both set → skip metadata resolution; only routing reads the bytes
        request: {
          source: "local",
          path: "/HVSC/broken.sid",
          songNr: 0,
          file: {
            name: "broken.sid",
            lastModified: 0,
            arrayBuffer: vi.fn(async () => {
              throw new Error("read error");
            }),
          },
        } as any,
      });
      const { result } = renderPlaybackController([unreadable], { localSidPlaybackController: controller });

      await result.current.playItem(unreadable, { playlistIndex: 0 });

      // The byte read failed, so the tune played on the C64, not the local engine.
      expect(controller.play).not.toHaveBeenCalled();
      expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);
    });

    describe("pause/resume for an on-device tune", () => {
      it("pauses the local engine instead of the C64 (there is no C64 to pause)", async () => {
        enableLocal();
        const controller = fakeController();
        const machinePause = vi.fn().mockResolvedValue(undefined);
        vi.mocked(getC64API).mockReturnValue({ machinePause } as any);
        const setIsPaused = vi.fn();
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
          setIsPaused,
        });

        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        await act(async () => {
          await result.current.handlePauseResume();
        });

        expect(controller.pause).toHaveBeenCalledTimes(1);
        // The Ultimate is not involved — pausing it would be pointless and
        // would hang when no device is connected.
        expect(machinePause).not.toHaveBeenCalled();
        expect(setIsPaused).toHaveBeenCalledWith(true);
      });

      it("resumes the local engine from a paused on-device tune", async () => {
        enableLocal();
        const controller = fakeController();
        const machineResume = vi.fn().mockResolvedValue(undefined);
        vi.mocked(getC64API).mockReturnValue({ machineResume } as any);
        const setIsPaused = vi.fn();
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
          isPaused: true,
          setIsPaused,
        });

        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        await act(async () => {
          await result.current.handlePauseResume();
        });

        expect(controller.resume).toHaveBeenCalledTimes(1);
        expect(machineResume).not.toHaveBeenCalled();
        expect(setIsPaused).toHaveBeenCalledWith(false);
      });

      // A Play page mounted over a paused tune restores it without an auto-advance guard. Resume then
      // started the tune again but armed nothing, so it played on past its songlength and never moved on.
      it("arms auto-advance again when Resume finds no guard on a paused on-device tune", async () => {
        enableLocal();
        const controller = fakeController();
        const autoAdvanceGuardRef = { current: null as any };
        const setAutoAdvanceDueAtMs = vi.fn();
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
          isPaused: true,
          durationMs: 54_000,
          autoAdvanceGuardRef,
          setAutoAdvanceDueAtMs,
        });
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        autoAdvanceGuardRef.current = null;
        setAutoAdvanceDueAtMs.mockClear();

        await act(async () => {
          await result.current.handlePauseResume();
        });

        expect(controller.resume).toHaveBeenCalledTimes(1);
        expect(autoAdvanceGuardRef.current).toMatchObject({ autoFired: false, userCancelled: false });
        expect(setAutoAdvanceDueAtMs).toHaveBeenLastCalledWith(expect.any(Number));
      });

      it("arms auto-advance again when Resume finds no guard on a paused device tune", async () => {
        const machineResume = vi.fn().mockResolvedValue(undefined);
        vi.mocked(getC64API).mockReturnValue({ machineResume } as any);
        const autoAdvanceGuardRef = { current: null as any };
        const setAutoAdvanceDueAtMs = vi.fn();
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          isPlaying: true,
          isPaused: true,
          durationMs: 54_000,
          autoAdvanceGuardRef,
          setAutoAdvanceDueAtMs,
        });
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        autoAdvanceGuardRef.current = null;
        setAutoAdvanceDueAtMs.mockClear();

        await act(async () => {
          await result.current.handlePauseResume();
        });

        expect(machineResume).toHaveBeenCalled();
        expect(autoAdvanceGuardRef.current).toMatchObject({ autoFired: false, userCancelled: false });
        expect(setAutoAdvanceDueAtMs).toHaveBeenLastCalledWith(expect.any(Number));
      });

      it("still pauses the C64 for a device track", async () => {
        // Local engine off → unchanged behaviour.
        const controller = fakeController();
        const machinePause = vi.fn().mockResolvedValue(undefined);
        vi.mocked(getC64API).mockReturnValue({ machinePause } as any);
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
        });

        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        await act(async () => {
          await result.current.handlePauseResume();
        });

        expect(controller.pause).not.toHaveBeenCalled();
        expect(machinePause).toHaveBeenCalled();
      });
    });

    describe("instant mid-track engine switch (§12.5)", () => {
      it("restarts the playing tune on the C64 the moment the user picks it", async () => {
        enableLocal();
        const controller = fakeController();
        const machineReset = vi.fn().mockResolvedValue(undefined);
        vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
        });

        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        expect(controller.play).toHaveBeenCalledTimes(1);
        expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();

        await act(async () => {
          savePlaybackEngine("c64");
        });

        // The on-device tune is silenced and the same item relaunches on the C64.
        await waitFor(() => expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1));
        expect(controller.stop).toHaveBeenCalled();
        expect(controller.play).toHaveBeenCalledTimes(1); // not replayed locally
      });

      it("restarts the playing tune on the device when the user picks 'This device'", async () => {
        localStorage.setItem("c64u_local_engine_enabled", "1");
        localStorage.setItem("c64u_playback_engine", "c64");
        vi.spyOn(LocalSidPlaybackController, "isSupported").mockReturnValue(true);
        const controller = fakeController();
        const machineReset = vi.fn().mockResolvedValue(undefined);
        vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
        });

        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1);

        await act(async () => {
          savePlaybackEngine("local");
        });

        // The C64 is stopped before the tune restarts on the device.
        await waitFor(() => expect(controller.play).toHaveBeenCalledTimes(1));
        expect(machineReset).toHaveBeenCalled();
      });

      // A reset does not unpause the Ultimate. A tune paused on the C64 and then moved here left the machine
      // frozen with the tune in memory, and muted by Pause, while the phone played.
      it("resumes a paused C64 before resetting it when the paused tune moves to the device", async () => {
        localStorage.setItem("c64u_local_engine_enabled", "1");
        localStorage.setItem("c64u_playback_engine", "c64");
        vi.spyOn(LocalSidPlaybackController, "isSupported").mockReturnValue(true);
        const controller = fakeController();
        const calls: string[] = [];
        const machineResume = vi.fn(async () => void calls.push("resume"));
        const machineReset = vi.fn(async () => void calls.push("reset"));
        vi.mocked(getC64API).mockReturnValue({ machineReset, machineResume } as any);
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
          isPaused: true,
        });
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        calls.length = 0;

        await act(async () => {
          savePlaybackEngine("local");
        });

        await waitFor(() => expect(controller.play).toHaveBeenCalledTimes(1));
        expect(calls.slice(0, 2)).toEqual(["resume", "reset"]);
      });

      // A pause still waiting on the machine when the tune moved here was applied after the reset, and the C64 was
      // left frozen and muted while the phone played.
      it("lets a pause still under way finish, then resumes before the reset, when the tune moves to the device", async () => {
        localStorage.setItem("c64u_local_engine_enabled", "1");
        localStorage.setItem("c64u_playback_engine", "c64");
        vi.spyOn(LocalSidPlaybackController, "isSupported").mockReturnValue(true);
        const controller = fakeController();
        const calls: string[] = [];
        let answerPause!: () => void;
        const machinePause = vi.fn(
          () =>
            new Promise<void>((resolve) => {
              answerPause = () => {
                calls.push("pause");
                resolve();
              };
            }),
        );
        const machineResume = vi.fn(async () => void calls.push("resume"));
        const machineReset = vi.fn(async () => void calls.push("reset"));
        vi.mocked(getC64API).mockReturnValue({ machinePause, machineResume, machineReset } as any);
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
          statefulPause: true,
        });
        await result.current.playItem(playlist[0], { playlistIndex: 0 });

        let pausing!: Promise<void>;
        act(() => {
          pausing = result.current.handlePauseResume();
        });
        await waitFor(() => expect(machinePause).toHaveBeenCalled());
        await act(async () => {
          savePlaybackEngine("local");
        });
        await act(async () => {
          answerPause();
          await pausing;
        });

        await waitFor(() => expect(controller.play).toHaveBeenCalledTimes(1));
        expect(calls).toEqual(["pause", "resume", "reset"]);
      });

      it("logs a C64 that could not be stopped for the move, and still starts the tune on the device", async () => {
        localStorage.setItem("c64u_local_engine_enabled", "1");
        localStorage.setItem("c64u_playback_engine", "c64");
        vi.spyOn(LocalSidPlaybackController, "isSupported").mockReturnValue(true);
        const controller = fakeController();
        const machineReset = vi.fn().mockRejectedValue(new Error("Host unreachable"));
        vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
        });
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        vi.mocked(addErrorLog).mockClear();

        await act(async () => {
          savePlaybackEngine("local");
        });

        await waitFor(() => expect(controller.play).toHaveBeenCalledTimes(1));
        expect(addErrorLog).toHaveBeenCalledWith(
          "Stopping the C64 for a playback-engine switch failed",
          expect.objectContaining({ error: expect.stringContaining("Host unreachable") }),
        );
      });

      it("does not log a restart failure that was already reported to the listener", async () => {
        localStorage.setItem("c64u_local_engine_enabled", "1");
        localStorage.setItem("c64u_playback_engine", "c64");
        vi.spyOn(LocalSidPlaybackController, "isSupported").mockReturnValue(true);
        const controller = fakeController();
        vi.mocked(getC64API).mockReturnValue({ machineReset: vi.fn().mockResolvedValue(undefined) } as any);
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
        });
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        const reported = Object.assign(new Error("already shown"), { c64uHandled: true });
        controller.play.mockRejectedValueOnce(reported);
        vi.mocked(addErrorLog).mockClear();

        await act(async () => {
          savePlaybackEngine("local");
        });

        // The first play went to the C64; the one here is the restart, which fails.
        await waitFor(() => expect(controller.play).toHaveBeenCalledTimes(1));
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
        });
        expect(addErrorLog).not.toHaveBeenCalledWith(
          "Restarting the tune on the new playback engine failed",
          expect.anything(),
        );
      });

      it("reports a tune that could not be started on its new output", async () => {
        localStorage.setItem("c64u_local_engine_enabled", "1");
        localStorage.setItem("c64u_playback_engine", "c64");
        vi.spyOn(LocalSidPlaybackController, "isSupported").mockReturnValue(true);
        const controller = fakeController();
        vi.mocked(getC64API).mockReturnValue({ machineReset: vi.fn().mockResolvedValue(undefined) } as any);
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
        });
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        controller.play.mockRejectedValueOnce(new Error("worker gone"));
        vi.mocked(reportUserError).mockClear();

        await act(async () => {
          savePlaybackEngine("local");
        });

        await waitFor(() =>
          expect(reportUserError).toHaveBeenCalledWith(
            expect.objectContaining({
              operation: "PLAYBACK_START",
              title: "Playback failed",
              description: expect.stringContaining("worker gone"),
            }),
          ),
        );
      });

      // The Play page remounts on every tab change, and the new instance has not started the tune the
      // phone is playing. Moving it to the C64 reset the C64 and left the phone playing, so both sounded.
      it("stops the phone's tune, not the C64, when a remounted page moves it to the C64", async () => {
        enableLocal();
        const controller = fakeController();
        controller.isActive.mockReturnValue(true);
        const machineReset = vi.fn().mockResolvedValue(undefined);
        vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
        const playlist = [sidItem(psid)];
        renderPlaybackController(playlist, {
          localSidPlaybackController: controller as any,
          isPlaying: true,
          currentIndex: 0,
        });

        await act(async () => {
          savePlaybackEngine("c64");
        });

        await waitFor(() => expect(vi.mocked(executePlayPlan)).toHaveBeenCalledTimes(1));
        expect(controller.stop).toHaveBeenCalled();
        expect(machineReset).not.toHaveBeenCalled();
      });

      it("resets the C64 once when the user moves its tune to 'This device'", async () => {
        localStorage.setItem("c64u_local_engine_enabled", "1");
        localStorage.setItem("c64u_playback_engine", "c64");
        vi.spyOn(LocalSidPlaybackController, "isSupported").mockReturnValue(true);
        const controller = fakeController();
        const machineReset = vi.fn().mockResolvedValue(undefined);
        vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
        });

        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        await act(async () => {
          savePlaybackEngine("local");
        });

        await waitFor(() => expect(controller.play).toHaveBeenCalledTimes(1));
        expect(machineReset).toHaveBeenCalledTimes(1);
        expect(isRemotePlaybackActive()).toBe(false);
      });

      // The Listen-on chip reads "Here" while a tune carried on from the C64 plays on the phone, inviting this pick.
      it("keeps a tune that already plays on the device playing when the user picks 'This device'", async () => {
        localStorage.setItem("c64u_local_engine_enabled", "1");
        localStorage.setItem("c64u_playback_engine", "c64");
        vi.spyOn(LocalSidPlaybackController, "isSupported").mockReturnValue(true);
        connectionStateOverride.current = "OFFLINE_NO_DEMO";
        const controller = fakeController();
        const machineReset = vi.fn().mockResolvedValue(undefined);
        vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
        });

        try {
          await result.current.playItem(playlist[0], { playlistIndex: 0 });
          expect(controller.play).toHaveBeenCalledTimes(1);
          await act(async () => {
            savePlaybackEngine("local");
          });
          await new Promise((resolve) => setTimeout(resolve, 50));
        } finally {
          connectionStateOverride.current = null;
        }

        expect(controller.play).toHaveBeenCalledTimes(1);
        expect(controller.stop).not.toHaveBeenCalled();
        expect(machineReset).not.toHaveBeenCalled();
      });

      it("keeps a tune playing on the device when the user picks the C64 while it is out of reach", async () => {
        enableLocal();
        connectionStateOverride.current = "OFFLINE_NO_DEMO";
        const controller = fakeController();
        const machineReset = vi.fn().mockResolvedValue(undefined);
        vi.mocked(getC64API).mockReturnValue({ machineReset } as any);
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
        });

        try {
          await result.current.playItem(playlist[0], { playlistIndex: 0 });
          await act(async () => {
            savePlaybackEngine("c64");
          });
          await new Promise((resolve) => setTimeout(resolve, 50));
        } finally {
          connectionStateOverride.current = null;
        }

        expect(controller.play).toHaveBeenCalledTimes(1);
        expect(controller.stop).not.toHaveBeenCalled();
        expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
      });

      it("records engineSwitchMs for the §12.6 budget", async () => {
        resetSidRadioStats();
        enableLocal();
        const controller = fakeController();
        vi.mocked(getC64API).mockReturnValue({ machineReset: vi.fn().mockResolvedValue(undefined) } as any);
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
        });

        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        expect(getSidRadioStats().engineSwitchMs).toBeNull();

        await act(async () => {
          savePlaybackEngine("c64");
        });

        await waitFor(() => expect(getSidRadioStats().engineSwitchMs).not.toBeNull());
        expect(getSidRadioStats().engineSwitchMs).toBeGreaterThanOrEqual(0);
      });

      it("does nothing when no tune is playing — the choice applies to the next track", async () => {
        enableLocal();
        const controller = fakeController();
        const playlist = [sidItem(psid)];
        renderPlaybackController(playlist, { localSidPlaybackController: controller, isPlaying: false });

        await act(async () => {
          savePlaybackEngine("c64");
        });

        expect(controller.stop).not.toHaveBeenCalled();
        expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
      });

      it("ignores unrelated app-settings changes", async () => {
        enableLocal();
        const controller = fakeController();
        const playlist = [sidItem(psid)];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
        });

        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        vi.mocked(executePlayPlan).mockClear();

        await act(async () => {
          window.dispatchEvent(new CustomEvent("c64u-app-settings-updated", { detail: { key: "other" } }));
        });

        expect(controller.stop).not.toHaveBeenCalled();
        expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
      });

      it("leaves a non-SID track alone (nothing to move between engines)", async () => {
        enableLocal();
        const controller = fakeController();
        const playlist = [
          createPlaylistItem({ category: "prg", request: { source: "ultimate", path: "/x.prg" } as any }),
        ];
        const { result } = renderPlaybackController(playlist, {
          localSidPlaybackController: controller,
          isPlaying: true,
        });

        await result.current.playItem(playlist[0], { playlistIndex: 0 });
        vi.mocked(executePlayPlan).mockClear();

        await act(async () => {
          savePlaybackEngine("local");
        });

        expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
      });
    });

    it("resumes a paused device track before stopping it (non-local Stop path)", async () => {
      // Local engine off → a normal device track; Stop while paused must resume
      // first, then stop the machine.
      const machineResume = vi.fn().mockResolvedValue(undefined);
      const machineOff = vi.fn().mockResolvedValue(undefined);
      vi.mocked(getC64API).mockReturnValue({ machineResume, machineOff } as any);
      const playlist = [sidItem(psid)];
      const { result } = renderPlaybackController(playlist, { isPlaying: true, isPaused: true });

      await result.current.handleStop();

      expect(machineResume).toHaveBeenCalled();
    });
  });
});

describe("scrubbing a tune this page did not start", () => {
  /*
   * `localSidPlaybackRef` starts null on every fresh mount and is only filled by whoever starts a
   * tune. A page that ADOPTED an already-running session therefore had none — tab away from Play and
   * back, or the transient second instance a tab switch creates — and every seek entry point read
   * that null and returned. The scrub did nothing at all while the tune carried on playing, which is
   * indistinguishable from a broken progress bar.
   *
   * Reproduced on hardware: play a SID on the device, tab to Home, tab back to Play, tap the progress
   * bar. Before this fix the elapsed time did not move.
   */
  it("seeks through the shared controller, not the page's own reference", async () => {
    // Spy on the prototype rather than mocking the module: the shared controller IS a
    // LocalSidPlaybackController, and mocking the whole module changes what every other test in this
    // file resolves.
    const seekTo = vi.spyOn(LocalSidPlaybackController.prototype, "seekTo").mockResolvedValue(undefined);
    vi.spyOn(LocalSidPlaybackController.prototype, "positionSeconds").mockReturnValue(10);
    localStorage.setItem("c64u_playback_engine", "local");
    const playlist = [
      createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" }),
    ];
    // No `localSidPlaybackController` injected: exactly the state of a page that adopted a session.
    const { result } = renderPlaybackController(playlist, { currentIndex: 0 });

    result.current.seekToFraction(0.5, 60_000);
    await vi.waitFor(() => expect(seekTo).toHaveBeenCalled());
  });
});

// SID Radio claims its station before starting the playlist, so it has to learn when the start was dropped.
describe("startPlaylist reports whether it started", () => {
  beforeEach(() => vi.clearAllMocks());

  it("resolves false when another play start holds playback and true once it started", async () => {
    const playStartInFlightRef = { current: true };
    const playlist = [createPlaylistItem()];
    const { result } = renderPlaybackController(playlist, { playStartInFlightRef });

    await expect(result.current.startPlaylist(playlist)).resolves.toBe(false);
    expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();

    playStartInFlightRef.current = false;
    await expect(result.current.startPlaylist(playlist)).resolves.toBe(true);
  });

  it("resolves false for an empty playlist without claiming the play start or showing loading", async () => {
    const playStartInFlightRef = { current: false };
    const setIsPlaylistLoading = vi.fn();
    const { result } = renderPlaybackController([], { playStartInFlightRef, setIsPlaylistLoading });

    await expect(result.current.startPlaylist([])).resolves.toBe(false);

    expect(playStartInFlightRef.current).toBe(false);
    expect(setIsPlaylistLoading).not.toHaveBeenCalled();
    expect(vi.mocked(executePlayPlan)).not.toHaveBeenCalled();
  });
});

describe("a launch that outlasts a playlist edit", () => {
  beforeEach(() => vi.clearAllMocks());

  it("selects the launched tune where it sits after an earlier row was removed during the launch", async () => {
    let finishLaunch: () => void = () => {};
    vi.mocked(executePlayPlan).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishLaunch = resolve;
        }),
    );
    const setCurrentIndex = vi.fn();
    const playlist = [
      createPlaylistItem({ id: "first", label: "first.prg" }),
      createPlaylistItem({ id: "second", label: "second.prg" }),
      createPlaylistItem({ id: "third", label: "third.prg" }),
    ];
    const { result } = renderPlaybackController(playlist, { setCurrentIndex });

    const launch = result.current.playItem(playlist[2], { playlistIndex: 2 });
    await vi.waitFor(() => expect(vi.mocked(executePlayPlan)).toHaveBeenCalled());
    playlist.splice(0, 1);
    finishLaunch();
    await launch;

    expect(setCurrentIndex).toHaveBeenLastCalledWith(1);
  });
});

// "Remaining" subtracts the played clock from the whole playlist's length, so a seek has to move that clock
// by the distance seeked. Setting it to the position within the current tune dropped every earlier tune's
// time from it, and "Remaining" jumped up by that much.
describe("a seek keeps the time played by earlier tunes", () => {
  const seekingController = (fromSeconds: number, toSeconds: number) => {
    let position = fromSeconds;
    return {
      positionSeconds: vi.fn(() => position),
      seekBy: vi.fn(async () => {
        position = toSeconds;
      }),
      seekTo: vi.fn(async (seconds: number) => {
        position = seconds;
      }),
    };
  };

  it("moves the played clock by the distance of a relative seek", async () => {
    const now = Date.now();
    const clock = new PlaybackClock();
    clock.hydrate(250_000, now);
    const setPlayedMs = vi.fn();
    const playlist = [createPlaylistItem({ category: "sid" })];
    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      playedClockRef: { current: clock } as any,
      trackStartedAtRef: { current: now - 10_000 },
      setPlayedMs,
      localSidPlaybackController: seekingController(10, 40),
    });

    await result.current.handleSeekBy(30);

    const playedMs = setPlayedMs.mock.calls.at(-1)?.[0] as number;
    expect(playedMs).toBeGreaterThanOrEqual(280_000);
    expect(playedMs).toBeLessThan(281_000);
  });

  it("moves the played clock by the distance of a scrub while paused", async () => {
    const clock = new PlaybackClock();
    clock.hydrate(250_000, null);
    const setPlayedMs = vi.fn();
    const playlist = [createPlaylistItem({ category: "sid" })];
    const { result } = renderPlaybackController(playlist, {
      isPlaying: true,
      isPaused: true,
      elapsedMs: 10_000,
      playedClockRef: { current: clock } as any,
      trackStartedAtRef: { current: 0 },
      setPlayedMs,
      localSidPlaybackController: seekingController(10, 10),
    } as any);

    result.current.seekToFraction(0.5, 60_000);

    await vi.waitFor(() => expect(setPlayedMs).toHaveBeenCalled());
    expect(setPlayedMs).toHaveBeenLastCalledWith(270_000);
    expect(clock.current(Date.now() + 5_000)).toBe(270_000);
  });

  it.each(["relative", "scrub"])("updates the paused position immediately after a %s seek", async (method) => {
    const clock = new PlaybackClock();
    clock.hydrate(250_000, null);
    const setElapsedMs = vi.fn();
    const { result } = renderPlaybackController([createPlaylistItem({ category: "sid" })], {
      isPlaying: true,
      isPaused: true,
      elapsedMs: 10_000,
      playedClockRef: { current: clock },
      trackStartedAtRef: { current: 0 },
      setElapsedMs,
      localSidPlaybackController: seekingController(10, 30),
    } as any);

    await act(async () => {
      if (method === "relative") await result.current.handleSeekBy(20);
      else result.current.seekToFraction(0.5, 60_000);
      await vi.waitFor(() => expect(setElapsedMs).toHaveBeenLastCalledWith(30_000));
    });
    expect(clock.current(Date.now() + 5_000)).toBe(270_000);
  });

  it("subtracts a backward paused scrub from the position reached by the preceding scrub", async () => {
    const clock = new PlaybackClock();
    clock.hydrate(250_000, null);
    const options: any = {
      isPlaying: true,
      isPaused: true,
      elapsedMs: 10_000,
      playedClockRef: { current: clock },
      trackStartedAtRef: { current: 0 },
      localSidPlaybackController: seekingController(10, 10),
    };
    options.setElapsedMs = vi.fn((position: number) => {
      options.elapsedMs = position;
    });
    const { result } = renderPlaybackController([createPlaylistItem({ category: "sid" })], options);

    await act(async () => {
      result.current.seekToFraction(0.5, 60_000);
      await vi.waitFor(() => expect(options.setElapsedMs).toHaveBeenLastCalledWith(30_000));
    });
    await act(async () => {
      result.current.seekToFraction(0.2, 60_000);
      await vi.waitFor(() => expect(options.setElapsedMs).toHaveBeenLastCalledWith(12_000));
    });

    expect(clock.current(Date.now() + 5_000)).toBe(252_000);
  });

  it("logs a rejected scrub with its stack and target, then accepts another scrub", async () => {
    const failure = new Error("Audio sink seek failed");
    const controller = seekingController(10, 10);
    controller.seekTo.mockRejectedValueOnce(failure);
    const { result } = renderPlaybackController([createPlaylistItem({ category: "sid" })], {
      isPlaying: true,
      isPaused: true,
      localSidPlaybackController: controller,
    });

    await act(async () => {
      result.current.seekToFraction(0.5, 60_000);
      await vi.waitFor(() =>
        expect(addLog).toHaveBeenCalledWith(
          "warn",
          "Local SID scrub seek failed on release",
          expect.objectContaining({ error: failure.message, stack: failure.stack, toSeconds: 30 }),
        ),
      );
    });
    expect(result.current.scrubTargetMs).toBeNull();

    await act(async () => {
      result.current.seekToFraction(0.2, 60_000);
      await vi.waitFor(() => expect(controller.seekTo).toHaveBeenLastCalledWith(12));
    });
  });

  it("logs a native string rejection as text and releases the scrub", async () => {
    const controller = seekingController(10, 10);
    controller.seekTo.mockRejectedValueOnce("Native audio sink unavailable");
    const { result } = renderPlaybackController([createPlaylistItem({ category: "sid" })], {
      isPlaying: true,
      isPaused: true,
      localSidPlaybackController: controller,
    });

    await act(async () => {
      result.current.seekToFraction(0.5, 60_000);
      await vi.waitFor(() =>
        expect(addLog).toHaveBeenCalledWith(
          "warn",
          "Local SID scrub seek failed on release",
          expect.objectContaining({ error: "Native audio sink unavailable", stack: undefined, toSeconds: 30 }),
        ),
      );
    });
    expect(result.current.scrubTargetMs).toBeNull();
  });
});

describe("playback and the Listen-on choice", () => {
  /*
   * Starting a tune on the C64 also starts the Live View audio mirror, so it is audible from the
   * phone without the listener having to know that Home has a switch for it. That default stays.
   * What it must not do is overrule someone who has said otherwise — and it did: the auto-start was
   * written when the control had two options and the C64 one meant "hear it via Live View", and was
   * never revisited once a third option split those apart. On hardware, choosing the C64's own
   * speakers lasted exactly one track (or one tap, coming from Local) before the phone began
   * streaming again.
   */
  const sidItem = () =>
    createPlaylistItem({ request: { source: "ultimate", path: "/Usb0/Demos/demo.sid" }, category: "sid" });

  it("starts the mirror by default, so a tune is audible from the phone", async () => {
    vi.mocked(avMirrorSession.setAudioWanted).mockClear();
    const { result } = renderPlaybackController([sidItem()], { currentIndex: 0 });
    await result.current.handlePlay();
    expect(avMirrorSession.setAudioWanted).toHaveBeenCalledWith(true);
  });

  it("asks for the mirror even while a stop it has not yet run makes it read as live", async () => {
    // The phone's engine taking the speaker queues a stop. Judged from `audioLive`, which still read true, the
    // start was skipped, the stop then ran, and Both played on the C64 alone.
    vi.mocked(avMirrorSession.setAudioWanted).mockClear();
    (avMirrorSession as { audioLive: boolean }).audioLive = true;
    try {
      const { result } = renderPlaybackController([sidItem()], { currentIndex: 0 });
      await result.current.handlePlay();
      expect(avMirrorSession.setAudioWanted).toHaveBeenCalledWith(true);
    } finally {
      (avMirrorSession as { audioLive: boolean }).audioLive = false;
    }
  });

  it("does not ask a device that cannot stream to start the mirror", async () => {
    vi.mocked(avMirrorSession.setAudioWanted).mockClear();
    deviceInfoOverride.current = { product: "Ultimate II+L", firmware_version: "3.15" };
    try {
      const { result } = renderPlaybackController([sidItem()], { currentIndex: 0 });
      await result.current.handlePlay();
      expect(avMirrorSession.setAudioWanted).not.toHaveBeenCalled();
    } finally {
      deviceInfoOverride.current = undefined;
    }
  });

  it("leaves the mirror alone once the C64's own speakers have been chosen", async () => {
    // Without the preference check this switches the mirror straight back on, which is the defect:
    // the listener turned phone audio off and the very next track turned it back on.
    vi.mocked(avMirrorSession.setAudioWanted).mockClear();
    saveMirrorC64Audio(false);
    const { result } = renderPlaybackController([sidItem()], { currentIndex: 0 });
    await result.current.handlePlay();
    expect(avMirrorSession.setAudioWanted).not.toHaveBeenCalled();
  });
});

/*
 * `runners:run_prg` makes the firmware load the program's own `.cfg` after the app has applied its
 * settings, so an edited or declined choice is undone unless the launch avoids naming the path.
 * The controller is where the item's settings decision is known, so it is what tells the router.
 */
describe("telling the router when the firmware would reload a program's settings", () => {
  const prgItem = (overrides: Partial<PlaylistItem> = {}) =>
    createPlaylistItem({
      category: "prg",
      path: "/Usb0/Games/Game.prg",
      request: { source: "ultimate", path: "/Usb0/Games/Game.prg" },
      configCandidates: [
        {
          ref: {
            kind: "ultimate",
            fileName: "Game.cfg",
            path: "/Usb0/Games/Game.cfg",
            modifiedAt: null,
            sizeBytes: null,
          },
          strategy: "exact-name",
          distance: 0,
          confidence: "high",
        },
      ],
      ...overrides,
    });

  it("leaves the path launch alone when the app applies the file the firmware would", async () => {
    const item = prgItem({
      configOrigin: "auto-exact",
      configRef: {
        kind: "ultimate",
        fileName: "Game.cfg",
        path: "/Usb0/Games/Game.cfg",
        modifiedAt: null,
        sizeBytes: null,
      },
    });
    const { result } = renderPlaybackController([item]);

    await result.current.playItem(item, { playlistIndex: 0 });

    expect(vi.mocked(buildPlayPlan).mock.calls.at(-1)?.[1]).toBe(false);
  });

  it("asks for the upload launch when the user declined that file", async () => {
    const item = prgItem({ configOrigin: "manual-none", configRef: null });
    const { result } = renderPlaybackController([item]);

    await result.current.playItem(item, { playlistIndex: 0 });

    expect(vi.mocked(buildPlayPlan).mock.calls.at(-1)?.[1]).toBe(true);
  });
});

describe("usePlaybackController sounding tune", () => {
  beforeEach(() => {
    vi.mocked(executePlayPlan).mockReset();
    vi.mocked(executePlayPlan).mockResolvedValue(undefined as never);
  });

  const tunes = () => [createPlaylistItem({ id: "tune-a" }), createPlaylistItem({ id: "tune-b" })];

  it("clears the sounding tune when a launch begins and records the launched tune when it completes", async () => {
    const playlist = tunes();
    const { result } = renderPlaybackController(playlist, { currentIndex: 0 });
    await act(async () => {
      await result.current.playItem(playlist[0], { playlistIndex: 0 });
    });
    expect(soundingTuneNow()?.id).toBe("tune-a");

    let finish: () => void = () => undefined;
    vi.mocked(executePlayPlan).mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    let launch: Promise<void> = Promise.resolve();
    await act(async () => {
      launch = result.current.playItem(playlist[1], { playlistIndex: 1 });
      await Promise.resolve();
    });
    expect(soundingTuneNow()).toBeNull();

    await act(async () => {
      finish();
      await launch;
    });
    expect(soundingTuneNow()?.id).toBe("tune-b");
  });

  it("records the tune as it was launched, with the path the archive download resolved", async () => {
    mockArchiveClient.downloadBinary.mockResolvedValueOnce({
      fileName: "joyride",
      bytes: new Uint8Array([0x50, 0x53, 0x49, 0x44]),
      contentType: "application/octet-stream",
      url: "http://commoserve/files/joyride",
    });
    mockBuildArchivePlayPlan.mockReturnValueOnce({
      category: "sid",
      source: "local",
      path: "joyride.sid",
      file: { name: "joyride.sid", lastModified: 0, arrayBuffer: vi.fn(async () => new ArrayBuffer(4)) },
    });
    const item = createPlaylistItem({
      id: "archive-extensionless",
      category: "sid",
      label: "Joyride",
      path: "joyride",
      request: { source: "commoserve", path: "joyride" },
      sourceId: "archive-commoserve",
      archiveRef: {
        sourceId: "archive-commoserve",
        resultId: "100",
        category: 40,
        entryId: 1,
        entryPath: "joyride",
      },
    });
    const { result } = renderPlaybackController([item], {
      archiveConfigs: {
        "archive-commoserve": {
          id: "archive-commoserve",
          name: "CommoServe",
          baseUrl: "http://commoserve.files.commodore.net",
          enabled: true,
        },
      },
    });

    await act(async () => {
      await result.current.playItem(item, { playlistIndex: 0 });
    });

    expect(soundingTuneNow()?.id).toBe("archive-extensionless");
    expect(soundingTuneNow()?.path).toBe("joyride.sid");
  });

  it("clears the sounding tune when a launch is overtaken by Stop", async () => {
    const playlist = tunes();
    const { result } = renderPlaybackController(playlist, { currentIndex: 0, isPlaying: true });
    let finish: () => void = () => undefined;
    vi.mocked(executePlayPlan).mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    let launch: Promise<void> = Promise.resolve();
    await act(async () => {
      launch = result.current.playItem(playlist[0], { playlistIndex: 0 });
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.handleStop();
      finish();
      await launch;
    });

    expect(soundingTuneNow()).toBeNull();
  });

  it("clears the sounding tune on Stop", async () => {
    const playlist = tunes();
    const { result } = renderPlaybackController(playlist, { currentIndex: 0, isPlaying: true });
    await act(async () => {
      await result.current.playItem(playlist[0], { playlistIndex: 0 });
    });
    expect(soundingTuneNow()?.id).toBe("tune-a");

    await act(async () => {
      await result.current.handleStop();
    });

    expect(soundingTuneNow()).toBeNull();
  });

  it("clears the sounding tune when another machine launch takes the C64", async () => {
    const playlist = tunes();
    const { result } = renderPlaybackController(playlist, { currentIndex: 0, isPlaying: true });
    await act(async () => {
      await result.current.playItem(playlist[0], { playlistIndex: 0 });
    });

    await act(async () => {
      await publishMachineTakeover({ reason: "external-launch", label: "demo" });
    });

    expect(soundingTuneNow()).toBeNull();
  });

  it("clears the sounding tune at the start of a Next press and records the target when its launch completes", async () => {
    vi.useFakeTimers();
    try {
      const playlist = tunes();
      const { result } = renderPlaybackController(playlist, { currentIndex: 0, isPlaying: true });
      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });
      expect(soundingTuneNow()?.id).toBe("tune-a");

      let next: Promise<void> = Promise.resolve();
      act(() => {
        next = result.current.handleNext();
      });
      expect(soundingTuneNow()).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS * 4);
        await next;
      });
      expect(soundingTuneNow()?.id).toBe("tune-b");
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the sounding tune at the start of a Previous press", async () => {
    vi.useFakeTimers();
    try {
      const playlist = tunes();
      const { result } = renderPlaybackController(playlist, { currentIndex: 1, isPlaying: true });
      await act(async () => {
        await result.current.playItem(playlist[1], { playlistIndex: 1 });
      });
      expect(soundingTuneNow()?.id).toBe("tune-b");

      let previous: Promise<void> = Promise.resolve();
      act(() => {
        previous = result.current.handlePrevious();
      });
      expect(soundingTuneNow()).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS * 4);
        await previous;
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("usePlaybackController hand-over to the phone (#555)", () => {
  const carryOns: Array<() => void> = [];

  beforeEach(() => {
    carryOns.length = 0;
    vi.spyOn(remoteTuneHandover, "registerPageHandover").mockImplementation((carryOn) => {
      carryOns.push(carryOn);
      return () => undefined;
    });
    localStorage.setItem("c64u_local_engine_enabled", "1");
    localStorage.setItem("c64u_playback_engine", "c64");
    vi.spyOn(LocalSidPlaybackController, "isSupported").mockReturnValue(true);
    vi.mocked(getRememberedUltimateSidBlob).mockReturnValue(new Blob([new Uint8Array([0x50, 0x53, 0x49, 0x44])]));
    vi.mocked(executePlayPlan).mockReset();
    vi.mocked(executePlayPlan).mockResolvedValue(undefined as never);
    markRemotePlaybackStarted();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    connectionStateOverride.current = null;
    markRemotePlaybackStopped();
  });

  const ultimateSid = (id: string) =>
    createPlaylistItem({
      id,
      category: "sid",
      label: `${id}.sid`,
      path: `/USB2/${id}.sid`,
      durationMs: 180_000,
      request: { source: "ultimate", path: `/USB2/${id}.sid`, songNr: 1 },
    });

  const phoneEngine = () => {
    let active = false;
    return {
      play: vi.fn(async () => {
        active = true;
        return { romRequired: false, started: true, sampleRate: 48000, channels: 2, tuneInfo: null };
      }),
      stop: vi.fn(() => {
        active = false;
      }),
      pause: vi.fn(async () => undefined),
      resume: vi.fn(async () => undefined),
      getStats: vi.fn(() => null),
      dispose: vi.fn(),
      warmLeadIn: vi.fn(),
      supersedeWarms: vi.fn(),
      prerender: vi.fn(),
      preload: vi.fn(),
      holdSilence: vi.fn(() => () => undefined),
      positionSeconds: vi.fn(() => 0.2),
      seekBy: vi.fn(async () => undefined),
      isActive: vi.fn(() => active),
    };
  };

  const goOffline = async () => {
    connectionStateOverride.current = "OFFLINE_NO_DEMO";
    await act(async () => {
      carryOns.at(-1)?.();
      for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    });
  };

  it("#555: going offline during Next does not carry the next tune on at the previous tune's position", async () => {
    const playlist = [ultimateSid("tune-a"), ultimateSid("tune-b")];
    const engine = phoneEngine();
    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      localSidPlaybackController: engine,
      trackStartedAtRef: { current: Date.now() - 42_000 },
    });
    await act(async () => {
      await result.current.playItem(playlist[0], { playlistIndex: 0 });
    });
    vi.mocked(executePlayPlan).mockClear();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      act(() => {
        void result.current.handleNext();
      });
      expect(soundingTuneNow()).toBeNull();
      await goOffline();
    } finally {
      vi.useRealTimers();
    }

    expect(engine.play).not.toHaveBeenCalled();
    expect(executePlayPlan).not.toHaveBeenCalled();
  });

  it("#555: going offline after the tune playing on the C64 carries it on from where the C64 was", async () => {
    const playlist = [ultimateSid("tune-a"), ultimateSid("tune-b")];
    const engine = phoneEngine();
    const startedAt = Date.now() - 42_000;
    const trackStartedAtRef = { current: startedAt };
    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      localSidPlaybackController: engine,
      trackStartedAtRef,
    });
    await act(async () => {
      await result.current.playItem(playlist[0], { playlistIndex: 0 });
    });
    trackStartedAtRef.current = startedAt;
    expect(soundingTuneNow()?.id).toBe("tune-a");

    await goOffline();

    await waitFor(() => expect(engine.play).toHaveBeenCalledTimes(1));
    expect(soundingTuneNow()?.id).toBe("tune-a");
    await waitFor(() => expect(engine.seekBy).toHaveBeenCalledTimes(1));
    const [delta] = engine.seekBy.mock.calls[0] as unknown as [number];
    expect(delta).toBeGreaterThan(41);
    expect(delta).toBeLessThan(43);
  });

  it("#555: declines while a launch is in flight, whichever path started it", async () => {
    const playlist = [ultimateSid("tune-a"), ultimateSid("tune-b")];
    const engine = phoneEngine();
    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      localSidPlaybackController: engine,
      trackStartedAtRef: { current: Date.now() - 42_000 },
    });
    await act(async () => {
      await result.current.playItem(playlist[0], { playlistIndex: 0 });
    });
    vi.mocked(executePlayPlan).mockClear();
    vi.mocked(executePlayPlan).mockImplementationOnce(() => new Promise<void>(() => undefined));
    act(() => {
      void result.current.playItem(playlist[1], { playlistIndex: 1, origin: "auto" });
    });
    await act(async () => {
      for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    });
    expect(soundingTuneNow()).toBeNull();

    await goOffline();

    expect(engine.play).not.toHaveBeenCalled();
  });

  it("#555: a launch that fails before it acts keeps the previous tune on record", async () => {
    const playlist = [ultimateSid("tune-a"), ultimateSid("tune-b")];
    const ensurePlaybackConnection = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("down"));
    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      ensurePlaybackConnection,
    });
    await act(async () => {
      await result.current.playItem(playlist[0], { playlistIndex: 0 });
    });
    expect(soundingTuneNow()?.id).toBe("tune-a");

    await act(async () => {
      await result.current.playItem(playlist[1], { playlistIndex: 1 }).catch(() => undefined);
    });

    expect(soundingTuneNow()?.id).toBe("tune-a");
  });

  it("#555: a launch that a later skip has already moved past is not recorded", async () => {
    vi.useFakeTimers();
    try {
      const playlist = [ultimateSid("tune-a"), ultimateSid("tune-b"), ultimateSid("tune-c")];
      const { result } = renderPlaybackController(playlist, { currentIndex: 0, isPlaying: true });
      await act(async () => {
        await result.current.playItem(playlist[0], { playlistIndex: 0 });
      });
      let finishB: () => void = () => undefined;
      vi.mocked(executePlayPlan).mockImplementationOnce(() => new Promise<void>((resolve) => (finishB = resolve)));
      act(() => {
        void result.current.handleNext();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS * 2);
      });
      act(() => {
        void result.current.handleNext();
      });

      await act(async () => {
        finishB();
        for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
      });
      expect(soundingTuneNow()?.id ?? "none").toBe("none");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(USER_TRANSPORT_COALESCE_MS * 4);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("#555: a launch that fails after the phone tune was silenced no longer records that tune", async () => {
    const playlist = [ultimateSid("tune-a"), ultimateSid("tune-b")];
    const engine = phoneEngine();
    const ensurePlaybackConnection = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("down"));
    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      localSidPlaybackController: engine,
      ensurePlaybackConnection,
    });
    await act(async () => {
      await result.current.playItem(playlist[0], { playlistIndex: 0 });
    });
    await engine.play();
    expect(soundingTuneNow()?.id).toBe("tune-a");

    await act(async () => {
      await result.current.playItem(playlist[1], { playlistIndex: 1 }).catch(() => undefined);
    });

    expect(engine.stop).toHaveBeenCalled();
    expect(soundingTuneNow()).toBeNull();
  });

  it("#555: a launch that fails while the phone is not sounding keeps the tune playing on the C64 on record", async () => {
    const playlist = [ultimateSid("tune-a"), ultimateSid("tune-b")];
    const engine = phoneEngine();
    const ensurePlaybackConnection = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("down"));
    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      localSidPlaybackController: engine,
      ensurePlaybackConnection,
    });
    await act(async () => {
      await result.current.playItem(playlist[0], { playlistIndex: 0 });
    });

    await act(async () => {
      await result.current.playItem(playlist[1], { playlistIndex: 1 }).catch(() => undefined);
    });

    expect(soundingTuneNow()?.id).toBe("tune-a");
  });

  it("#555: a tune that ends on the phone is no longer on record", async () => {
    const playlist = [ultimateSid("tune-a")];
    const engine = phoneEngine();
    const startedAt = Date.now() - 47_317;
    const trackStartedAtRef = { current: startedAt };
    const autoAdvanceGuardRef = { current: null as unknown };
    const { result } = renderPlaybackController(playlist, {
      currentIndex: 0,
      isPlaying: true,
      localSidPlaybackController: engine,
      trackStartedAtRef,
      autoAdvanceGuardRef,
    });
    await act(async () => {
      await result.current.playItem(playlist[0], { playlistIndex: 0 });
    });
    trackStartedAtRef.current = startedAt;
    await goOffline();
    await waitFor(() => expect(engine.play).toHaveBeenCalledTimes(1));
    expect(soundingTuneNow()?.id).toBe("tune-a");

    autoAdvanceGuardRef.current = { trackInstanceId: 1, dueAtMs: 0, autoFired: false, userCancelled: false };

    await act(async () => {
      await result.current.handleNext("auto");
    });

    expect(soundingTuneNow()).toBeNull();
    expect(engine.stop).toHaveBeenCalled();
  });
});
