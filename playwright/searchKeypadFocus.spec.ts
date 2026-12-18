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
    test(`key 7 ${delayAfterTabKey} ms after the jump to Home leaves the focus in the field, whatever the page does next`, async ({
      page,
    }) => {
      const cpu = await throttleCpu(page, 4);
      await page.keyboard.press("2");
      await expect(page).toHaveURL(/\/play$/);
      await page.waitForTimeout(1500);
      await page.keyboard.press("1");
      await expect(page).toHaveURL(/\/$/);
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
    await page.keyboard.press("7");
    await expect(page.getByTestId("search-input")).toBeFocused();

    await page.evaluate(() => {
      (document.querySelector('[data-testid="home-search-field"]') as HTMLElement).focus();
    });
    expect(await focusedTestId(page)).toBe("home-search-field");
    const standingBefore = await selectedTestId(page);
    await page.keyboard.press("ArrowDown");

    await expect(page.getByTestId("search-input")).toBeFocused();
    expect(await selectedTestId(page)).toBe(standingBefore);
  });

  test("with the focus on the page behind the overlay, the next typed character reaches the field", async ({
    page,
  }) => {
    await page.keyboard.press("7");
    await expect(page.getByTestId("search-input")).toBeFocused();
    await page.keyboard.type("sid");
    await page.evaluate(() => {
      (document.querySelector('[data-testid="home-search-field"]') as HTMLElement).focus();
    });

    await page.keyboard.press("x");
    await page.keyboard.press("y");

    await expect(page.getByTestId("search-input")).toHaveValue("sidxy");
  });

  test("a digit claimed from the page types what the same digit types in the field, whichever edition runs", async ({
    page,
  }) => {
    await page.keyboard.press("7");
    const field = page.getByTestId("search-input");
    await expect(field).toBeFocused();
    await page.keyboard.press("2");
    const typedInField = await field.inputValue();
    await field.fill("");
    await page.waitForTimeout(1200);
    await page.evaluate(() => {
      (document.querySelector('[data-testid="home-search-field"]') as HTMLElement).focus();
    });

    await page.keyboard.press("2");

    await expect(field).toHaveValue(typedInField);
    expect(typedInField).toMatch(/^(2|a)$/);
  });

  test("guard: Escape closes the overlay and the page stays when the focus is on the page behind it (the overlay's own listener also does this)", async ({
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
