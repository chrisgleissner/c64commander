/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, configure, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LazyScreenshotDialog } from "@/components/screenshot/LazyScreenshotDialog";
import { setInputModality } from "@/lib/input/inputModality";
import { dismissScreenshot, dismissScreenshotNotice, requestScreenshot } from "@/lib/screenshot/screenshotStore";

const output = vi.hoisted(() => ({ save: vi.fn(), share: vi.fn() }));

vi.mock("@/lib/screenshot/c64Screenshot", () => ({
  takeC64Screenshot: async () => ({ png: new Blob(["png"]), filename: "c64.png" }),
}));
vi.mock("@/lib/screenshot/screenshotOutput", () => ({
  canSaveScreenshot: () => true,
  canShareScreenshot: () => true,
  saveScreenshot: output.save,
  shareScreenshot: output.share,
}));
vi.mock("@/lib/uiErrors", () => ({ reportUserError: vi.fn() }));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

const take = () => act(() => requestScreenshot());

// The first render imports the dialog, which takes over a second on a loaded runner.
configure({ asyncUtilTimeout: 5000 });

describe("the notice after a screenshot", () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => "blob:shot");
    URL.revokeObjectURL = vi.fn();
    output.save.mockReset().mockResolvedValue("Saved to the album C64 Commander");
    output.share.mockReset().mockResolvedValue(true);
    act(() => {
      dismissScreenshotNotice();
      dismissScreenshot();
    });
    render(<LazyScreenshotDialog />);
  });

  it("saves at once, without a dialog, and shares on the second tap", async () => {
    await take();
    expect(output.save).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(output.share).toHaveBeenCalledTimes(1);
  });

  it("opens the larger picture from the thumbnail, already marked as saved", async () => {
    await take();
    fireEvent.click(await screen.findByRole("button", { name: "Open the screenshot" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByTestId("screenshot-notice")).toHaveTextContent("Saved to the album");
  });

  it("keeps a picture that could not be saved, with Share and another try", async () => {
    output.save.mockRejectedValueOnce(new Error("disk full"));
    await take();
    expect(await screen.findByText("Not saved")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Share" })).toBeInTheDocument();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });

  it("gives a keypad the dialog, which its focus ring can reach over an open sheet", async () => {
    setInputModality("key-navigation");
    await take();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByTestId("screenshot-thumbnail")).toBeNull();
    setInputModality("pointer");
  });

  it("goes away by itself after a successful save", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await take();
    await screen.findByText("Saved");
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(screen.queryByTestId("screenshot-thumbnail")).toBeNull();
    vi.useRealTimers();
  });
});
