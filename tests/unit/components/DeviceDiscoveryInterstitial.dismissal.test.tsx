/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceDiscoveryInterstitial } from "@/components/DeviceDiscoveryInterstitial";
import { resetDeviceDiscoveryStateForTests, startDeviceDiscovery } from "@/lib/deviceDiscovery/discoveryManager";

const discover = vi.fn();

vi.mock("@/lib/native/deviceDiscovery", () => ({
  DeviceDiscovery: {
    discover: (...args: unknown[]) => discover(...args),
    addListener: async () => ({ remove: async () => undefined }),
  },
}));

vi.mock("@/lib/connection/demoOfferMemory", () => ({ hasNeverConnectedDevice: () => true }));
vi.mock("@/hooks/useAutoConnectPending", () => ({ useAutoConnectPending: () => false }));
vi.mock("@/hooks/useConnectionState", () => ({
  useConnectionState: () => ({ state: "OFFLINE_NO_DEMO" }),
  useConnectionProbeState: () => ({ state: "OFFLINE_NO_DEMO", deviceInfo: null }),
}));
vi.mock("@/hooks/useSavedDevices", () => ({ useSavedDevices: () => ({ selectedDeviceId: "", devices: [] }) }));
vi.mock("@/hooks/useSavedDeviceSwitching", () => ({ useSavedDeviceSwitching: () => vi.fn() }));
vi.mock("@/lib/connection/connectionManager", () => ({
  probeDeviceReachability: vi.fn(),
  setSavedDeviceSwitchProbeWindow: vi.fn(),
}));

const scanFindingNothing = async (sequence: number) => {
  discover.mockResolvedValueOnce({ candidates: [], scannedHosts: 254, elapsedMs: 100, unsupported: false });
  await act(async () => {
    await startDeviceDiscovery({ trigger: "startup", sequence });
  });
};

describe("No C64 found after the user dismissed it", () => {
  beforeEach(() => {
    localStorage.clear();
    discover.mockReset();
    resetDeviceDiscoveryStateForTests();
  });

  it("stays closed when the scan at the end of the startup window finds nothing either", async () => {
    render(
      <MemoryRouter>
        <DeviceDiscoveryInterstitial />
      </MemoryRouter>,
    );
    await scanFindingNothing(4);
    expect(screen.getByRole("dialog")).toHaveTextContent("No C64 found");

    fireEvent.click(screen.getByTestId("startup-device-discovery-dismiss"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await scanFindingNothing(4);

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens again for a scan of another connection run", async () => {
    render(
      <MemoryRouter>
        <DeviceDiscoveryInterstitial />
      </MemoryRouter>,
    );
    await scanFindingNothing(4);
    fireEvent.click(screen.getByTestId("startup-device-discovery-dismiss"));
    await scanFindingNothing(5);

    expect(screen.getByRole("dialog")).toHaveTextContent("No C64 found");
  });
});
