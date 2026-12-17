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
import { TOUR_STATE_KEY, WELCOME_STATE_KEY } from "./tourState";
import { variant } from "../src/generated/variant";

/**
 * A user who never reached a C64 is offline on Home with the connection help showing, and a C64 appears on the
 * network. Background rediscovery is switched off, so only the check that belongs to the help card can find it.
 */

const ANSWERED_AT = 1_760_000_000_000;
const tour = JSON.stringify({ completedAt: null, skippedAt: ANSWERED_AT, lastStepId: null, deviceStepsPending: false });
const welcome = JSON.stringify({ completedAt: null, skippedAt: ANSWERED_AT, choice: null });
const VIEWPORT = variant.appId === "c64commander" ? { width: 393, height: 727 } : { width: 320, height: 427 };

const FOUND_C64 = {
  id: "lan-1",
  address: "192.168.77.20",
  host: "192.168.77.20",
  httpPort: 80,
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
};

const connectionState = (page: Page) =>
  page.evaluate(
    () =>
      document.querySelector<HTMLElement>('[data-panel-position="1"] [data-testid="unified-health-badge"]')?.dataset
        .connectionState ?? "unknown",
  );

test.describe("a C64 appears while the connection help is showing for a user who never connected", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Start-up and discovery; no traced user journey.");
    allowWarnings(testInfo, "The saved C64 is deliberately unreachable.");
    test.setTimeout(120_000);
    server = await createMockC64Server({});
    server.setReachable(false);
    await page.setViewportSize(VIEWPORT);
    await page.route(
      (url) => url.hostname !== "127.0.0.1" && url.hostname !== "localhost",
      (route) => route.abort("addressunreachable"),
    );
  });

  test.afterEach(async () => {
    await server.close();
  });

  const launch = async (page: Page, connectedBefore: boolean) => {
    await seedUiMocks(page, server.baseUrl);
    await page.addInitScript(
      ({ tourKey, tourState, welcomeKey, welcomeState, found, connectedBefore }) => {
        if (sessionStorage.getItem("__scenarioSeeded") !== "1") {
          sessionStorage.setItem("__scenarioSeeded", "1");
          localStorage.setItem(tourKey, tourState);
          localStorage.setItem(welcomeKey, welcomeState);
          localStorage.removeItem("c64u_startup_mode");
          const saved = JSON.parse(localStorage.getItem("c64u_saved_devices:v1") ?? "null");
          if (saved) {
            for (const device of saved.devices) {
              device.lastSuccessfulConnectionAt = connectedBefore ? "2026-01-01T00:00:00.000Z" : null;
            }
            localStorage.setItem("c64u_saved_devices:v1", JSON.stringify(saved));
          }
          localStorage.setItem("c64u_startup_discovery_window_ms", "1500");
          localStorage.setItem("c64u_automatic_demo_mode_enabled", "0");
        }
        const win = window as Window & {
          __c64uAllowBackgroundRediscovery?: boolean;
          __c64uPlatformOverride?: string;
          __c64uMockNetworkStatus?: object;
          __c64uMockDeviceDiscovery?: object;
        };
        win.__c64uAllowBackgroundRediscovery = false;
        win.__c64uPlatformOverride = "android";
        win.__c64uMockNetworkStatus = { online: true, supported: true, transport: "wifi" };
        const searchResult = (candidates: object[]) => ({
          supported: true,
          scannedHosts: 254,
          elapsedMs: 50,
          unsupported: false,
          candidates,
        });
        win.__c64uMockDeviceDiscovery = searchResult([]);
        setTimeout(() => {
          win.__c64uMockDeviceDiscovery = searchResult([{ ...found, lastSeenAt: new Date().toISOString() }]);
        }, 8_000);
      },
      {
        tourKey: TOUR_STATE_KEY,
        tourState: tour,
        welcomeKey: WELCOME_STATE_KEY,
        welcomeState: welcome,
        found: FOUND_C64,
        connectedBefore,
      },
    );
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect.poll(() => connectionState(page), { timeout: 20_000 }).toBe("OFFLINE_NO_DEMO");
    const dialog = page.getByRole("dialog");
    if (await dialog.isVisible()) await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  };

  test("the check offers the C64 it found without any other search running", async ({ page }) => {
    await launch(page, false);

    await expect(page.getByRole("dialog").getByRole("heading", { name: "Choose your C64" })).toBeVisible({
      timeout: 60_000,
    });
  });

  test("a user who connected before keeps the check that needs the saved identity, and is not offered a stranger", async ({
    page,
  }) => {
    await launch(page, true);

    await page.waitForTimeout(50_000);

    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});
