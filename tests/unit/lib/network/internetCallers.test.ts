/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const helper = vi.hoisted(() => ({
  internetRequest: vi.fn(),
  internetFetch: vi.fn(),
}));
vi.mock("@/lib/network/internetRequest", () => helper);

const plain = vi.hoisted(() => ({
  capacitorRequest: vi.fn(async () => {
    throw new Error("CapacitorHttp.request was called instead of internetRequest");
  }),
  isNative: vi.fn(() => false),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: plain.isNative,
    isPluginAvailable: vi.fn(() => false),
    getPlatform: vi.fn(() => "web"),
  },
  CapacitorHttp: { request: plain.capacitorRequest },
  registerPlugin: vi.fn(() => ({ addListener: vi.fn(async () => ({ remove: vi.fn() })) })),
}));

vi.mock("@capacitor/filesystem", () => ({
  Directory: { Data: "DATA" },
  Filesystem: { stat: vi.fn(), readdir: vi.fn(), readFile: vi.fn(), downloadFile: vi.fn() },
}));

vi.mock("@/lib/hvsc/hvscFilesystem", () => ({
  MAX_BRIDGE_READ_BYTES: 5 * 1024 * 1024,
  getHvscCacheDir: vi.fn(() => "hvsc/cache"),
  writeCachedArchive: vi.fn(async () => undefined),
  deleteCachedArchive: vi.fn(async () => undefined),
  deleteCachedArchivePart: vi.fn(async () => undefined),
  writeCachedArchiveMarker: vi.fn(async () => undefined),
  readCachedArchiveMarker: vi.fn(async () => null),
  createLibraryStagingDir: vi.fn(async () => undefined),
  writeStagingFile: vi.fn(),
  promoteLibraryStagingDir: vi.fn(async () => undefined),
  cleanupStaleStagingDir: vi.fn(async () => undefined),
}));

vi.mock("@/lib/hvsc/stilStore", () => ({
  ingestStilText: vi.fn(async () => 3),
  isStilInstalled: vi.fn(async () => false),
  hasMockedStil: vi.fn(() => false),
  readStilManifest: vi.fn(async () => null),
}));

import { createArchiveClient } from "@/lib/archive/client";
import { buildDefaultArchiveClientConfig } from "@/lib/archive/config";
import { downloadArchive, fetchContentLength } from "@/lib/hvsc/hvscDownload";
import { fetchLatestHvscVersions } from "@/lib/hvsc/hvscReleaseService";
import { saveHvscState } from "@/lib/hvsc/hvscStateStore";
import { ensureStilReady, __resetStilServiceForTest } from "@/lib/hvsc/stilService";

const plainFetch = vi.fn(async () => {
  throw new Error("fetch was called instead of internetFetch");
});

const textResponse = (text: string, init: ResponseInit = { status: 200 }) => new Response(text, init);

describe("callers of the internet helper", () => {
  beforeEach(() => {
    helper.internetRequest.mockReset();
    helper.internetFetch.mockReset();
    plain.capacitorRequest.mockClear();
    plain.isNative.mockReturnValue(false);
    plainFetch.mockClear();
    vi.stubGlobal("fetch", plainFetch);
    __resetStilServiceForTest();
  });

  afterEach(() => vi.unstubAllGlobals());

  it("sends the online archive search through internetRequest on a native platform", async () => {
    plain.isNative.mockReturnValue(true);
    helper.internetRequest.mockResolvedValue({
      status: 200,
      data: [{ id: "100", category: 40, name: "Joyride" }],
      headers: { "content-type": "application/json" },
    });

    const client = createArchiveClient(buildDefaultArchiveClientConfig());
    await client.search({ name: "joyride", category: "apps" });

    expect(helper.internetRequest).toHaveBeenCalledTimes(1);
    expect(helper.internetRequest).toHaveBeenCalledWith(
      expect.objectContaining({ method: "GET" }),
      expect.any(AbortSignal),
    );
    expect(plain.capacitorRequest).not.toHaveBeenCalled();
  });

  it("sends the HVSC release page request through internetRequest on a native platform", async () => {
    plain.isNative.mockReturnValue(true);
    helper.internetRequest.mockResolvedValue({
      status: 200,
      data: '<a href="HVSC_84-all-of-them.7z">HVSC_84-all-of-them.7z</a>',
      headers: {},
    });

    const status = await fetchLatestHvscVersions("https://hvsc.example/");

    expect(helper.internetRequest).toHaveBeenCalledWith(expect.objectContaining({ url: "https://hvsc.example/" }));
    expect(status.baselineVersion).toBe(84);
    expect(plain.capacitorRequest).not.toHaveBeenCalled();
    expect(plainFetch).not.toHaveBeenCalled();
  });

  it("sends the HVSC release page request through internetFetch on a platform without native requests", async () => {
    helper.internetFetch.mockResolvedValue(textResponse('<a href="HVSC_85-all-of-them.7z">x</a>'));

    const status = await fetchLatestHvscVersions("https://hvsc.example/");

    expect(helper.internetFetch).toHaveBeenCalledWith("https://hvsc.example/", expect.anything());
    expect(status.baselineVersion).toBe(85);
    expect(plainFetch).not.toHaveBeenCalled();
  });

  it("sends the HVSC archive size request through internetFetch", async () => {
    helper.internetFetch.mockResolvedValue(textResponse("", { status: 200, headers: { "content-length": "1234" } }));

    await expect(fetchContentLength("https://hvsc.example/a.7z")).resolves.toBe(1234);

    expect(helper.internetFetch).toHaveBeenCalledWith(
      "https://hvsc.example/a.7z",
      expect.objectContaining({ method: "HEAD" }),
    );
    expect(plainFetch).not.toHaveBeenCalled();
  });

  it("sends the HVSC archive download through internetFetch", async () => {
    helper.internetFetch.mockResolvedValue(textResponse("ab", { status: 200, headers: { "content-length": "2" } }));

    await downloadArchive({
      plan: { type: "baseline", version: 84 },
      archiveName: "hvsc-baseline-84.7z",
      archivePath: "hvsc-baseline-84.7z",
      downloadUrl: "https://hvsc.example/a.7z",
      cancelToken: "token",
      cancelTokens: new Map([["token", { cancelled: false }]]),
      emitProgress: vi.fn(),
      retainInMemoryBuffer: true,
    });

    expect(helper.internetFetch).toHaveBeenCalledWith("https://hvsc.example/a.7z", expect.anything());
    expect(plainFetch).not.toHaveBeenCalled();
  });

  it("sends the STIL download through internetFetch", async () => {
    saveHvscState({ installedVersion: 85, installedBaselineVersion: 85 } as never);
    helper.internetFetch.mockResolvedValue(textResponse("STIL"));

    await ensureStilReady();

    expect(helper.internetFetch).toHaveBeenCalledWith(
      expect.stringContaining("DOCUMENTS/STIL.txt"),
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(plainFetch).not.toHaveBeenCalled();
  });
});
