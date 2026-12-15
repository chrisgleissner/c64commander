/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const addLog = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logging", () => ({ addLog }));
vi.mock("@/components/DemoModeInterstitial", () => ({
  DemoModeInterstitial: () => <div data-testid="lazy-demo-offer" />,
}));

import { LazyDemoModeInterstitial } from "@/components/lazyDemoModeInterstitial";

describe("lazy Demo Mode offer", () => {
  it("mounts the Demo Mode offer once its code has loaded", async () => {
    render(<LazyDemoModeInterstitial />);

    expect(await screen.findByTestId("lazy-demo-offer", {}, { timeout: 10_000 })).toBeInTheDocument();
    expect(addLog).not.toHaveBeenCalled();
  });
});
