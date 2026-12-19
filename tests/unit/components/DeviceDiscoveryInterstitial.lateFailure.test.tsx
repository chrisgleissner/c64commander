/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceDiscoveryInterstitial } from "@/components/DeviceDiscoveryInterstitial";
import { resetDeviceDiscoveryStateForTests, startDeviceDiscovery } from "@/lib/deviceDiscovery/discoveryManager";

type FoundListener = (event: { scanId: string; candidate: unknown }) => void;
let foundListener: FoundListener | null = null;
const discover = vi.fn();

vi.mock("@/lib/native/deviceDiscovery", () => ({
  DeviceDiscovery: {
    discover: (...args: unknown[]) => discover(...args),
    cancelDiscovery: vi.fn(async () => undefined),
    addListener: async (_event: string, listener: FoundListener) => {
      foundListener = listener;
      return { remove: async () => undefined };
    },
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

describe("A search that fails after it found a C64", () => {
  beforeEach(() => {
    localStorage.clear();
    discover.mockReset();
    foundListener = null;
    resetDeviceDiscoveryStateForTests();
  });

  it("keeps the picker open and says the search stopped", async () => {
    let failSearch: (error: Error) => void = () => undefined;
    discover.mockImplementationOnce(
      (options: { scanId: string }) =>
        new Promise((_resolve, reject) => {
          failSearch = reject;
          foundListener?.({
            scanId: options.scanId,
            candidate: { address: "192.0.2.13", httpPort: 80, source: ["lan-scan"], product: "Ultimate 64 Elite" },
          });
        }),
    );
    render(
      <MemoryRouter>
        <DeviceDiscoveryInterstitial />
      </MemoryRouter>,
    );

    let search: Promise<unknown> = Promise.resolve();
    await act(async () => {
      search = startDeviceDiscovery({ trigger: "startup" });
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await act(async () => {
      failSearch(new Error("The native search failed"));
      await search;
    });

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByTestId("startup-device-discovery-stopped")).toBeInTheDocument();
    expect(screen.queryByTestId("startup-device-discovery-searching")).toBeNull();
  });
});
