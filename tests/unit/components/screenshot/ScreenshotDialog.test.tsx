/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const taker = vi.hoisted(() => ({ take: vi.fn() }));
const output = vi.hoisted(() => ({ canSave: true, canShare: true, save: vi.fn(), share: vi.fn() }));
const reportUserError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/screenshot/c64Screenshot", () => ({
  takeC64Screenshot: () => taker.take(),
  ScreenshotError: class extends Error {
    name = "ScreenshotError";
  },
}));
vi.mock("@/lib/screenshot/screenshotOutput", () => ({
  canSaveScreenshot: () => output.canSave,
  canShareScreenshot: () => output.canShare,
  saveScreenshot: (shot: unknown) => output.save(shot),
  shareScreenshot: (shot: unknown) => output.share(shot),
}));
vi.mock("@/lib/uiErrors", () => ({ reportUserError }));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import { LazyScreenshotDialog } from "@/components/screenshot/LazyScreenshotDialog";
import { ScreenshotError } from "@/lib/screenshot/c64Screenshot";
import {
  dismissScreenshot,
  dismissScreenshotNotice,
  getScreenshotState,
  openScreenshot,
  requestScreenshot,
} from "@/lib/screenshot/screenshotStore";

const shot = { png: new Blob(["png"], { type: "image/png" }), filename: "c64-screen-20261112-183000.png" };

// The dialog is loaded with the first screenshot, which can take longer than a query waits.
beforeAll(() => import("@/components/screenshot/ScreenshotDialog"));

beforeEach(() => {
  act(() => {
    dismissScreenshot();
    dismissScreenshotNotice();
  });
  taker.take.mockReset().mockResolvedValue(shot);
  output.canSave = true;
  output.canShare = true;
  output.save.mockReset().mockResolvedValue("Saved to the album C64 Commander");
  output.share.mockReset().mockResolvedValue(true);
  reportUserError.mockReset();
  URL.createObjectURL = vi.fn(() => "blob:picture");
  URL.revokeObjectURL = vi.fn();
});

const open = async () => {
  render(<LazyScreenshotDialog />);
  expect(screen.queryByTestId("screenshot-dialog")).not.toBeInTheDocument();
  act(() => openScreenshot({ screenshot: shot, place: null }));
  await screen.findByTestId("screenshot-dialog");
};

describe("the screenshot dialog", () => {
  it("shows the picture first and sends or saves nothing by itself", async () => {
    await open();
    expect(screen.getByRole("img", { name: "The screen of the C64" })).toHaveAttribute("src", "blob:picture");
    expect(screen.getByText(shot.filename)).toBeInTheDocument();
    expect(output.save).not.toHaveBeenCalled();
    expect(output.share).not.toHaveBeenCalled();
  });

  it("saves once and says where the picture went", async () => {
    await open();
    fireEvent.click(screen.getByTestId("screenshot-save"));
    expect(await screen.findByRole("status")).toHaveTextContent("Saved to the album C64 Commander");
    expect(output.save).toHaveBeenCalledWith(shot);
    expect(screen.getByTestId("screenshot-save")).toBeDisabled();
    expect(screen.getByTestId("screenshot-share")).toBeEnabled();
  });

  it("lets the user save again after the question where to put it was closed", async () => {
    output.save.mockResolvedValue(null);
    await open();
    fireEvent.click(screen.getByTestId("screenshot-save"));
    await waitFor(() => expect(screen.getByTestId("screenshot-save")).toBeEnabled());
    expect(screen.queryByTestId("screenshot-notice")).not.toBeInTheDocument();
  });

  it.each([
    ["screenshot-save", output.save, "Could not save the screenshot."],
    ["screenshot-share", output.share, "Could not share the screenshot."],
  ])("shows a failure of %s in the dialog and keeps the picture", async (testId, action, text) => {
    action.mockRejectedValue(new Error("disk full"));
    await open();
    fireEvent.click(screen.getByTestId(testId));
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(screen.getByTestId("screenshot-preview")).toBeInTheDocument();
  });

  it("offers only what this device can do", async () => {
    output.canSave = false;
    output.canShare = false;
    await open();
    expect(screen.queryByTestId("screenshot-save")).not.toBeInTheDocument();
    expect(screen.queryByTestId("screenshot-share")).not.toBeInTheDocument();
  });

  it("closes and frees the picture", async () => {
    await open();
    fireEvent.keyDown(screen.getByTestId("screenshot-dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("screenshot-dialog")).not.toBeInTheDocument());
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:picture");
    expect(getScreenshotState().screenshot).toBeNull();
  });
});

describe("requestScreenshot", () => {
  it("takes one picture at a time", async () => {
    let finish: (value: typeof shot) => void = () => {};
    taker.take.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const first = requestScreenshot();
    await requestScreenshot();
    expect(getScreenshotState().taking).toBe(true);
    finish(shot);
    await first;
    expect(taker.take).toHaveBeenCalledTimes(1);
    expect(getScreenshotState()).toMatchObject({ taking: false, notice: { screenshot: shot }, screenshot: null });
  });

  it.each([
    [new ScreenshotError("The C64 did not answer."), "The C64 did not answer."],
    [new Error("ECONNRESET"), "Something went wrong. Try again."],
  ])("reports a failure in words for the user", async (error, description) => {
    taker.take.mockRejectedValue(error);
    await requestScreenshot();
    expect(reportUserError).toHaveBeenCalledWith(expect.objectContaining({ description, error }));
    expect(getScreenshotState()).toMatchObject({ taking: false, notice: null, screenshot: null });
  });
});
