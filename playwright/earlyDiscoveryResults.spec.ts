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
 * The search reports a C64 as soon as it answers. The picker shows the first one while the search goes on, adds
 * the next below it without moving it, and is neither opened twice nor reopened after it was dismissed.
 */

const ANSWERED_AT = 1_760_000_000_000;
const tour = JSON.stringify({ completedAt: null, skippedAt: ANSWERED_AT, lastStepId: null, deviceStepsPending: false });
const welcome = JSON.stringify({ completedAt: null, skippedAt: ANSWERED_AT, choice: null });
const VIEWPORT = variant.appId === "c64commander" ? { width: 393, height: 727 } : { width: 320, height: 427 };
const SEARCH_ENDS_AFTER_MS = 9_000;

const found = (address: string, uniqueId: string, hostname: string) => ({
  address,
  httpPort: 80,
  source: ["lan-scan"],
  product: "Ultimate 64 Elite",
  hostname,
  uniqueId,
});

const ATTIC = found("192.168.77.40", "ATTIC1", "attic");
const DESK = found("192.168.77.20", "DESK01", "desk");

test.describe("the picker while the network search is still running", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Start-up and discovery; no traced user journey.");
    allowWarnings(testInfo, "The saved C64 is deliberately unreachable.");
    test.setTimeout(90_000);
    server = await createMockC64Server({});
    server.setReachable(false);
    await page.setViewportSize(VIEWPORT);
    await page.route(
      (url) => url.hostname !== "127.0.0.1" && url.hostname !== "localhost",
      (route) => route.abort("addressunreachable"),
    );
    await seedUiMocks(page, server.baseUrl);
    await page.addInitScript(
      ({ tourKey, tourState, welcomeKey, welcomeState, attic, desk, endsAfterMs }) => {
        localStorage.setItem(tourKey, tourState);
        localStorage.setItem(welcomeKey, welcomeState);
        localStorage.removeItem("c64u_startup_mode");
        localStorage.setItem("c64u_startup_discovery_window_ms", "500");
        localStorage.setItem("c64u_automatic_demo_mode_enabled", "0");
        const win = window as Window & {
          __c64uAllowBackgroundRediscovery?: boolean;
          __c64uPlatformOverride?: string;
          __c64uMockNetworkStatus?: object;
          __c64uMockDeviceDiscovery?: object;
        };
        win.__c64uAllowBackgroundRediscovery = false;
        win.__c64uPlatformOverride = "android";
        win.__c64uMockNetworkStatus = { online: true, supported: true, transport: "wifi" };
        win.__c64uMockDeviceDiscovery = {
          candidates: [desk, attic],
          scannedHosts: 254,
          elapsedMs: endsAfterMs,
          early: [
            { afterMs: 1_500, candidate: attic },
            { afterMs: 4_000, candidate: desk },
          ],
        };
      },
      {
        tourKey: TOUR_STATE_KEY,
        tourState: tour,
        welcomeKey: WELCOME_STATE_KEY,
        welcomeState: welcome,
        attic: ATTIC,
        desk: DESK,
        endsAfterMs: SEARCH_ENDS_AFTER_MS,
      },
    );
    await page.goto("/", { waitUntil: "domcontentloaded" });
  });

  test.afterEach(async () => {
    await server.close();
  });

  const rowIds = (page: Page) =>
    page
      .getByTestId(/^startup-discovered-device-/)
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-testid")));

  test("shows the first C64 before the search ends, adds the next one below it, and opens once", async ({ page }) => {
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Choose your C64" })).toBeVisible({ timeout: 8_000 });
    await expect(dialog.getByText("Still searching. Choose one now, or wait to see more.")).toBeVisible();
    expect(await rowIds(page)).toEqual(["startup-discovered-device-id:attic1@attic"]);
    const firstRow = page.getByTestId("startup-discovered-device-id:attic1@attic");
    await firstRow.evaluate((row) => row.setAttribute("data-kept-node", "yes"));

    await expect(page.getByTestId("startup-discovered-device-id:desk01@desk")).toBeVisible({ timeout: 8_000 });

    expect(await rowIds(page)).toEqual([
      "startup-discovered-device-id:attic1@attic",
      "startup-discovered-device-id:desk01@desk",
    ]);
    await expect(firstRow).toHaveAttribute("data-kept-node", "yes");
    await expect(dialog.getByText("Choose one to control now, save one for later", { exact: false })).toBeVisible({
      timeout: SEARCH_ENDS_AFTER_MS,
    });
    await expect(dialog.getByRole("heading", { name: "Choose your C64" })).toHaveCount(1);
    expect(await rowIds(page)).toEqual([
      "startup-discovered-device-id:attic1@attic",
      "startup-discovered-device-id:desk01@desk",
    ]);
  });

  test("a picker dismissed during the search does not come back when the next C64 answers or the search ends", async ({
    page,
  }) => {
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Choose your C64" })).toBeVisible({ timeout: 8_000 });

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    await page.waitForTimeout(SEARCH_ENDS_AFTER_MS);
    await expect(dialog).toHaveCount(0);
  });
});
