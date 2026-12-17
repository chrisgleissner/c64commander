/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { test, expect, type Page } from "@playwright/test";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { applyOfflineMode } from "./connectionHelpHarness";
import { seedUiMocks } from "./uiMocks";
import { disableTraceAssertions } from "./traceUtils";
import { allowWarnings } from "./testArtifacts";
import { TOUR_STATE_KEY, WELCOME_STATE_KEY } from "./tourState";
import { variant } from "../src/generated/variant";

/**
 * The phone moves between mobile data and Wi-Fi while the app stays open, for example from the notification shade.
 * The mock network status carries the type; changing it after launch is reported with an event, as the platform does.
 */

const ANSWERED_AT = 1_760_000_000_000;
const tour = JSON.stringify({ completedAt: null, skippedAt: ANSWERED_AT, lastStepId: null, deviceStepsPending: false });
const welcome = JSON.stringify({ completedAt: null, skippedAt: ANSWERED_AT, choice: null });
const VIEWPORT = variant.appId === "c64commander" ? { width: 393, height: 727 } : { width: 320, height: 427 };

type Transport = "wifi" | "cellular";

// Shorter than the background probe interval, so only a card that follows the network type itself can pass.
const FOLLOWS_AT_ONCE_MS = 1_500;

// The quiet period plus a check; the background probe after 25 s offline is further away than this.
const CHECKED_BEFORE_BACKGROUND_PROBE_MS = 6_000;

const connectionState = (page: Page) =>
  page.evaluate(
    () =>
      document.querySelector<HTMLElement>('[data-panel-position="1"] [data-testid="unified-health-badge"]')?.dataset
        .connectionState ?? "unknown",
  );

const switchNetwork = (page: Page, transport: Transport) =>
  page.evaluate((next) => {
    (window as Window & { __c64uMockNetworkStatus?: object }).__c64uMockNetworkStatus = {
      online: true,
      supported: true,
      transport: next,
    };
    window.dispatchEvent(new Event("c64u-mock-network-status"));
  }, transport);

test.describe("the phone switches between mobile data and Wi-Fi", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Network type changes; no traced user journey.");
    allowWarnings(testInfo, "The saved C64 is unreachable while the phone is on mobile data.");
    test.setTimeout(90_000);
    server = await createMockC64Server({});
    await page.setViewportSize(VIEWPORT);
    await page.route(
      (url) => url.hostname !== "127.0.0.1" && url.hostname !== "localhost",
      (route) => route.abort("addressunreachable"),
    );
  });

  test.afterEach(async () => {
    await server.close();
  });

  const launch = async (page: Page, transport: Transport) => {
    await seedUiMocks(page, server.baseUrl);
    await page.addInitScript(
      ({ tourKey, tourState, welcomeKey, welcomeState, transport }) => {
        if (sessionStorage.getItem("__scenarioSeeded") !== "1") {
          sessionStorage.setItem("__scenarioSeeded", "1");
          localStorage.setItem(tourKey, tourState);
          localStorage.setItem(welcomeKey, welcomeState);
          localStorage.removeItem("c64u_startup_mode");
          localStorage.setItem("c64u_startup_discovery_window_ms", "1500");
          localStorage.setItem("c64u_automatic_demo_mode_enabled", "0");
        }
        const win = window as Window & {
          __c64uAllowBackgroundRediscovery?: boolean;
          __c64uPlatformOverride?: string;
          __c64uMockNetworkStatus?: object;
          __c64uMockDeviceDiscovery?: object;
        };
        win.__c64uAllowBackgroundRediscovery = true;
        win.__c64uPlatformOverride = "android";
        win.__c64uMockNetworkStatus = { online: true, supported: true, transport };
        win.__c64uMockDeviceDiscovery = {
          supported: true,
          scannedHosts: 254,
          elapsedMs: 50,
          unsupported: false,
          candidates: [],
        };
      },
      { tourKey: TOUR_STATE_KEY, tourState: tour, welcomeKey: WELCOME_STATE_KEY, welcomeState: welcome, transport },
    );
    await page.goto("/", { waitUntil: "domcontentloaded" });
  };

  const dismissNoC64Dialog = async (page: Page) => {
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  };

  test("the connection help names the missing Wi-Fi while on mobile data and stops once the phone is back on Wi-Fi", async ({
    page,
  }) => {
    await applyOfflineMode(server, "refused");
    await launch(page, "cellular");
    await dismissNoC64Dialog(page);
    const card = page.getByTestId("home-connection-help-card");

    await expect(card).toHaveAttribute("data-situation", "phone-off-network");
    await switchNetwork(page, "wifi");
    await expect(card).not.toHaveAttribute("data-situation", "phone-off-network", { timeout: FOLLOWS_AT_ONCE_MS });
    await switchNetwork(page, "cellular");
    await expect(card).toHaveAttribute("data-situation", "phone-off-network", { timeout: FOLLOWS_AT_ONCE_MS });
  });

  test("switching from mobile data to Wi-Fi reaches the C64 within seconds, without leaving the app", async ({
    page,
  }) => {
    server.setReachable(false);
    await launch(page, "cellular");
    await dismissNoC64Dialog(page);
    await page.waitForTimeout(25_000);
    expect(await connectionState(page)).toBe("OFFLINE_NO_DEMO");
    server.setReachable(true);
    const requestsBefore = server.requests.length;

    await switchNetwork(page, "wifi");

    await expect
      .poll(() => connectionState(page), { timeout: CHECKED_BEFORE_BACKGROUND_PROBE_MS })
      .toBe("REAL_CONNECTED");
    test.info().annotations.push({
      type: "requests",
      description: `${server.requests.length - requestsBefore} requests from the switch to the connected state`,
    });
  });

  test("switching from Wi-Fi to mobile data shows an unreachable C64 as offline within seconds", async ({ page }) => {
    await launch(page, "wifi");
    await expect.poll(() => connectionState(page), { timeout: 20_000 }).toBe("REAL_CONNECTED");
    server.setReachable(false);

    await switchNetwork(page, "cellular");

    await expect
      .poll(() => connectionState(page), { timeout: CHECKED_BEFORE_BACKGROUND_PROBE_MS })
      .toBe("OFFLINE_NO_DEMO");
  });
});
