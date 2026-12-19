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
vi.mock("@/components/diagnostics/GlobalDiagnosticsOverlay", () => ({
  GlobalDiagnosticsOverlay: () => <div data-testid="lazy-diagnostics-overlay" />,
}));

import {
  LazyGlobalDiagnosticsOverlay,
  preloadGlobalDiagnosticsOverlay,
} from "@/components/diagnostics/LazyGlobalDiagnosticsOverlay";

describe("lazy diagnostics overlay", () => {
  it("mounts the diagnostics overlay once its code has loaded", async () => {
    render(<LazyGlobalDiagnosticsOverlay />);

    expect(await screen.findByTestId("lazy-diagnostics-overlay", {}, { timeout: 10_000 })).toBeInTheDocument();
    expect(addLog).not.toHaveBeenCalled();
  });

  it("logs a preload that fails, with its stack, instead of rejecting", async () => {
    await expect(
      preloadGlobalDiagnosticsOverlay(() => Promise.reject(new Error("chunk failed to load"))),
    ).resolves.toBe(undefined);

    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "The diagnostics overlay could not be preloaded",
      expect.objectContaining({
        error: "chunk failed to load",
        stack: expect.stringContaining("chunk failed to load"),
      }),
    );
  });

  it("logs a preload failure that is not an Error by its text", async () => {
    await preloadGlobalDiagnosticsOverlay(() => Promise.reject("offline"));

    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "The diagnostics overlay could not be preloaded",
      expect.objectContaining({ error: "offline" }),
    );
  });

  it("keeps the app on screen when the code of the overlay does not load", async () => {
    vi.resetModules();
    vi.doMock("@/components/diagnostics/GlobalDiagnosticsOverlay", () => {
      throw new Error("chunk failed to load");
    });
    const reportUserError = vi.fn();
    vi.doMock("@/lib/uiErrors", () => ({ reportUserError }));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { LazyGlobalDiagnosticsOverlay: Overlay } =
      await import("@/components/diagnostics/LazyGlobalDiagnosticsOverlay");

    render(
      <>
        <p>the app</p>
        <Overlay />
      </>,
    );

    await vi.waitFor(() =>
      expect(reportUserError).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Diagnostics could not be opened" }),
      ),
    );
    expect(screen.getByText("the app")).toBeInTheDocument();
    consoleError.mockRestore();
  });
});
