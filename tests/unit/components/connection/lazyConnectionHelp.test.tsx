/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const addLog = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logging", () => ({ addLog }));
vi.mock("@/components/connection/ConnectionHelpSheet", () => ({
  ConnectionHelpSheet: () => <div data-testid="lazy-sheet" />,
}));
vi.mock("@/components/connection/ConnectionHelpAutomation", () => ({
  ConnectionHelpAutomation: () => <div data-testid="lazy-automation" />,
}));
vi.mock("@/components/connection/ConnectedHelpCard", () => ({
  ConnectedHelpCard: ({ testIdPrefix }: { testIdPrefix?: string }) => <div data-testid={`${testIdPrefix}-lazy-card`} />,
}));
vi.mock("@/components/connection/FirstLaunchSetupHint", () => {
  throw new Error("chunk failed to load");
});

import { LazyConnectedHelpCard, LazyConnectionHelpHost } from "@/components/connection/lazyConnectionHelp";

describe("lazy connection help", () => {
  it("mounts the sheet once loaded, and logs a preload that fails", async () => {
    render(<LazyConnectionHelpHost />);

    expect(await screen.findByTestId("lazy-sheet", {}, { timeout: 10_000 })).toBeInTheDocument();
    await waitFor(() =>
      expect(addLog).toHaveBeenCalledWith(
        "warn",
        "Connection help could not be preloaded",
        expect.objectContaining({ error: expect.any(String), stack: expect.any(String) }),
      ),
    );
  });

  it("passes its props to the card it loads", async () => {
    render(<LazyConnectedHelpCard testIdPrefix="startup" fallback="c64-not-answering" />);
    expect(await screen.findByTestId("startup-lazy-card")).toBeInTheDocument();
  });
});
