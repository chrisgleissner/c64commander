/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const reportUserError = vi.hoisted(() => vi.fn());

vi.mock("@/lib/uiErrors", () => ({ reportUserError }));
vi.mock("@/components/DeviceDiscoveryInterstitial", () => {
  throw new Error("Failed to fetch dynamically imported module");
});

import { LazyDeviceDiscoveryInterstitial } from "@/components/lazyDeviceDiscoveryInterstitial";

describe("LazyDeviceDiscoveryInterstitial when its chunk cannot be loaded", () => {
  it("reports the failure once and keeps the rest of the app on screen", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(
      <div data-testid="app">
        <LazyDeviceDiscoveryInterstitial />
      </div>,
    );

    await waitFor(() => expect(reportUserError).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("app")).toBeInTheDocument();
  });
});
