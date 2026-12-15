/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const interstitial = vi.hoisted(() => ({ active: false }));
const connection = vi.hoisted(() => ({
  state: "OFFLINE_NO_DEMO" as string,
  lastDiscoveryTrigger: null as string | null,
}));
const discovery = vi.hoisted(() => ({ phase: "idle" as string, trigger: null as string | null }));
const welcome = vi.hoisted(() => ({ active: false }));
vi.mock("@/components/ui/interstitial-state", () => ({ useInterstitialActive: () => interstitial.active }));
vi.mock("@/hooks/useConnectionState", () => ({ useConnectionState: () => connection }));
vi.mock("@/hooks/useDeviceDiscovery", () => ({ useDeviceDiscovery: () => discovery }));
vi.mock("@/hooks/useWelcomeActive", () => ({ useWelcomeActive: () => welcome.active }));
vi.mock("@/components/tour/TourDriver", () => ({
  default: () => <div data-testid="tour-driver-stand-in" />,
}));

import { TourHost } from "@/components/tour/TourHost";
import { requestTourStart, resamplePriorAppStateForTests } from "@/lib/tour/tourState";

const SETTLE_MS = 900;

describe("TourHost (SPM-TOUR-01)", () => {
  beforeEach(() => {
    localStorage.clear();
    resamplePriorAppStateForTests();
    interstitial.active = false;
    connection.state = "OFFLINE_NO_DEMO";
    connection.lastDiscoveryTrigger = null;
    discovery.phase = "idle";
    discovery.trigger = null;
    welcome.active = false;
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  const settleWithoutOffer = async () => act(async () => vi.advanceTimersByTimeAsync(SETTLE_MS + 100));

  it("a sheet opened over a running tour ends the tour instead of stacking on it", async () => {
    const view = render(<TourHost />);
    await act(async () => requestTourStart({}));
    expect(await screen.findByTestId("tour-driver-stand-in")).toBeInTheDocument();

    interstitial.active = true;
    await act(async () => view.rerender(<TourHost />));

    expect(screen.queryByTestId("tour-driver-stand-in")).toBeNull();
  });

  it("offers the tour on its own once nothing is searching and no welcome is open", async () => {
    render(<TourHost />);
    expect(await screen.findByTestId("tour-driver-stand-in", {}, { timeout: SETTLE_MS * 3 })).toBeInTheDocument();
  });

  it.each([
    ["manual", "a retry from a first-run surface"],
    ["settings", "an address entered in settings"],
    ["startup", "the search at launch"],
  ])("does not offer the tour while a %s search runs (%s)", async (trigger) => {
    vi.useFakeTimers();
    connection.state = "DISCOVERING";
    connection.lastDiscoveryTrigger = trigger;
    render(<TourHost />);
    await settleWithoutOffer();
    expect(screen.queryByTestId("tour-driver-stand-in")).toBeNull();
  });

  it("does not offer the tour while a scan the person started runs", async () => {
    vi.useFakeTimers();
    discovery.phase = "scanning";
    discovery.trigger = "manual";
    render(<TourHost />);
    await settleWithoutOffer();
    expect(screen.queryByTestId("tour-driver-stand-in")).toBeNull();
  });

  it("does not offer the tour while the welcome is open, and does not start it by itself afterwards", async () => {
    vi.useFakeTimers();
    welcome.active = true;
    const view = render(<TourHost />);
    await settleWithoutOffer();
    expect(screen.queryByTestId("tour-driver-stand-in")).toBeNull();

    welcome.active = false;
    localStorage.setItem("c64u_tour_state:v1", JSON.stringify({ completedAt: null, skippedAt: 1 }));
    await act(async () => view.rerender(<TourHost />));
    await settleWithoutOffer();
    expect(screen.queryByTestId("tour-driver-stand-in")).toBeNull();
  });

  it("starts the tour at once when the welcome asks for it, with no settle delay", async () => {
    welcome.active = true;
    render(<TourHost />);
    await act(async () => requestTourStart({ fromStepId: "search" }));
    expect(screen.getByTestId("tour-driver-stand-in")).toBeInTheDocument();
  });
});
