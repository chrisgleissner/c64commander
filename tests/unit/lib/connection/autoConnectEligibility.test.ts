/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

vi.mock("@/lib/connection/connectionManager", () => ({
  isDemoModePinnedByUser: () => false,
  pinDemoModeByUserChoice: vi.fn(),
}));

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

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const result = (overrides: Record<string, unknown> = {}) => ({
  trigger: "startup" as const,
  phase: "complete" as const,
  completedAt: minutesAgo(0.1),
  acknowledged: false,
  candidates: [candidate],
  ...overrides,
});

describe("when the automatic connection is about to act on a search result", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
  });

  const load = async () => import("@/lib/connection/autoConnectEligibility");

  it("is pending for a recent result of the app's own search that nobody dismissed", async () => {
    const { isAutoConnectPendingFor } = await load();

    expect(isAutoConnectPendingFor(result(), "OFFLINE_NO_DEMO")).toBe(true);
  });

  it("is not pending for a result older than a minute, so the picker is not held back for a connection that never starts", async () => {
    const { isAutoConnectPendingFor } = await load();

    expect(isAutoConnectPendingFor(result({ completedAt: minutesAgo(5) }), "OFFLINE_NO_DEMO")).toBe(false);
  });

  it("is not pending for a result the user dismissed", async () => {
    const { isAutoConnectPendingFor } = await load();

    expect(isAutoConnectPendingFor(result({ acknowledged: true }), "OFFLINE_NO_DEMO")).toBe(false);
  });

  it("is not pending for a result of a search the user started", async () => {
    const { isAutoConnectPendingFor } = await load();

    expect(isAutoConnectPendingFor(result({ trigger: "settings" }), "OFFLINE_NO_DEMO")).toBe(false);
  });

  it("is pending while the app's own search still runs and has found one C64", async () => {
    const { isAutoConnectPendingFor } = await load();

    expect(isAutoConnectPendingFor(result({ phase: "scanning", completedAt: null }), "DISCOVERING")).toBe(true);
  });

  it("opens the result to the automatic connection by the same dismissal and age rules", async () => {
    const { isAutomaticResultOpenToConnect } = await load();

    expect(isAutomaticResultOpenToConnect(result())).toBe(true);
    expect(isAutomaticResultOpenToConnect(result({ acknowledged: true }))).toBe(false);
    expect(isAutomaticResultOpenToConnect(result({ completedAt: minutesAgo(5) }))).toBe(false);
  });
});
