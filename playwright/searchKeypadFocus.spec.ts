/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { test, expect, type CDPSession, type Page } from "@playwright/test";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { seedUiMocks } from "./uiMocks";
import { disableTraceAssertions } from "./traceUtils";
import { DISPLAY_PROFILE_VIEWPORTS } from "./displayProfileViewports";
import { KEY_SELECTED_ATTRIBUTE as SELECTED, enableKeypad } from "./focusRing";

/**
 * The search overlay owns focus and keys from the moment key 7 opens it. On the keypad handset it
 * sometimes did not: the focus stayed on the page, the direction keys moved the hidden page and Back
 * left the page instead of closing the overlay. Every try here uses keys only.
 */

const focusedTestId = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset?.testid ?? null);

const selectedTestId = (page: Page) =>
  page.evaluate(
    (attribute) => document.querySelector(`[${attribute}="true"]`)?.getAttribute("data-testid") ?? null,
    SELECTED,
  );

const throttleCpu = async (page: Page, rate: number): Promise<CDPSession> => {
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate });
  return session;
};

test.describe("search overlay owns focus and keys", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Focus behavior only; no traced journey.");
    server = await createMockC64Server({});
    await seedUiMocks(page, server.baseUrl);
    await enableKeypad(page);
    await page.addInitScript(() => localStorage.setItem("c64u_display_profile_override", "compact"));
    await page.setViewportSize(DISPLAY_PROFILE_VIEWPORTS.compact.viewport);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.locator("nav.tab-bar").first().waitFor({ state: "visible", timeout: 30_000 });
    await page.waitForFunction(
      () => document.querySelector('[data-testid="app-shell"]')?.getAttribute("data-launch-phase") === "app-ready",
    );
    await page.waitForTimeout(500);
  });

  test.afterEach(async () => {
    await server.close();
  });

  for (const delayAfterTabKey of [0, 60, 250, 900, 2200]) {
    test(`key 7 ${delayAfterTabKey} ms after key 1 leaves the focus in the field, whatever the page does next`, async ({
      page,
    }) => {
      const cpu = await throttleCpu(page, 4);
      for (let step = 0; step < 6; step += 1) await page.keyboard.press("ArrowDown");
      await page.keyboard.press("1");
      await page.waitForTimeout(delayAfterTabKey);

      await page.keyboard.press("7");
      await expect(page.getByTestId("search-overlay")).toBeVisible();
      await expect(page.getByTestId("search-input")).toBeFocused();

      // Past the three seconds in which a tab jump may still move the ring.
      await page.waitForTimeout(3600);
      expect(await focusedTestId(page)).toBe("search-input");

      for (let step = 0; step < 3; step += 1) await page.keyboard.press("ArrowDown");
      expect(await focusedTestId(page)).toBe("search-input");
      await cpu.detach();
    });
  }

  test("with the focus moved onto the page behind the overlay, a direction key brings it back and steers nothing", async ({
    page,
  }) => {
    for (let step = 0; step < 4; step += 1) await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(300);
    const standingBefore = await selectedTestId(page);
    await page.keyboard.press("7");
    await expect(page.getByTestId("search-input")).toBeFocused();

    await page.evaluate(() => {
      (document.querySelector('[data-testid="home-search-field"]') as HTMLElement).focus();
    });
    expect(await focusedTestId(page)).toBe("home-search-field");
    await page.keyboard.press("ArrowDown");

    await expect(page.getByTestId("search-input")).toBeFocused();
    expect(await selectedTestId(page)).toBe(standingBefore);
  });

  test("with the focus on the page behind the overlay, Escape closes the overlay and the page stays", async ({
    page,
  }) => {
    await page.keyboard.press("7");
    await expect(page.getByTestId("search-input")).toBeFocused();
    await page.evaluate(() => {
      (document.querySelector('[data-testid="home-search-field"]') as HTMLElement).focus();
    });

    await page.keyboard.press("Escape");

    await expect(page.getByTestId("search-overlay")).toBeHidden();
    await expect(page).toHaveURL(/\/$/);
  });
});
