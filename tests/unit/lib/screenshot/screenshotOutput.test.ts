/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ native: true, plugin: true }));
const shareFile = vi.hoisted(() => vi.fn());
const savePng = vi.hoisted(() => vi.fn());
vi.mock("@/lib/native/platform", async (original) => ({
  ...(await original<typeof import("@/lib/native/platform")>()),
  isNativePlatform: () => platform.native,
}));
vi.mock("@capacitor/core", async (original) => {
  const actual = await original<typeof import("@capacitor/core")>();
  return {
    ...actual,
    Capacitor: { ...actual.Capacitor, isPluginAvailable: () => platform.plugin },
    registerPlugin: (name: string) => (name === "Gallery" ? { savePng } : actual.registerPlugin(name)),
  };
});
vi.mock("@/lib/config/settingsExportShare", async (original) => ({
  ...(await original<typeof import("@/lib/config/settingsExportShare")>()),
  shareFile,
}));

import { variant } from "@/generated/variant";
import {
  canSaveScreenshot,
  canShareScreenshot,
  saveScreenshot,
  shareScreenshot,
} from "@/lib/screenshot/screenshotOutput";

const screenshot = { png: new Blob(["png"], { type: "image/png" }), filename: "c64-screen-20261112-183000.png" };
const file = expect.objectContaining({ filename: screenshot.filename, mimeType: "image/png", content: screenshot.png });

beforeEach(() => {
  platform.native = true;
  platform.plugin = true;
  shareFile.mockReset().mockResolvedValue("shared");
  savePng.mockReset().mockResolvedValue({ saved: true, album: true });
  Object.assign(navigator, { share: undefined, canShare: undefined });
});

describe("on a phone", () => {
  it("shares the PNG as a file and tells a closed share sheet from a shared one", async () => {
    expect(canShareScreenshot(screenshot)).toBe(true);
    await expect(shareScreenshot(screenshot)).resolves.toBe(true);
    expect(shareFile).toHaveBeenCalledWith(file);
    shareFile.mockResolvedValue("cancelled");
    await expect(shareScreenshot(screenshot)).resolves.toBe(false);
  });

  it("saves the bytes into the album of the app", async () => {
    await expect(saveScreenshot(screenshot)).resolves.toBe(`Saved to the album ${variant.displayName}`);
    expect(savePng).toHaveBeenCalledWith({
      filename: screenshot.filename,
      album: variant.displayName,
      data: btoa("png"),
    });
  });

  it("says where the picture went when the user chose the place, and nothing when the user closed the question", async () => {
    savePng.mockResolvedValue({ saved: true, album: false });
    await expect(saveScreenshot(screenshot)).resolves.toBe(`Saved as ${screenshot.filename}`);
    savePng.mockResolvedValue({ saved: false, album: false });
    await expect(saveScreenshot(screenshot)).resolves.toBeNull();
  });

  it("leaves saving to the share sheet where the plugin is missing, as on iOS", () => {
    platform.plugin = false;
    expect(canSaveScreenshot()).toBe(false);
    expect(canShareScreenshot(screenshot)).toBe(true);
  });
});

describe("in a browser", () => {
  beforeEach(() => {
    platform.native = false;
  });

  it("downloads the picture on Save", async () => {
    expect(canSaveScreenshot()).toBe(true);
    await expect(saveScreenshot(screenshot)).resolves.toBe(`Downloaded as ${screenshot.filename}`);
    expect(shareFile).toHaveBeenCalledWith(file);
  });

  it("offers Share only where the browser can share a picture", async () => {
    expect(canShareScreenshot(screenshot)).toBe(false);
    const share = vi.fn(async (_data: ShareData) => undefined);
    Object.assign(navigator, { share, canShare: (data: ShareData) => data.files?.[0].type === "image/png" });
    expect(canShareScreenshot(screenshot)).toBe(true);
    await expect(shareScreenshot(screenshot)).resolves.toBe(true);
    expect(share.mock.calls[0][0].files?.[0].name).toBe(screenshot.filename);
  });

  it("treats a closed share sheet as no failure, and reports a real one", async () => {
    const share = vi.fn().mockRejectedValueOnce(new DOMException("closed", "AbortError"));
    Object.assign(navigator, { share });
    await expect(shareScreenshot(screenshot)).resolves.toBe(false);
    share.mockRejectedValueOnce(new Error("no target"));
    await expect(shareScreenshot(screenshot)).rejects.toThrow("no target");
  });
});
