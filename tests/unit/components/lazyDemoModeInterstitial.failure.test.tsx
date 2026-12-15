/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it, vi } from "vitest";

const addLog = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logging", () => ({ addLog }));

import { preloadDemoModeInterstitial } from "@/components/lazyDemoModeInterstitial";

describe("preloading the Demo Mode offer", () => {
  it("logs a load that fails, with its stack, instead of rejecting", async () => {
    await expect(preloadDemoModeInterstitial(() => Promise.reject(new Error("chunk failed to load")))).resolves.toBe(
      undefined,
    );

    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "The Demo Mode offer could not be preloaded",
      expect.objectContaining({
        error: "chunk failed to load",
        stack: expect.stringContaining("chunk failed to load"),
      }),
    );
  });

  it("logs a failure that is not an Error by its text", async () => {
    await preloadDemoModeInterstitial(() => Promise.reject("offline"));

    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "The Demo Mode offer could not be preloaded",
      expect.objectContaining({ error: "offline" }),
    );
  });
});
