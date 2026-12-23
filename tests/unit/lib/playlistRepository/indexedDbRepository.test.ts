import { beforeEach, describe, expect, it, vi } from "vitest";
import { getIndexedDbPlaylistDataRepository } from "@/lib/playlistRepository";
import {
  collectOrphanTracksForTests,
  resetIndexedDbPlaylistRepositoryForTests,
} from "@/lib/playlistRepository/indexedDbRepository";
import type { PlaylistItemRecord, TrackRecord } from "@/lib/playlistRepository";
import { addLog } from "@/lib/logging";

vi.mock("@/lib/logging", () => ({
  addLog: vi.fn(),
}));

const INDEXEDDB_RECOVERY_STORAGE_KEY = "c64u_playlist_repo:indexeddb:recovery";

type FakeIndexedDbOptions = {
  failOpen?: boolean;
  failGet?: boolean;
  failItemGet?: boolean;
  failPut?: boolean;
  failGetWithoutError?: boolean;
  failPutWithoutError?: boolean;
  abortCommit?: boolean;
  abortDeleteCommit?: boolean;
  abortCommitWithoutError?: boolean;
  failDelete?: boolean;
  failDeleteWithoutError?: boolean;
  bubbleRequestErrors?: boolean;
  commitDespiteFailedRequest?: boolean;
  preExistingStore?: boolean;
  initialPersistedState?: unknown;
};

const createFakeIndexedDb = (options: FakeIndexedDbOptions = {}) => {
  const stores = new Map<string, Map<string, unknown>>();
  if (options.preExistingStore) {
    stores.set("state", new Map());
  }
  let upgraded = false;
  const getBursts = { sinceLastCallback: 0, largest: 0 };

  const objectStoreNames = {
    contains: (name: string) => stores.has(name),
  };

  const ensureStore = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name)!;
  };

  const db = {
    objectStoreNames,
    createObjectStore: (name: string) => {
      ensureStore(name);
      return {};
    },
    transaction: (storeName: string) => {
      const tx: Record<string, unknown> = { error: null };
      let pendingRequests = 0;
      let failedRequest: Record<string, unknown> | null = null;
      let deletes = 0;
      const finishTransaction = () => {
        if (failedRequest && options.commitDespiteFailedRequest) {
          (tx.oncomplete as (() => void) | undefined)?.();
          return;
        }
        if (failedRequest) {
          tx.error = failedRequest.error;
          (tx.onabort as (() => void) | undefined)?.();
          return;
        }
        if (options.abortCommit || (options.abortDeleteCommit && deletes > 0)) {
          tx.error = options.abortCommitWithoutError ? null : new Error("fake commit quota exceeded");
          (tx.onabort as (() => void) | undefined)?.();
          return;
        }
        (tx.oncomplete as (() => void) | undefined)?.();
      };
      const runRequest = (request: Record<string, unknown>, settle: () => boolean) => {
        pendingRequests += 1;
        queueMicrotask(() => {
          getBursts.sinceLastCallback = 0;
          if (!settle()) {
            failedRequest = request;
            if (options.bubbleRequestErrors) (tx.onerror as (() => void) | undefined)?.();
          }
          pendingRequests -= 1;
          if (pendingRequests === 0) queueMicrotask(finishTransaction);
        });
        return request;
      };
      tx.objectStore = () => ({
        get: (key: string) => {
          getBursts.sinceLastCallback += 1;
          getBursts.largest = Math.max(getBursts.largest, getBursts.sinceLastCallback);
          const request: Record<string, unknown> = {};
          return runRequest(request, () => {
            if (options.failGet || (options.failItemGet && key.startsWith("playlist-item:"))) {
              request.error = options.failGetWithoutError ? null : new Error("fake get failure");
              (request.onerror as (() => void) | undefined)?.();
              return false;
            }
            request.result = ensureStore(storeName).get(key);
            (request.onsuccess as (() => void) | undefined)?.();
            return true;
          });
        },
        put: (value: unknown, key: string) => {
          const request: Record<string, unknown> = {};
          return runRequest(request, () => {
            if (options.failPut) {
              request.error = options.failPutWithoutError ? null : new Error("fake put failure");
              (request.onerror as (() => void) | undefined)?.();
              return false;
            }
            ensureStore(storeName).set(key, value);
            request.result = key;
            (request.onsuccess as (() => void) | undefined)?.();
            return true;
          });
        },
        delete: (key: string) => {
          deletes += 1;
          const request: Record<string, unknown> = {};
          return runRequest(request, () => {
            if (options.failDelete) {
              request.error = options.failDeleteWithoutError ? null : new Error("fake delete failure");
              (request.onerror as (() => void) | undefined)?.();
              return false;
            }
            ensureStore(storeName).delete(key);
            (request.onsuccess as (() => void) | undefined)?.();
            return true;
          });
        },
        getAllKeys: () => {
          const request: Record<string, unknown> = {};
          return runRequest(request, () => {
            if (options.failGet) {
              request.error = options.failGetWithoutError ? null : new Error("fake getAllKeys failure");
              (request.onerror as (() => void) | undefined)?.();
              return false;
            }
            request.result = [...ensureStore(storeName).keys()];
            (request.onsuccess as (() => void) | undefined)?.();
            return true;
          });
        },
      });
      return tx;
    },
    close: () => {},
  };

  return {
    open: () => {
      const request: Record<string, unknown> = {};
      queueMicrotask(() => {
        if (options.failOpen) {
          request.error = new Error("fake open failure");
          (request.onerror as (() => void) | undefined)?.();
          return;
        }
        request.result = db;
        if (!upgraded) {
          upgraded = true;
          (request.onupgradeneeded as (() => void) | undefined)?.();
          if (options.initialPersistedState !== undefined) {
            ensureStore("state").set("playlist-repository-state", options.initialPersistedState);
          }
        }
        (request.onsuccess as (() => void) | undefined)?.();
      });
      return request;
    },
    __stores: stores,
    __getBursts: getBursts,
  } as IDBFactory;
};

const buildTrack = (overrides: Partial<TrackRecord> = {}): TrackRecord => ({
  trackId: overrides.trackId ?? "track-1",
  sourceKind: overrides.sourceKind ?? "local",
  sourceLocator: overrides.sourceLocator ?? "/music/a.sid",
  category: overrides.category ?? "song",
  title: overrides.title ?? "A",
  author: overrides.author ?? null,
  released: overrides.released ?? null,
  path: overrides.path ?? "/music/a.sid",
  sizeBytes: overrides.sizeBytes ?? null,
  modifiedAt: overrides.modifiedAt ?? null,
  defaultDurationMs: overrides.defaultDurationMs ?? 1000,
  subsongCount: overrides.subsongCount ?? 1,
  createdAt: overrides.createdAt ?? "2026-02-12T00:00:00.000Z",
  updatedAt: overrides.updatedAt ?? "2026-02-12T00:00:00.000Z",
});

const buildItem = (playlistItemId: string, trackId: string, sortKey: string): PlaylistItemRecord => ({
  playlistItemId,
  playlistId: "playlist-default",
  trackId,
  songNr: 1,
  sortKey,
  durationOverrideMs: null,
  status: "ready",
  unavailableReason: null,
  addedAt: "2026-02-12T00:00:00.000Z",
});

describe("indexedDB playlist repository", () => {
  beforeEach(() => {
    resetIndexedDbPlaylistRepositoryForTests();
    vi.restoreAllMocks();
    vi.mocked(addLog).mockReset();
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb(),
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: {
        storage: {
          persist: vi.fn().mockResolvedValue(true),
        },
      },
      configurable: true,
      writable: true,
    });
  });

  it("persists tracks and supports query sorting and category filtering", async () => {
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: true,
    });

    await repository.upsertTracks([
      buildTrack({
        trackId: "track-a",
        title: "Alpha",
        path: "/a.sid",
        sourceLocator: "/a.sid",
        category: "song",
      }),
      buildTrack({
        trackId: "track-b",
        title: "Beta",
        path: "/b.prg",
        sourceLocator: "/b.prg",
        category: "program",
      }),
      buildTrack({
        trackId: "track-c",
        title: "Gamma",
        path: "/c.sid",
        sourceLocator: "/c.sid",
        category: "song",
      }),
    ]);

    await repository.replacePlaylistItems("playlist-default", [
      buildItem("item-2", "track-b", "0002"),
      buildItem("item-1", "track-a", "0001"),
      buildItem("item-3", "track-c", "0003"),
    ]);

    const titleSorted = await repository.queryPlaylist({
      playlistId: "playlist-default",
      query: "a",
      limit: 10,
      offset: 0,
      sort: "title",
    });
    expect(titleSorted.totalMatchCount).toBe(3);

    const pathSortedSongs = await repository.queryPlaylist({
      playlistId: "playlist-default",
      categoryFilter: ["song"],
      limit: 10,
      offset: 0,
      sort: "path",
    });
    expect(pathSortedSongs.rows.map((row) => row.playlistItem.playlistItemId)).toEqual(["item-1", "item-3"]);

    const tracks = await repository.getTracksByIds(["track-a", "track-b", "missing"]);
    expect(tracks.has("track-a")).toBe(true);
    expect(tracks.has("missing")).toBe(false);
  });

  it("matches source kind terms in repository text queries", async () => {
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });

    await repository.upsertTracks([
      buildTrack({
        trackId: "track-hvsc",
        title: "One.sid",
        path: "/MUSICIANS/Test/One.sid",
        sourceLocator: "/MUSICIANS/Test/One.sid",
        sourceKind: "hvsc",
        category: "song",
      }),
      buildTrack({
        trackId: "track-local",
        title: "Local.sid",
        path: "/Music/Local.sid",
        sourceLocator: "/Music/Local.sid",
        sourceKind: "local",
        category: "song",
      }),
    ]);

    await repository.replacePlaylistItems("playlist-default", [
      buildItem("item-hvsc", "track-hvsc", "0001"),
      buildItem("item-local", "track-local", "0002"),
    ]);

    const page = await repository.queryPlaylist({
      playlistId: "playlist-default",
      query: "hvsc",
      limit: 10,
      offset: 0,
      sort: "playlist-position",
    });

    expect(page.totalMatchCount).toBe(1);
    expect(page.rows.map((row) => row.playlistItem.playlistItemId)).toEqual(["item-hvsc"]);
  });

  it("queries playlists persisted through the atomic snapshot path", async () => {
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });

    await repository.replacePlaylistSnapshot?.("playlist-default", {
      tracks: [
        buildTrack({
          trackId: "track-a",
          title: "Alpha Tune",
          path: "/MUSICIANS/A/Alpha.sid",
          sourceLocator: "/MUSICIANS/A/Alpha.sid",
          sourceKind: "hvsc",
          category: "song",
        }),
        buildTrack({
          trackId: "track-b",
          title: "Beta Demo",
          path: "/DEMOS/B/Beta.sid",
          sourceLocator: "/DEMOS/B/Beta.sid",
          sourceKind: "hvsc",
          category: "song",
        }),
      ],
      playlistItems: [buildItem("item-a", "track-a", "0001"), buildItem("item-b", "track-b", "0002")],
    });

    const page = await repository.queryPlaylist({
      playlistId: "playlist-default",
      query: "beta",
      limit: 10,
      offset: 0,
      sort: "playlist-position",
    });

    expect(page.totalMatchCount).toBe(1);
    expect(page.rows.map((row) => row.playlistItem.playlistItemId)).toEqual(["item-b"]);
  });

  it("deletes stale playlist-item records for items removed by a later replacePlaylistSnapshot, but keeps track records (HARD9-034)", async () => {
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    const stateStore = (globalThis.indexedDB as IDBFactory & { __stores: Map<string, Map<string, unknown>> }).__stores;

    await repository.replacePlaylistSnapshot?.("playlist-default", {
      tracks: [buildTrack({ trackId: "track-a" }), buildTrack({ trackId: "track-b" })],
      playlistItems: [buildItem("item-a", "track-a", "0001"), buildItem("item-b", "track-b", "0002")],
    });

    const storeAfterFirst = stateStore.get("state");
    expect(storeAfterFirst?.has("playlist-item:playlist-default:item-a")).toBe(true);
    expect(storeAfterFirst?.has("playlist-item:playlist-default:item-b")).toBe(true);

    // Second replace drops item-a entirely.
    await repository.replacePlaylistSnapshot?.("playlist-default", {
      tracks: [buildTrack({ trackId: "track-b" })],
      playlistItems: [buildItem("item-b", "track-b", "0001")],
    });

    const storeAfterSecond = stateStore.get("state");
    expect(storeAfterSecond?.has("playlist-item:playlist-default:item-a")).toBe(false);
    expect(storeAfterSecond?.has("playlist-item:playlist-default:item-b")).toBe(true);
    // Track records are never deleted by a replace - only playlist-item keys.
    // (Orphaned tracks are reclaimed later by the debounced GC; see below.)
    expect(storeAfterSecond?.has("track:track-a")).toBe(true);
    expect(storeAfterSecond?.has("track:track-b")).toBe(true);
  });

  it("warns when deleting stale playlist-item records aborts at commit even though every delete succeeded", async () => {
    const fakeOptions: FakeIndexedDbOptions = {};
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb(fakeOptions),
      configurable: true,
      writable: true,
    });
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    await repository.replacePlaylistSnapshot?.("playlist-default", {
      tracks: [buildTrack({ trackId: "track-a" }), buildTrack({ trackId: "track-b" })],
      playlistItems: [buildItem("item-a", "track-a", "0001"), buildItem("item-b", "track-b", "0002")],
    });

    fakeOptions.abortDeleteCommit = true;
    await repository.replacePlaylistSnapshot?.("playlist-default", {
      tracks: [buildTrack({ trackId: "track-b" })],
      playlistItems: [buildItem("item-b", "track-b", "0001")],
    });

    expect(vi.mocked(addLog)).toHaveBeenCalledWith(
      "warn",
      "Failed to delete stale playlist-item records from IndexedDB",
      expect.objectContaining({ playlistId: "playlist-default", staleCount: 1 }),
    );
  });

  it("garbage-collects orphaned track records while preserving cross-playlist shared tracks (HARD10-009)", async () => {
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    const stateStore = (globalThis.indexedDB as IDBFactory & { __stores: Map<string, Map<string, unknown>> }).__stores;

    // playlist-a references a shared track and an a-only track; playlist-b
    // references only the shared track.
    await repository.replacePlaylistSnapshot?.("playlist-a", {
      tracks: [buildTrack({ trackId: "track-shared" }), buildTrack({ trackId: "track-a-only" })],
      playlistItems: [
        buildItem("item-shared-a", "track-shared", "0001"),
        buildItem("item-a-only", "track-a-only", "0002"),
      ],
    });
    await repository.replacePlaylistSnapshot?.("playlist-b", {
      tracks: [buildTrack({ trackId: "track-shared" })],
      playlistItems: [buildItem("item-shared-b", "track-shared", "0001")],
    });

    // Nothing is orphaned yet: every track is still referenced by some item.
    expect(await collectOrphanTracksForTests()).toBe(0);
    expect(stateStore.get("state")?.has("track:track-shared")).toBe(true);
    expect(stateStore.get("state")?.has("track:track-a-only")).toBe(true);

    // Drop track-a-only's item from playlist-a. track-a-only is now orphaned;
    // track-shared is still used by BOTH playlists.
    await repository.replacePlaylistSnapshot?.("playlist-a", {
      tracks: [buildTrack({ trackId: "track-shared" })],
      playlistItems: [buildItem("item-shared-a", "track-shared", "0001")],
    });

    expect(await collectOrphanTracksForTests()).toBe(1);
    expect(stateStore.get("state")?.has("track:track-a-only")).toBe(false);
    // Shared track survives because playlist-b still references it - this is the
    // exact case that made per-playlist cleanup unsafe (HARD9-034).
    expect(stateStore.get("state")?.has("track:track-shared")).toBe(true);

    // Remove the shared track from both playlists; now it is truly orphaned.
    await repository.replacePlaylistSnapshot?.("playlist-a", { tracks: [], playlistItems: [] });
    await repository.replacePlaylistSnapshot?.("playlist-b", { tracks: [], playlistItems: [] });
    expect(await collectOrphanTracksForTests()).toBe(1);
    expect(stateStore.get("state")?.has("track:track-shared")).toBe(false);
  });

  it("reads the playlist items of the orphan sweep in bounded batches instead of one request per item at once", async () => {
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    const fake = globalThis.indexedDB as IDBFactory & { __getBursts: { sinceLastCallback: number; largest: number } };
    const itemCount = 450;
    await repository.replacePlaylistSnapshot?.("playlist-large", {
      tracks: [buildTrack({ trackId: "track-used" }), buildTrack({ trackId: "track-unused" })],
      playlistItems: Array.from({ length: itemCount }, (_, index) =>
        buildItem(`item-${index}`, "track-used", String(index).padStart(6, "0")),
      ),
    });
    fake.__getBursts.largest = 0;

    expect(await collectOrphanTracksForTests()).toBe(1);

    expect(fake.__getBursts.largest).toBeGreaterThan(0);
    expect(fake.__getBursts.largest).toBeLessThanOrEqual(100);
  });

  it("keeps every track and logs a warning when a playlist item cannot be read during the orphan sweep", async () => {
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    const stateStore = (globalThis.indexedDB as IDBFactory & { __stores: Map<string, Map<string, unknown>> }).__stores;
    await repository.replacePlaylistSnapshot?.("playlist-a", {
      tracks: [buildTrack({ trackId: "track-a" }), buildTrack({ trackId: "track-unused" })],
      playlistItems: [buildItem("item-a", "track-a", "0001")],
    });
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb({ failItemGet: true }),
      configurable: true,
      writable: true,
    });
    const failingStore = (globalThis.indexedDB as IDBFactory & { __stores: Map<string, Map<string, unknown>> })
      .__stores;
    failingStore.set("state", stateStore.get("state")!);

    expect(await collectOrphanTracksForTests()).toBe(0);

    expect(failingStore.get("state")?.has("track:track-unused")).toBe(true);
    expect(addLog).toHaveBeenCalledWith("warn", expect.any(String), expect.anything());
  });

  it("deletes stale playlist-item records for items removed by a later replacePlaylistItems", async () => {
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    const stateStore = (globalThis.indexedDB as IDBFactory & { __stores: Map<string, Map<string, unknown>> }).__stores;

    await repository.upsertTracks([buildTrack({ trackId: "track-a" }), buildTrack({ trackId: "track-b" })]);
    await repository.replacePlaylistItems("playlist-default", [
      buildItem("item-a", "track-a", "0001"),
      buildItem("item-b", "track-b", "0002"),
    ]);

    await repository.replacePlaylistItems("playlist-default", [buildItem("item-b", "track-b", "0001")]);

    const store = stateStore.get("state");
    expect(store?.has("playlist-item:playlist-default:item-a")).toBe(false);
    expect(store?.has("playlist-item:playlist-default:item-b")).toBe(true);
  });

  it("rebuilds a missing persisted query index from stored playlist rows", async () => {
    const factory = createFakeIndexedDb();
    Object.defineProperty(globalThis, "indexedDB", {
      value: factory,
      configurable: true,
      writable: true,
    });

    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });

    await repository.upsertTracks([
      buildTrack({
        trackId: "track-a",
        title: "Alpha Tune",
        path: "/MUSICIANS/A/Alpha.sid",
        sourceLocator: "/MUSICIANS/A/Alpha.sid",
        sourceKind: "hvsc",
        category: "song",
      }),
    ]);
    await repository.replacePlaylistItems("playlist-default", [buildItem("item-a", "track-a", "0001")]);

    const stateStore = (factory as IDBFactory & { __stores: Map<string, Map<string, unknown>> }).__stores.get("state");
    stateStore?.delete("playlist-query-index:playlist-default");

    const page = await repository.queryPlaylist({
      playlistId: "playlist-default",
      query: "alpha",
      limit: 10,
      offset: 0,
      sort: "playlist-position",
    });

    expect(page.totalMatchCount).toBe(1);
    expect(page.rows.map((row) => row.playlistItem.playlistItemId)).toEqual(["item-a"]);
    expect(stateStore?.has("playlist-query-index:playlist-default")).toBe(true);
  });

  it("creates random sessions, advances cursor, and wraps around", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1730000000000);
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });

    const created = await repository.createSession("playlist-default", ["item-1", "item-2", "item-3"]);
    expect(created.order).toHaveLength(3);

    const first = await repository.next("playlist-default");
    const second = await repository.next("playlist-default");
    const third = await repository.next("playlist-default");
    const fourth = await repository.next("playlist-default");

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(third).not.toBeNull();
    expect(fourth).toBe(first);

    const saved = await repository.getRandomSession("playlist-default");
    expect(saved?.order).toEqual(created.order);

    await repository.saveRandomSession({
      playlistId: "playlist-default",
      seed: 1,
      cursor: 0,
      order: ["item-9"],
    });
    expect((await repository.getRandomSession("playlist-default"))?.order).toEqual(["item-9"]);

    await repository.saveRandomSession({
      playlistId: "playlist-empty",
      seed: 2,
      cursor: 0,
      order: [],
    });
    expect(await repository.next("playlist-empty")).toBeNull();

    await repository.saveRandomSession({
      playlistId: "playlist-out-of-range",
      seed: 3,
      cursor: 9,
      order: ["item-x"],
    });
    expect(await repository.next("playlist-out-of-range")).toBeNull();
    expect(await repository.next("playlist-missing")).toBeNull();

    const seeded = await repository.createSession("playlist-seeded", ["a", "b", "c"], 777);
    expect(seeded.seed).toBe(777);
  });

  it("falls back to default state when IndexedDB read fails", async () => {
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb({ failGet: true }),
      configurable: true,
      writable: true,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    const result = await repository.queryPlaylist({
      playlistId: "playlist-default",
      limit: 10,
      offset: 0,
    });

    expect(result.rows).toEqual([]);
    expect(result.totalMatchCount).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "Failed to load playlist repository state from IndexedDB",
      expect.objectContaining({ error: expect.any(Error) }),
    );
  });

  it("propagates IndexedDB open failures", async () => {
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb({ failOpen: true }),
      configurable: true,
      writable: true,
    });

    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    await expect(
      repository.queryPlaylist({
        playlistId: "playlist-default",
        limit: 10,
        offset: 0,
      }),
    ).rejects.toThrow("fake open failure");
  });

  it("falls back to default state for incompatible persisted schema version", async () => {
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb({
        initialPersistedState: {
          version: 999,
          tracks: { stale: {} },
        },
      }),
      configurable: true,
      writable: true,
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    const rows = await repository.queryPlaylist({
      playlistId: "playlist-default",
      limit: 10,
      offset: 0,
    });

    expect(rows.totalMatchCount).toBe(0);
    expect(await repository.getSession("playlist-default")).toBeNull();
    expect(await repository.getPlaylistItems("playlist-default")).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "Incompatible playlist repository schema in IndexedDB. Resetting repository state.",
      expect.objectContaining({ expectedVersion: 3, foundVersion: 999 }),
    );
    expect(localStorage.getItem(INDEXEDDB_RECOVERY_STORAGE_KEY)).toContain("incompatible-schema");
  });

  it("routes schema-load failures through addLog without raw console warnings", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const factory = createFakeIndexedDb({ failGet: true, preExistingStore: true });
    factory.__stores.get("state")?.set("meta:schema", { version: 3 });
    Object.defineProperty(globalThis, "indexedDB", {
      value: factory,
      configurable: true,
      writable: true,
    });

    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    const result = await repository.queryPlaylist({
      playlistId: "playlist-default",
      limit: 10,
      offset: 0,
    });

    expect(result.totalMatchCount).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "Failed to load playlist repository state from IndexedDB",
      expect.objectContaining({ error: expect.any(Error) }),
    );
  });

  it("routes incompatible null-version schema resets through addLog without raw console warnings", async () => {
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb({
        initialPersistedState: "invalid-legacy-payload",
      }),
      configurable: true,
      writable: true,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    const rows = await repository.queryPlaylist({
      playlistId: "playlist-default",
      limit: 10,
      offset: 0,
    });

    expect(rows.totalMatchCount).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "Incompatible playlist repository schema in IndexedDB. Resetting repository state.",
      expect.objectContaining({ expectedVersion: 3, foundVersion: null }),
    );
  });

  it("propagates write failures from IndexedDB", async () => {
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb({ failPut: true }),
      configurable: true,
      writable: true,
    });

    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });

    await expect(repository.upsertTracks([buildTrack()])).rejects.toThrow("fake put failure");
  });

  it("retries initialization on the next call after a failed initialization instead of failing until relaunch", async () => {
    const fakeOptions: FakeIndexedDbOptions = { failPut: true };
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb(fakeOptions),
      configurable: true,
      writable: true,
    });
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });

    await expect(repository.upsertTracks([buildTrack()])).rejects.toThrow("fake put failure");

    fakeOptions.failPut = false;
    await expect(repository.upsertTracks([buildTrack({ trackId: "track-after-recovery" })])).resolves.toBeUndefined();
    expect((await repository.getTracksByIds(["track-after-recovery"])).has("track-after-recovery")).toBe(true);
  });

  it("rejects a write whose transaction aborts at commit even though every put succeeded", async () => {
    const fakeOptions: FakeIndexedDbOptions = {};
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb(fakeOptions),
      configurable: true,
      writable: true,
    });
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    await repository.getSession("playlist-default");

    fakeOptions.abortCommit = true;
    await expect(
      repository.saveSession({
        playlistId: "playlist-default",
        currentPlaylistItemId: null,
        isPlaying: false,
        isPaused: false,
        elapsedMs: 0,
        playedMs: 0,
        shuffleEnabled: false,
        repeatEnabled: false,
        randomSeed: null,
        randomCursor: null,
        activeQuery: "",
        updatedAt: "2026-02-12T00:00:00.000Z",
      }),
    ).rejects.toThrow("fake commit quota exceeded");
  });

  it("normalizes partial persisted state fields to defaults", async () => {
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb({
        initialPersistedState: {
          version: 1,
          tracks: null,
          playlistItemsByPlaylistId: null,
          sessionsByPlaylistId: null,
          randomSessionsByPlaylistId: null,
        },
      }),
      configurable: true,
      writable: true,
    });

    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });

    expect(await repository.getPlaylistItems("playlist-default")).toEqual([]);
    expect(await repository.getSession("playlist-default")).toBeNull();
    expect(await repository.getRandomSession("playlist-default")).toBeNull();
    const tracks = await repository.getTracksByIds(["missing"]);
    expect(tracks.size).toBe(0);
  });

  it("excludes tracks without matching category when category filter is provided", async () => {
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });

    const uncategorizedTrack: TrackRecord = {
      ...buildTrack({
        trackId: "track-uncategorized",
        title: "No Category",
        path: "/uncat.sid",
        sourceLocator: "/uncat.sid",
      }),
      category: null,
    };
    await repository.upsertTracks([uncategorizedTrack]);
    await repository.replacePlaylistItems("playlist-default", [
      buildItem("item-uncategorized", "track-uncategorized", "0001"),
    ]);

    const result = await repository.queryPlaylist({
      playlistId: "playlist-default",
      categoryFilter: ["song"],
      limit: 10,
      offset: 0,
    });

    expect(result.totalMatchCount).toBe(0);
    expect(result.rows).toEqual([]);
  });

  it("persists and retrieves playlist sessions and default-sorted playlist items", async () => {
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });

    await repository.upsertTracks([
      buildTrack({
        trackId: "track-2",
        title: "Two",
        path: "/b.sid",
        sourceLocator: "/b.sid",
      }),
      buildTrack({
        trackId: "track-1",
        title: "One",
        path: "/a.sid",
        sourceLocator: "/a.sid",
      }),
    ]);

    await repository.replacePlaylistItems("playlist-default", [
      buildItem("item-2", "track-2", "0002"),
      buildItem("item-1", "track-1", "0001"),
    ]);

    const items = await repository.getPlaylistItems("playlist-default");
    expect(items.map((item) => item.playlistItemId)).toEqual(["item-1", "item-2"]);

    await repository.saveSession({
      playlistId: "playlist-default",
      currentPlaylistItemId: "item-1",
      isPlaying: true,
      isPaused: false,
      elapsedMs: 10,
      playedMs: 20,
      shuffleEnabled: false,
      repeatEnabled: false,
      randomSeed: null,
      randomCursor: null,
      activeQuery: "",
      updatedAt: "2026-02-12T00:00:00.000Z",
    });

    const session = await repository.getSession("playlist-default");
    expect(session?.currentPlaylistItemId).toBe("item-1");

    const paged = await repository.queryPlaylist({
      playlistId: "playlist-default",
      offset: -3,
      limit: 0,
    });
    expect(paged.rows).toHaveLength(1);
    expect(paged.rows[0]?.playlistItem.playlistItemId).toBe("item-1");
  });

  it("skips durability request when storage persist API is unavailable", async () => {
    Object.defineProperty(globalThis, "navigator", {
      value: {},
      configurable: true,
      writable: true,
    });

    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: true,
    });
    const result = await repository.queryPlaylist({
      playlistId: "playlist-default",
      limit: 10,
      offset: 0,
    });
    expect(result.totalMatchCount).toBe(0);
  });

  it("supports repository bootstrap when IndexedDB store already exists", async () => {
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb({ preExistingStore: true }),
      configurable: true,
      writable: true,
    });

    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    const result = await repository.queryPlaylist({
      playlistId: "playlist-default",
      limit: 10,
      offset: 0,
    });
    expect(result.totalMatchCount).toBe(0);
  });

  it("returns the exact window of a filtered query over a playlist of 20,000 tracks", async () => {
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    const trackCount = 20_000;
    const tracks: TrackRecord[] = [];
    const items: PlaylistItemRecord[] = [];

    for (let index = 0; index < trackCount; index += 1) {
      const id = String(index).padStart(6, "0");
      tracks.push(
        buildTrack({
          trackId: `track-${id}`,
          title: `Large Track ${id}`,
          path: `/library/large-track-${id}.sid`,
          sourceLocator: `/library/large-track-${id}.sid`,
          category: index % 3 === 0 ? "song" : "program",
        }),
      );
      items.push(buildItem(`item-${id}`, `track-${id}`, id));
    }

    await repository.upsertTracks(tracks);
    await repository.replacePlaylistItems("playlist-default", items);

    const page = await repository.queryPlaylist({
      playlistId: "playlist-default",
      query: "large track 00",
      categoryFilter: ["song"],
      offset: 120,
      limit: 40,
      sort: "playlist-position",
    });

    const everyThirdItemOfTheFirstTenThousand = Array.from(
      { length: Math.ceil(10_000 / 3) },
      (_, match) => `item-${String(match * 3).padStart(6, "0")}`,
    );
    expect(page.totalMatchCount).toBe(everyThirdItemOfTheFirstTenThousand.length);
    expect(page.rows.map((row) => row.playlistItem.playlistItemId)).toEqual(
      everyThirdItemOfTheFirstTenThousand.slice(120, 160),
    );
    expect(page.rows.every((row) => row.track.category === "song")).toBe(true);
  });

  it("uses fallback IndexedDB error messages when request.error is missing", async () => {
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb({ failGet: true, failGetWithoutError: true }),
      configurable: true,
      writable: true,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const repository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });

    const result = await repository.queryPlaylist({
      playlistId: "playlist-default",
      limit: 10,
      offset: 0,
    });
    expect(result.totalMatchCount).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "Failed to load playlist repository state from IndexedDB",
      expect.objectContaining({ error: expect.any(Error) }),
    );

    resetIndexedDbPlaylistRepositoryForTests();
    Object.defineProperty(globalThis, "indexedDB", {
      value: createFakeIndexedDb({ failPut: true, failPutWithoutError: true }),
      configurable: true,
      writable: true,
    });
    const failingWriteRepository = getIndexedDbPlaylistDataRepository({
      preferDurableStorage: false,
    });
    await expect(failingWriteRepository.upsertTracks([buildTrack()])).rejects.toThrow("IndexedDB write failed");
  });

  describe("transaction settlement", () => {
    const installFakeIndexedDb = (fakeOptions: FakeIndexedDbOptions) => {
      Object.defineProperty(globalThis, "indexedDB", {
        value: createFakeIndexedDb(fakeOptions),
        configurable: true,
        writable: true,
      });
      return getIndexedDbPlaylistDataRepository({ preferDurableStorage: false });
    };

    const replaceLeavingOneStaleItem = async (fakeOptions: FakeIndexedDbOptions, failure: FakeIndexedDbOptions) => {
      const repository = installFakeIndexedDb(fakeOptions);
      await repository.replacePlaylistSnapshot?.("playlist-default", {
        tracks: [buildTrack({ trackId: "track-a" }), buildTrack({ trackId: "track-b" })],
        playlistItems: [buildItem("item-a", "track-a", "0001"), buildItem("item-b", "track-b", "0002")],
      });
      Object.assign(fakeOptions, failure);
      await repository.replacePlaylistSnapshot?.("playlist-default", {
        tracks: [buildTrack({ trackId: "track-b" })],
        playlistItems: [buildItem("item-b", "track-b", "0001")],
      });
    };

    const staleDeleteWarning = () =>
      vi
        .mocked(addLog)
        .mock.calls.find(([, message]) => message === "Failed to delete stale playlist-item records from IndexedDB");

    it("reports the failed delete request's error when the transaction error event bubbles after it", async () => {
      await replaceLeavingOneStaleItem({}, { failDelete: true, bubbleRequestErrors: true });

      const details = staleDeleteWarning()?.[2] as { error: Error } | undefined;
      expect(details?.error.message).toBe("fake delete failure");
    });

    it("reports a delete transaction that aborts without an error as an aborted delete", async () => {
      await replaceLeavingOneStaleItem({}, { abortDeleteCommit: true, abortCommitWithoutError: true });

      const details = staleDeleteWarning()?.[2] as { error: Error } | undefined;
      expect(details?.error.message).toBe("IndexedDB delete transaction aborted");
    });

    it("keeps a delete failed when its transaction reports completion after a failed delete request", async () => {
      await replaceLeavingOneStaleItem({}, { failDelete: true, commitDespiteFailedRequest: true });

      const details = staleDeleteWarning()?.[2] as { error: Error } | undefined;
      expect(details?.error.message).toBe("fake delete failure");
    });

    it("rejects a write with the failed put's error when the transaction error event bubbles after it", async () => {
      const repository = installFakeIndexedDb({ failPut: true, bubbleRequestErrors: true });

      await expect(repository.upsertTracks([buildTrack()])).rejects.toThrow("fake put failure");
    });

    it("keeps a write rejected when its transaction reports completion after a failed put", async () => {
      const repository = installFakeIndexedDb({ failPut: true, commitDespiteFailedRequest: true });

      await expect(repository.upsertTracks([buildTrack()])).rejects.toThrow("fake put failure");
    });
  });
});
