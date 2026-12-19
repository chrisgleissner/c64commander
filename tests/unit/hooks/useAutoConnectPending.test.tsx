/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceDiscoveryCandidate, DeviceDiscoveryState } from "@/lib/deviceDiscovery/types";

vi.mock("@/hooks/useConnectionState", () => ({ useConnectionState: () => ({ state: "OFFLINE_NO_DEMO" }) }));
vi.mock("@/lib/connection/connectionManager", () => ({
  isDemoModePinnedByUser: () => false,
  pinDemoModeByUserChoice: vi.fn(),
}));

import { useAutoConnectPending } from "@/hooks/useAutoConnectPending";
import { beginAutoConnect, resetAutoConnectForTests } from "@/lib/connection/autoConnectSingle";

const candidate = {
  id: "id:AAAAAA",
  address: "192.0.2.10",
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  hostname: "c64u-aaaaaa",
  uniqueId: "AAAAAA",
  requiresPassword: false,
} as DeviceDiscoveryCandidate;

const discovery = (overrides: Partial<DeviceDiscoveryState> = {}) =>
  ({
    phase: "complete",
    trigger: "startup",
    candidates: [candidate],
    acknowledged: false,
    completedAt: new Date().toISOString(),
    ...overrides,
  }) as DeviceDiscoveryState;

describe("useAutoConnectPending", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAutoConnectForTests();
  });

  it("stays pending for a result that went stale while the automatic connection to it is under way", () => {
    const stale = discovery({ completedAt: new Date(Date.now() - 5 * 60_000).toISOString() });
    beginAutoConnect(candidate);

    expect(renderHook(() => useAutoConnectPending(stale)).result.current).toBe(true);
  });

  it("is pending for a recent result of the app's own search", () => {
    expect(renderHook(() => useAutoConnectPending(discovery())).result.current).toBe(true);
  });

  it("is not pending for a result older than a minute", () => {
    const stale = discovery({ completedAt: new Date(Date.now() - 5 * 60_000).toISOString() });

    expect(renderHook(() => useAutoConnectPending(stale)).result.current).toBe(false);
  });

  it("is pending for the welcome's own candidates whatever their age or trigger", () => {
    expect(renderHook(() => useAutoConnectPending([candidate], "complete")).result.current).toBe(true);
  });

  describe("when a held-back result goes stale", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("releases the picker at the moment the result is no longer fresh, without any other change", () => {
      const state = discovery({ completedAt: new Date(Date.now() - 50_000).toISOString() });
      const { result } = renderHook(() => useAutoConnectPending(state));
      expect(result.current).toBe(true);

      act(() => {
        vi.advanceTimersByTime(9_000);
      });
      expect(result.current).toBe(true);
      act(() => {
        vi.advanceTimersByTime(2_000);
      });

      expect(result.current).toBe(false);
    });

    it("sets no timer for a result that does not expire", () => {
      renderHook(() => useAutoConnectPending(discovery({ phase: "scanning", completedAt: null })));

      expect(vi.getTimerCount()).toBe(0);
    });

    it("clears its timer when it unmounts", () => {
      const { unmount } = renderHook(() => useAutoConnectPending(discovery()));
      expect(vi.getTimerCount()).toBe(1);

      unmount();

      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
