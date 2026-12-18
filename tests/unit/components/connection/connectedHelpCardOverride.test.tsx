/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/native/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/native/platform")>()),
  getPlatform: () => "android",
}));

import { ConnectedHelpCard } from "@/components/connection/ConnectedHelpCard";
import { recordNetworkStatus, resetNetworkStatusWatchForTests } from "@/lib/connection/networkStatusWatch";
import { resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";

describe("ConnectedHelpCard with a situation that the caller already knows", () => {
  beforeEach(() => {
    resetNetworkStatusWatchForTests();
    resetConnectionHelpStateForTests();
  });

  afterEach(() => {
    resetNetworkStatusWatchForTests();
  });

  it("still says that the Wi-Fi settings are not available when the phone's policy forbids them", () => {
    act(() => {
      recordNetworkStatus({ online: true, supported: true, transport: "wifi", wifiSettingsAllowed: false });
    });

    render(<ConnectedHelpCard situation="phone-off-network" />);

    expect(screen.queryByRole("button", { name: /open wi-fi settings/i })).toBeNull();
  });

  it("offers the Wi-Fi settings when the policy allows them", () => {
    act(() => {
      recordNetworkStatus({ online: true, supported: true, transport: "wifi", wifiSettingsAllowed: true });
    });

    render(<ConnectedHelpCard situation="phone-off-network" />);

    expect(screen.getByRole("button", { name: /open wi-fi settings/i })).toBeTruthy();
  });

  it("names the wired network when the phone is on Ethernet", () => {
    act(() => {
      recordNetworkStatus({
        online: true,
        supported: true,
        transport: "ethernet",
        wifiWithoutInternet: true,
        linkWithoutInternet: "ethernet",
      });
    });

    render(<ConnectedHelpCard situation="wifi-not-used" />);

    expect(screen.getByText(/not using your wired network/i)).toBeTruthy();
  });
});
