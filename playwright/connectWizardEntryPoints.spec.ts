/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { test, expect, type Page } from "@playwright/test";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { markTourTaken, seedUiMocks } from "./uiMocks";
import { allowWarnings } from "./testArtifacts";
import { disableTraceAssertions } from "./traceUtils";
import { TOUR_STATE_KEY, WELCOME_STATE_KEY } from "./tourState";

/**
 * "Connect your C64" is one button in seven places, and each one opens the same wizard by hand.
 * Opening it and closing it again must change nothing: no welcome or tour record, no start-up mode,
 * no connection.
 */

const SMALLEST = { width: 320, height: 427 };
const PHONE = { width: 393, height: 727 };
const MIN_TARGET_PX = 44;
const STARTUP_MODE_KEY = "c64u_startup_mode";

const overlay = (page: Page) => page.getByTestId("welcome-overlay");
const badge = (page: Page) => page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge").first();

const recordedState = (page: Page) =>
  page.evaluate(
    (keys: string[]) => Object.fromEntries(keys.map((key) => [key, localStorage.getItem(key)])),
    [WELCOME_STATE_KEY, TOUR_STATE_KEY, STARTUP_MODE_KEY],
  );

const runSearchAction = async (page: Page, query: string, entryId: string) => {
  await page.getByTestId("home-search-field").click();
  await page.getByTestId("search-input").fill(query);
  await page.getByTestId(`search-result-${entryId}`).click();
};

const dismissNoC64Found = async (page: Page) => {
  await page.getByRole("button", { name: "Not now" }).click({ timeout: 30_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
};

const expectWholeAndBigEnough = async (page: Page, testId: string, label: string) => {
  const button = page.getByTestId(testId);
  await button.scrollIntoViewIfNeeded();
  const box = (await button.boundingBox())!;
  expect(box.height, `${label}: height`).toBeGreaterThanOrEqual(MIN_TARGET_PX);
  expect(box.width, `${label}: width`).toBeGreaterThanOrEqual(MIN_TARGET_PX);
  const fontPx = await button.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  expect(fontPx, `${label}: label size`).toBeGreaterThanOrEqual(14);
};

test.describe("Connect your C64 beside a connected C64", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Structural assertions, not a traced journey.");
    server = await createMockC64Server({});
    await seedUiMocks(page, server.baseUrl);
  });

  test.afterEach(async () => {
    await server.close();
  });

  for (const viewport of [
    { name: "320x427", ...SMALLEST },
    { name: "393x727", ...PHONE },
  ]) {
    test(`Settings > Connection puts it first, reads Connect another C64, and opening and closing it changes nothing at ${viewport.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/settings", { waitUntil: "domcontentloaded" });
      await expect(badge(page)).toHaveAttribute("data-connection-state", "REAL_CONNECTED", { timeout: 20_000 });

      const entry = page.getByTestId("settings-connect-c64");
      await expect(entry).toHaveText("Connect another C64");
      const firstControl = await page
        .getByTestId("settings-section-connection")
        .evaluate((section) =>
          [...section.querySelectorAll<HTMLElement>("button, input, select")]
            .map((element) => element.dataset.testid ?? "")
            .find((testId) => !testId.startsWith("settings-section-")),
        );
      expect(firstControl, "the first control inside the Connection section").toBe("settings-connect-c64");
      await expectWholeAndBigEnough(page, "settings-connect-c64", viewport.name);

      const before = await recordedState(page);
      await entry.focus();
      await page.keyboard.press("Enter");
      await expect(overlay(page)).toBeVisible();
      await expect(overlay(page)).toHaveAttribute("data-welcome-step", "current");
      await expect(overlay(page).getByRole("heading", { level: 2 })).toContainText("Connected to");

      await page.keyboard.press("Escape");
      await expect(overlay(page)).toHaveCount(0);
      await expect(page).toHaveURL(/\/settings$/);
      await expect(badge(page)).toHaveAttribute("data-connection-state", "REAL_CONNECTED");
      expect(await recordedState(page), "closing wrote no record").toEqual(before);
      await expect(entry).toBeFocused();
    });
  }

  test("Docs holds it inside Fix connection problems", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto("/docs", { waitUntil: "domcontentloaded" });
    await page.getByTestId("docs-toggle-connection-problems").click();

    const entry = page.getByTestId("docs-connect-c64");
    await expect(entry).toHaveText("Connect another C64");
    await expectWholeAndBigEnough(page, "docs-connect-c64", "docs");
    await expect(page.getByTestId("docs-chapter-body-connection-problems").getByTestId("docs-connect-c64")).toHaveCount(
      1,
    );

    await entry.focus();
    await page.keyboard.press("Enter");
    await expect(overlay(page)).toBeVisible();
  });

  test("app search finds it for the words people use and opens the wizard", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByTestId("home-search-field").click();

    for (const word of ["connect", "wizard", "wifi", "not working"]) {
      await page.getByTestId("search-input").fill(word);
      await expect(page.getByTestId("search-result-action.connect-c64"), word).toBeVisible();
    }

    await page.getByTestId("search-result-action.connect-c64").click();
    await expect(overlay(page)).toBeVisible();
    await expect(page.getByTestId("search-overlay")).toHaveCount(0);
  });

  test("Diagnostics offers nothing while a C64 is connected", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(badge(page)).toHaveAttribute("data-connection-state", "REAL_CONNECTED", { timeout: 20_000 });
    await badge(page).click();
    await expect(page.getByTestId("diagnostics-sheet")).toBeVisible();
    await expect(page.getByTestId("diagnostics-connect-c64")).toHaveCount(0);
  });
});

test.describe("Connect your C64 while nothing is connected", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Structural assertions, not a traced journey.");
    await page.addInitScript(() => {
      localStorage.setItem("c64u_demo_mode_enabled", "0");
      localStorage.removeItem("c64u_automatic_demo_mode_enabled");
      localStorage.setItem("c64u_startup_discovery_window_ms", "1000");
      localStorage.setItem("c64u_background_rediscovery_interval_ms", "60000");
    });
  });

  for (const viewport of [
    { name: "320x427", ...SMALLEST },
    { name: "393x727", ...PHONE },
  ]) {
    test(`Home offers it as the main button of its card and closing the wizard leaves Home as it was at ${viewport.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await dismissNoC64Found(page);
      const entry = page.getByTestId("home-connect-c64-wizard");
      await expect(entry).toHaveText("Connect your C64", { timeout: 30_000 });
      await expect(page.getByTestId("home-connect-c64-setup")).toHaveCount(0);
      await expectWholeAndBigEnough(page, "home-connect-c64-wizard", viewport.name);

      const before = await recordedState(page);
      await entry.focus();
      await page.keyboard.press("Enter");
      await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connect");

      await page.keyboard.press("Escape");
      await expect(overlay(page)).toHaveCount(0);
      await expect(entry).toBeVisible();
      expect(await recordedState(page), "closing wrote no record").toEqual(before);
    });
  }

  test("tapping the status badge opens Diagnostics, which offers it", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(badge(page)).toHaveAttribute("data-connection-state", "OFFLINE_NO_DEMO", { timeout: 30_000 });
    await dismissNoC64Found(page);
    await expect(page.getByTestId("home-connect-c64-wizard")).toBeVisible();

    await badge(page).click();
    const entry = page.getByTestId("diagnostics-connect-c64");
    await expect(entry).toHaveText("Connect your C64");
    await expectWholeAndBigEnough(page, "diagnostics-connect-c64", "Diagnostics");

    await entry.focus();
    await page.keyboard.press("Enter");
    await expect(overlay(page)).toBeVisible();
  });
});

test.describe("Connect your C64 in Demo Mode", () => {
  let device: Awaited<ReturnType<typeof createMockC64Server>>;
  let demo: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Structural assertions, not a traced journey.");
    allowWarnings(testInfo, "The configured C64 is deliberately unreachable.");
    device = await createMockC64Server({});
    device.setReachable(false);
    demo = await createMockC64Server({});
    await markTourTaken(page);
    await page.addInitScript(
      (seed: { deviceHost: string; deviceBaseUrl: string; demoBaseUrl: string }) => {
        const win = window as Window & {
          __c64uTestProbeEnabled?: boolean;
          __c64uPlatformOverride?: string;
          __c64uMockNetworkStatus?: object;
          __c64uMockDeviceDiscovery?: object;
          __c64uMockServerBaseUrl?: string;
          __c64uExpectedBaseUrl?: string;
          __c64uAllowedBaseUrls?: string[];
        };
        win.__c64uTestProbeEnabled = true;
        win.__c64uExpectedBaseUrl = seed.deviceBaseUrl;
        win.__c64uAllowedBaseUrls = [seed.deviceBaseUrl, seed.demoBaseUrl];
        win.__c64uPlatformOverride = "android";
        win.__c64uMockNetworkStatus = { online: false, supported: true };
        win.__c64uMockDeviceDiscovery = { candidates: [] };
        win.__c64uMockServerBaseUrl = seed.demoBaseUrl;
        localStorage.setItem("c64u_device_host", seed.deviceHost);
        localStorage.setItem("c64u_startup_discovery_window_ms", "1200");
        localStorage.setItem("c64u_background_rediscovery_interval_ms", "60000");
        localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
        localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
        sessionStorage.removeItem("c64u_demo_interstitial_shown");
        sessionStorage.removeItem("c64u_demo_mode_pinned");
      },
      { deviceHost: new URL(device.baseUrl).host, deviceBaseUrl: device.baseUrl, demoBaseUrl: demo.baseUrl },
    );
  });

  test.afterEach(async () => {
    await demo.close();
    await device.close();
  });

  test("Home offers it, and closing the wizard leaves Demo Mode as it was", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByTestId("demo-interstitial-continue").click({ timeout: 30_000 });
    await expect(badge(page)).toHaveAttribute("data-connection-state", "DEMO_ACTIVE", { timeout: 15_000 });

    const entry = page.getByTestId("home-connect-c64-demo-wizard");
    await expect(entry).toHaveText("Connect your C64");
    await expectWholeAndBigEnough(page, "home-connect-c64-demo-wizard", "Demo Mode");
    await entry.focus();
    await page.keyboard.press("Enter");
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connect");

    await page.keyboard.press("Escape");
    await expect(overlay(page)).toHaveCount(0);
    await expect(badge(page)).toHaveAttribute("data-connection-state", "DEMO_ACTIVE");
    await expect(entry).toBeVisible();
  });
});
