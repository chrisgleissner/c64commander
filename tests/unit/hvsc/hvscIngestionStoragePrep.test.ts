/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const sizeRequests = vi.hoisted(() => ({ signals: [] as Array<AbortSignal | undefined> }));
vi.mock("@/lib/hvsc/hvscDownload", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hvsc/hvscDownload")>()),
  fetchContentLength: vi.fn(async (_url: string, signal?: AbortSignal) => {
    sizeRequests.signals.push(signal);
    return null;
  }),
}));

import { fetchArchiveSizeCancelably } from "@/lib/hvsc/hvscIngestionStoragePrep";
import { getHvscIngestionRuntimeState } from "@/lib/hvsc/hvscIngestionRuntimeSupport";

describe("archive size check of an install", () => {
  afterEach(() => {
    sizeRequests.signals.length = 0;
    getHvscIngestionRuntimeState().cancelTokens.clear();
  });

  it("starts with an aborted signal when the install was stopped before the check was registered", async () => {
    getHvscIngestionRuntimeState().cancelTokens.set("stopped-early", { cancelled: true });

    await fetchArchiveSizeCancelably("stopped-early", "https://hvsc.example/a.7z");

    expect(sizeRequests.signals).toHaveLength(1);
    expect(sizeRequests.signals[0]?.aborted).toBe(true);
  });

  it("starts with a live signal for an install that was not stopped", async () => {
    getHvscIngestionRuntimeState().cancelTokens.set("running", { cancelled: false });

    await fetchArchiveSizeCancelably("running", "https://hvsc.example/a.7z");

    expect(sizeRequests.signals[0]?.aborted).toBe(false);
  });
});
