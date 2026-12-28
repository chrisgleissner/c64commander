/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { test, expect, type Page } from "@playwright/test";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { seedUiMocks } from "./uiMocks";
import { disableTraceAssertions } from "./traceUtils";
import { DISPLAY_PROFILE_VIEWPORTS } from "./displayProfileViewports";
import { installLiveViewStreamStub } from "./liveViewStreamStub";
import { openAllCards } from "./cards";

const shots = process.env.LIVE_FULL_SHOTS;
const shoot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

const within = async (page: Page, testId: string) => {
  const box = await page.getByTestId(testId).boundingBox();
  const viewport = page.viewportSize()!;
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
  return box!;
};

const phone = DISPLAY_PROFILE_VIEWPORTS.medium.viewport;
const layouts = [
  { name: "portrait", profile: "medium", viewport: phone },
  { name: "landscape", profile: "medium", viewport: { width: phone.height, height: phone.width } },
  { name: "compact", profile: "compact", viewport: DISPLAY_PROFILE_VIEWPORTS.compact.viewport },
];

test.describe("Live View full screen and screenshots @layout", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Live View layout coverage; trace assertions disabled.");
    server = await createMockC64Server({}, {}, { screenshot: false });
    await seedUiMocks(page, server.baseUrl);
    await installLiveViewStreamStub(page);
    // Android offers a share sheet; this stands in for it, so that Share is drawn and can be counted.
    await page.addInitScript(() =>
      Object.assign(navigator, {
        canShare: () => true,
        share: async (data: ShareData) => {
          const picture = await createImageBitmap(data.files![0]);
          Object.assign(window, { __shared: `${data.files![0].type} ${picture.width}x${picture.height}` });
        },
      }),
    );
  });

  test.afterEach(async () => {
    await server.close();
  });

  const start = async (page: Page, layout: (typeof layouts)[number]) => {
    await page.addInitScript(
      (profile) => localStorage.setItem("c64u_display_profile_override", profile),
      layout.profile,
    );
    await page.setViewportSize(layout.viewport);
    await page.goto("/");
  };

  const inputRequests = () => server.requests.filter((request) => request.url.includes("machine:input"));
  const videoRequests = () => server.requests.filter((request) => request.url.includes("streams/video"));

  for (const layout of layouts) {
    test(`the picture fills the app and Back closes only that view, ${layout.name}`, async ({ page }) => {
      await start(page, layout);
      const card = page.locator('[data-slot-active="true"]').getByTestId("live-view-card");
      await card.scrollIntoViewIfNeeded();
      await openAllCards(card);
      await card.getByTestId("av-video-toggle").click();
      const open = card.getByTestId("live-view-full-screen-open");
      await open.scrollIntoViewIfNeeded();
      await expect(card.getByTestId("av-mirror-preview")).toBeVisible();
      // The overlay goes when the first picture is painted.
      await expect(card.getByTestId("av-mirror-preview")).not.toContainText("Connecting");
      await page.waitForTimeout(700);
      await open.scrollIntoViewIfNeeded();
      await shoot(page, `card-${layout.name}`);
      const started = videoRequests().length;

      await open.click();
      const view = page.getByTestId("live-view-full-screen");
      await expect(view).toBeVisible();
      await page.waitForTimeout(500);
      const surface = await within(page, "live-view-full-screen");
      expect(surface.width).toBe(layout.viewport.width);
      expect(surface.height).toBe(layout.viewport.height);
      const stage = await within(page, "av-mirror-immersive-stage");
      expect(Math.max(stage.width / layout.viewport.width, stage.height / layout.viewport.height)).toBeGreaterThan(
        0.97,
      );
      for (const id of ["live-view-full-screen-close", "av-immersive-screenshot", "av-mirror-immersive-controls"]) {
        await within(page, id);
      }
      await shoot(page, `full-${layout.name}`);

      await page.getByTestId("av-immersive-screenshot").click();
      const thumbnail = page.getByTestId("screenshot-thumbnail");
      await expect(thumbnail).toContainText("Saved");
      await within(page, "screenshot-thumbnail");
      const notice = (await thumbnail.boundingBox())!;
      expect(Math.abs(notice.x + notice.width / 2 - layout.viewport.width / 2)).toBeLessThanOrEqual(2);
      await shoot(page, `saved-${layout.name}`);
      // Second tap: the share sheet gets the PNG itself, enlarged four times.
      await page.getByTestId("screenshot-thumbnail-share").click();
      await expect
        .poll(() => page.evaluate(() => (window as { __shared?: string }).__shared))
        .toBe("image/png 1536x1088");
      await page.getByLabel("Open the screenshot").click();
      await expect(page.getByTestId("screenshot-dialog")).toBeVisible();
      await expect(view).toBeVisible();
      await page.waitForTimeout(400);
      await shoot(page, `dialog-${layout.name}`);

      await page.keyboard.press("Escape");
      await expect(page.getByTestId("screenshot-dialog")).toBeHidden();
      await expect(view).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(view).toBeHidden();
      await expect(card.getByTestId("av-mirror-preview")).toBeVisible();
      expect(videoRequests()).toHaveLength(started);
      expect(inputRequests()).toHaveLength(0);
    });
  }

  for (const layout of layouts) {
    test(`a screenshot in Game Mode keeps the game going, ${layout.name}`, async ({ page }) => {
      await start(page, layout);
      await page.getByTestId("home-machine-inline-openGameMode").click();
      const sheet = page.getByTestId("remote-input-sheet");
      await expect(sheet).toHaveAttribute("data-game-mode", "true");
      const camera = page.getByTestId("av-immersive-screenshot");
      await expect(camera).toBeVisible();
      await page.keyboard.down("ArrowUp");
      await expect(sheet).toHaveAttribute("data-held-joystick", /up/);
      await page.waitForTimeout(3000);
      const sent = inputRequests().length;

      // One tap, long after the other controls have faded.
      await camera.click();
      const thumbnail = page.getByTestId("screenshot-thumbnail");
      await expect(thumbnail).toContainText("Saved");
      await expect(sheet).toHaveAttribute("data-held-joystick", /up/);
      await expect(page.getByTestId("screenshot-dialog")).toBeHidden();
      expect(inputRequests()).toHaveLength(sent);
      await within(page, "screenshot-thumbnail");
      const top = await thumbnail.boundingBox();
      expect(top!.y + top!.height).toBeLessThan(layout.viewport.height / 2);
      await shoot(page, `game-${layout.name}`);
      await page.keyboard.up("ArrowUp");
      await expect(sheet).not.toHaveAttribute("data-held-joystick", /up/);
      await expect(sheet).toBeVisible();
    });
  }
});
