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
import { allowWarnings } from "./testArtifacts";
import { enableKeypad, ringFocus } from "./focusRing";
import { TOUR_STATE_KEY, WELCOME_STATE_KEY } from "./tourState";
import { variant } from "../src/generated/variant";

/**
 * Demo Mode accepted after a failed connection, then a C64 appears on the network: one quiet notice offers it,
 * and nothing connects until the user presses Connect. The first search runs 30 s after Demo Mode starts.
 */

const ANSWERED_AT = 1_760_000_000_000;
const tour = JSON.stringify({
  completedAt: null,
  skippedAt: ANSWERED_AT,
  lastStepId: null,
  deviceStepsPending: false,
});
const welcome = JSON.stringify({ completedAt: null, skippedAt: ANSWERED_AT, choice: null });
const VIEWPORT = variant.appId === "c64commander" ? { width: 393, height: 727 } : { width: 320, height: 427 };

const connectionState = (page: Page) =>
  page.evaluate(
    () =>
      document.querySelector<HTMLElement>('[data-panel-position="1"] [data-testid="unified-health-badge"]')?.dataset
        .connectionState ?? "unknown",
  );

test.describe("a C64 appears while Demo Mode is active", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Demo Mode start-up and notice; no traced user journey.");
    allowWarnings(testInfo, "The saved C64 is deliberately unreachable.");
    test.setTimeout(150_000);
    server = await createMockC64Server({});
    server.setReachable(false);
    await page.setViewportSize(VIEWPORT);
    await page.route(
      (url) => url.hostname !== "127.0.0.1" && url.hostname !== "localhost",
      (route) => route.abort("addressunreachable"),
    );
    await seedUiMocks(page, server.baseUrl);
    await enableKeypad(page);
    const port = Number(new URL(server.baseUrl).port);
    await page.addInitScript(
      ({ tourKey, tourState, welcomeKey, welcomeState, port }) => {
        if (sessionStorage.getItem("__scenarioSeeded") !== "1") {
          sessionStorage.setItem("__scenarioSeeded", "1");
          localStorage.setItem(tourKey, tourState);
          localStorage.setItem(welcomeKey, welcomeState);
          localStorage.removeItem("c64u_startup_mode");
          const saved = JSON.parse(localStorage.getItem("c64u_saved_devices:v1") ?? "null");
          if (saved) {
            for (const device of saved.devices) device.lastSuccessfulConnectionAt = null;
            localStorage.setItem("c64u_saved_devices:v1", JSON.stringify(saved));
          }
          localStorage.setItem("c64u_startup_discovery_window_ms", "1500");
          localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
          localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
        }
        const win = window as Window & {
          __c64uAllowBackgroundRediscovery?: boolean;
          __c64uPlatformOverride?: string;
          __c64uMockNetworkStatus?: object;
          __c64uMockDeviceDiscovery?: object;
        };
        win.__c64uAllowBackgroundRediscovery = true;
        win.__c64uPlatformOverride = "android";
        win.__c64uMockNetworkStatus = { online: true, supported: true, transport: "wifi" };
        const candidate = {
          id: "lan-1",
          address: "127.0.0.1",
          host: "127.0.0.1",
          httpPort: port,
          product: "C64 Ultimate",
          hostname: "C64-Ultimate-A1B2C3",
          uniqueId: "A1B2C3",
          source: ["lan-scan"],
          firmwareVersion: "1.2.1",
          coreVersion: "1.4B",
          fpgaVersion: null,
          requiresPassword: false,
          alreadySavedDeviceId: null,
          confidence: "verified",
          lastSeenAt: new Date().toISOString(),
        };
        const searchResult = (candidates: object[]) => ({
          supported: true,
          scannedHosts: 254,
          elapsedMs: 50,
          unsupported: false,
          candidates,
        });
        win.__c64uMockDeviceDiscovery = searchResult([]);
        setTimeout(() => {
          win.__c64uMockDeviceDiscovery = searchResult([candidate]);
        }, 8_000);
      },
      { tourKey: TOUR_STATE_KEY, tourState: tour, welcomeKey: WELCOME_STATE_KEY, welcomeState: welcome, port },
    );
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByTestId("demo-interstitial-continue").click();
    await expect.poll(() => connectionState(page), { timeout: 20_000 }).toBe("DEMO_ACTIVE");
  });

  test.afterEach(async () => {
    await server.close();
  });

  test("a quiet notice offers the C64 within 75 s and nothing connects by itself", async ({ page }) => {
    await expect(page.getByTestId("app-toast-title")).toHaveText("Found your C64. Connect?", { timeout: 75_000 });
    await expect(page.getByTestId("demo-found-connect")).toBeVisible();

    await page.waitForTimeout(3_000);
    expect(await connectionState(page), "Demo Mode stays until the user connects").toBe("DEMO_ACTIVE");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("a C64 listed by Settings is offered once Settings is left, with visited pages kept", async ({ page }) => {
    await page.addInitScript(() => {
      (window as Window & { __c64uCacheVisitedPages?: boolean }).__c64uCacheVisitedPages = true;
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect.poll(() => connectionState(page), { timeout: 20_000 }).toBe("DEMO_ACTIVE");

    await page.waitForTimeout(9_000);
    await page.getByTestId("tab-settings").click();
    await page.getByTestId("settings-discover-devices").click();
    await expect(page.getByText("C64-Ultimate-A1B2C3").first()).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("tab-home").click();

    await expect(page.getByTestId("app-toast-title")).toHaveText("Found your C64. Connect?", { timeout: 90_000 });
  });

  test("the keypad connects to the found C64 through the Quick menu and leaves Demo Mode", async ({ page }) => {
    await expect(page.getByTestId("demo-found-connect")).toBeVisible({ timeout: 75_000 });
    server.setReachable(true);

    await page.keyboard.press("ContextMenu");
    await expect(page.getByTestId("keypad-quick-menu")).toBeVisible();
    expect(await ringFocus(page, page.getByTestId("keypad-quick-menu-toast-action"), 20)).toBe(true);
    await expect(page.getByTestId("keypad-quick-menu-toast-action")).toContainText("Connect");
    await page.keyboard.press("Enter");

    await expect.poll(() => connectionState(page), { timeout: 30_000 }).toBe("REAL_CONNECTED");
  });
});
