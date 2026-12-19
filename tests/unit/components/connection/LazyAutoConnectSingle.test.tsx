/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const mocks = vi.hoisted(() => ({
  discovery: {} as Record<string, unknown>,
}));

vi.mock("@/hooks/useDeviceDiscovery", () => ({ useDeviceDiscovery: () => mocks.discovery }));
vi.mock("@/hooks/useConnectionState", () => ({ useConnectionState: () => ({ state: "OFFLINE_NO_DEMO" }) }));
vi.mock("@/hooks/useWelcomeActive", () => ({ useWelcomeActive: () => false }));
vi.mock("@/components/connection/AutoConnectSingle", () => ({
  AutoConnectSingle: () => <div data-testid="auto-connect-loaded" />,
}));

import { LazyAutoConnectSingle } from "@/components/connection/LazyAutoConnectSingle";
import { resetAutoConnectForTests } from "@/lib/connection/autoConnectSingle";

const found = {
  id: "id:AAAAAA",
  address: "192.0.2.10",
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  uniqueId: "AAAAAA",
  requiresPassword: false,
} as unknown as DeviceDiscoveryCandidate;

describe("LazyAutoConnectSingle", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAutoConnectForTests();
    mocks.discovery = {
      phase: "complete",
      acknowledged: false,
      candidates: [found],
      trigger: "startup",
      completedAt: new Date().toISOString(),
    };
  });

  it("loads the automatic connection for a fresh search the app started itself", async () => {
    render(<LazyAutoConnectSingle />);

    expect(await screen.findByTestId("auto-connect-loaded")).toBeInTheDocument();
  });

  it.each([
    ["from Settings", { trigger: "settings" }],
    ["that ended long ago", { completedAt: new Date(Date.now() - 120_000).toISOString() }],
  ])("loads nothing for a search %s", (_name, change) => {
    mocks.discovery = { ...mocks.discovery, ...change };

    render(<LazyAutoConnectSingle />);

    expect(screen.queryByTestId("auto-connect-loaded")).toBeNull();
  });
});
