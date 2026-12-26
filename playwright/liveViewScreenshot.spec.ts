/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import fs from "node:fs";
import { test, expect } from "@playwright/test";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { seedUiMocks } from "./uiMocks";
import { disableTraceAssertions } from "./traceUtils";
import { DISPLAY_PROFILE_VIEWPORTS } from "./displayProfileViewports";
import { enableKeypad, ringFocus } from "./focusRing";
import { installLiveViewStreamStub } from "./liveViewStreamStub";

const MIN_TARGET_PX = 44;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test.describe("Live View screenshot of the C64 screen @layout", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Live View screenshot coverage; trace assertions disabled.");
    server = await createMockC64Server({}, {}, { screenshot: false });
    await seedUiMocks(page, server.baseUrl);
    await enableKeypad(page);
    await installLiveViewStreamStub(page);
    await page.addInitScript(() => localStorage.setItem("c64u_display_profile_override", "compact"));
    await page.setViewportSize(DISPLAY_PROFILE_VIEWPORTS.compact.viewport);
    await page.goto("/");
    await page.waitForFunction(() => document.documentElement.dataset.displayProfile === "compact");
    await page.getByTestId("home-machine-inline-openGameMode").click();
    await expect(page.getByTestId("remote-input-sheet")).toHaveAttribute("data-game-mode", "true");
  });

  test.afterEach(async () => {
    await server.close();
  });

  test("the control row still fits at 320 px with every control at full size", async ({ page }) => {
    const controls = page.getByTestId("av-mirror-immersive-controls");
    await page.getByTestId("remote-input-sheet").getByTestId("av-mirror-immersive").hover();
    const layout = await controls.evaluate((row) => ({
      row: row.getBoundingClientRect().toJSON() as DOMRect,
      buttons: Array.from(row.querySelectorAll("button"), (button) => ({
        name: button.getAttribute("aria-label") ?? "?",
        box: button.getBoundingClientRect().toJSON() as DOMRect,
      })),
    }));
    expect(layout.row.x, "row left edge").toBeGreaterThanOrEqual(0);
    expect(layout.row.x + layout.row.width, "row right edge").toBeLessThanOrEqual(320.5);
    expect(layout.buttons.map((button) => button.name)).not.toContain("Screenshot");
    expect(layout.buttons).toHaveLength(5);
    const camera = await page.getByTestId("av-immersive-screenshot").boundingBox();
    expect(camera!.width).toBeGreaterThanOrEqual(MIN_TARGET_PX - 0.5);
    expect(camera!.height).toBeGreaterThanOrEqual(MIN_TARGET_PX - 0.5);
    for (const { name, box } of layout.buttons) {
      expect(box.width, `${name} width`).toBeGreaterThanOrEqual(MIN_TARGET_PX - 0.5);
      expect(box.height, `${name} height`).toBeGreaterThanOrEqual(MIN_TARGET_PX - 0.5);
    }
  });

  test("the keypad takes a screenshot of the stream and saves a PNG enlarged four times", async ({ page }) => {
    await page.getByTestId("remote-input-sheet").getByTestId("av-mirror-immersive").hover();
    await expect(page.getByTestId("av-mirror-immersive-controls")).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press("F2");
    const item = page.getByTestId("remote-input-controls-menu").getByTestId("remote-input-menu-screenshot");
    await expect(item).toBeVisible();
    await page.evaluate(() =>
      Promise.allSettled(
        document
          .getAnimations()
          .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
          .map((animation) => animation.finished),
      ),
    );
    const box = await item.boundingBox();
    expect(box!.height, "Screenshot menu entry height").toBeGreaterThanOrEqual(MIN_TARGET_PX - 0.5);
    expect(await ringFocus(page, item, 12), "the keypad could not reach Screenshot").toBe(true);

    // Saving needs no second step: on the web it is a download.
    const download = page.waitForEvent("download");
    await page.keyboard.press("Enter");
    const file = await download;

    expect(file.suggestedFilename()).toMatch(/^c64-screen-\d{8}-\d{6}\.png$/);
    const bytes = fs.readFileSync((await file.path())!);
    expect(bytes.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    expect({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }).toEqual({ width: 1536, height: 1088 });
    // A keypad cannot reach the notice over a sheet, so it gets the dialog with the picture already saved.
    const dialog = page.getByTestId("screenshot-dialog");
    await expect(dialog.getByTestId("screenshot-notice")).toContainText("Downloaded as");
    await expect(dialog.getByTestId("screenshot-save")).toBeDisabled();
  });
});
