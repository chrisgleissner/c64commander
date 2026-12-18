/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceDiscoveryCandidate, DeviceDiscoveryState } from "@/lib/deviceDiscovery/types";

vi.mock("@/hooks/useConnectionState", () => ({ useConnectionState: () => ({ state: "OFFLINE_NO_DEMO" }) }));
vi.mock("@/lib/connection/connectionManager", () => ({
  isDemoModePinnedByUser: () => false,
  pinDemoModeByUserChoice: vi.fn(),
}));

import { useAutoConnectPending } from "@/hooks/useAutoConnectPending";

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
});
