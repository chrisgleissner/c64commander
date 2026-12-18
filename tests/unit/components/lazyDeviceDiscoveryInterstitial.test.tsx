/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/DeviceDiscoveryInterstitial", () => ({
  DeviceDiscoveryInterstitial: () => <div data-testid="device-discovery-interstitial" />,
}));

import { LazyDeviceDiscoveryInterstitial } from "@/components/lazyDeviceDiscoveryInterstitial";

describe("LazyDeviceDiscoveryInterstitial", () => {
  it("renders nothing until the picker has loaded and then renders the picker", async () => {
    render(<LazyDeviceDiscoveryInterstitial />);

    expect(screen.queryByTestId("device-discovery-interstitial")).toBeNull();
    expect(await screen.findByTestId("device-discovery-interstitial")).toBeInTheDocument();
  });
});
