/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  archiveDiskTtlLeftMs,
  clearArchiveDiskCacheForTests,
  setCachedArchiveDiskBlob,
} from "@/lib/archive/archiveDiskCache";

const reference = { sourceId: "commoserve-1", resultId: "r1", category: 1, entryId: 2 } as never;

describe("archiveDiskTtlLeftMs", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearArchiveDiskCacheForTests();
  });

  it("counts the time left from when the disk was cached, down to zero", () => {
    const cachedAt = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(cachedAt);
    setCachedArchiveDiskBlob(reference, new Blob(["disk"]));

    expect(archiveDiskTtlLeftMs(reference)).toBe(10 * 60_000);

    vi.spyOn(Date, "now").mockReturnValue(cachedAt + 4 * 60_000);
    expect(archiveDiskTtlLeftMs(reference)).toBe(6 * 60_000);

    vi.spyOn(Date, "now").mockReturnValue(cachedAt + 11 * 60_000);
    expect(archiveDiskTtlLeftMs(reference)).toBe(0);
  });

  it("is zero for a disk that is not cached", () => {
    expect(archiveDiskTtlLeftMs(reference)).toBe(0);
  });
});
