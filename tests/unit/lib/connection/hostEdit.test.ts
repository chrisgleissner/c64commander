/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const resolveDeviceHostFromStorage = vi.fn(() => "c64u");
const addLog = vi.fn();

vi.mock("@/lib/c64api", () => ({
  normalizeDeviceHost: (host?: string) => host?.trim() || "c64u",
  resolveDeviceHostFromStorage: () => resolveDeviceHostFromStorage(),
}));

vi.mock("@/lib/logging", () => ({
  addLog: (...args: unknown[]) => addLog(...args),
}));

import { getConfiguredHost, normalizeConfiguredHost } from "@/lib/connection/hostEdit";

describe("hostEdit", () => {
  beforeEach(() => {
    resolveDeviceHostFromStorage.mockReset();
    resolveDeviceHostFromStorage.mockReturnValue("c64u");
    addLog.mockClear();
    localStorage.clear();
  });

  it("normalizes host input with fallback", () => {
    expect(normalizeConfiguredHost(" 203.0.113.1 ", "c64u")).toBe("203.0.113.1");
    expect(normalizeConfiguredHost("   ", "c64u")).toBe("c64u");
    expect(normalizeConfiguredHost("", "c64u")).toBe("c64u");
  });

  it("reads configured host from localStorage", () => {
    resolveDeviceHostFromStorage.mockReturnValue("198.51.100.5");
    expect(getConfiguredHost()).toBe("198.51.100.5");
  });

  it("returns default host and logs when localStorage read fails", () => {
    resolveDeviceHostFromStorage.mockImplementation(() => {
      throw new Error("boom");
    });

    expect(getConfiguredHost()).toBe("c64u");
    expect(addLog).toHaveBeenCalledWith("warn", "Failed to read configured host from storage", expect.any(Object));
  });

  it("returns default host and logs when localStorage throws a non-Error value (BRDA:25)", () => {
    resolveDeviceHostFromStorage.mockImplementation(() => {
      throw "storage-error-string"; // non-Error throw to cover hostEdit.ts BRDA:25 FALSE branch
    });

    expect(getConfiguredHost()).toBe("c64u");
    expect(addLog).toHaveBeenCalledWith("warn", "Failed to read configured host from storage", expect.any(Object));
  });

  it("returns default host when window is undefined", () => {
    const original = globalThis.window;
    // @ts-expect-error -- simulating SSR environment
    delete globalThis.window;
    try {
      expect(getConfiguredHost()).toBe("c64u");
    } finally {
      globalThis.window = original;
    }
  });
});
