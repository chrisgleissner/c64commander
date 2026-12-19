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
const VIEWPORTS = [
  { name: "320x426", width: 320, height: 426 },
  { name: "phone", ...(variant.appId === "c64commander" ? { width: 393, height: 727 } : { width: 360, height: 640 }) },
];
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

for (const viewport of VIEWPORTS) {
  test.describe(`the picker while the network search is still running at ${viewport.name}`, () => {
    let server: Awaited<ReturnType<typeof createMockC64Server>>;

    test.beforeEach(async ({ page }, testInfo) => {
      disableTraceAssertions(testInfo, "Start-up and discovery; no traced user journey.");
      allowWarnings(testInfo, "The saved C64 is deliberately unreachable.");
      test.setTimeout(90_000);
      server = await createMockC64Server({});
      server.setReachable(false);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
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
          const saved = JSON.parse(localStorage.getItem("c64u_saved_devices:v1") ?? "null");
          if (saved) {
            for (const device of saved.devices) device.lastSuccessfulConnectionAt = "2026-01-01T00:00:00.000Z";
            localStorage.setItem("c64u_saved_devices:v1", JSON.stringify(saved));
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

    const position = async (page: Page, testId: string) => {
      const box = await page.getByTestId(testId).boundingBox();
      if (!box) throw new Error(`${testId} has no box`);
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    };

    test("shows the first C64 before the search ends, adds the next one below it, and opens once", async ({ page }) => {
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "Choose your C64" })).toBeVisible({ timeout: 8_000 });
      await expect(page.getByTestId("startup-device-discovery-searching")).toBeVisible();
      expect(await rowIds(page)).toEqual(["startup-discovered-device-id:attic1@attic"]);
      const firstRow = page.getByTestId("startup-discovered-device-id:attic1@attic");
      await firstRow.evaluate((row) => row.setAttribute("data-kept-node", "yes"));

      await expect(page.getByTestId("startup-discovered-device-id:desk01@desk")).toHaveCount(1, { timeout: 8_000 });

      expect(await rowIds(page)).toEqual([
        "startup-discovered-device-id:attic1@attic",
        "startup-discovered-device-id:desk01@desk",
      ]);
      await expect(firstRow).toHaveAttribute("data-kept-node", "yes");
      await expect(page.getByTestId("startup-device-discovery-searching")).toHaveCount(0, {
        timeout: SEARCH_ENDS_AFTER_MS,
      });
      await expect(dialog.getByRole("heading", { name: "Choose your C64" })).toHaveCount(1);
      expect(await rowIds(page)).toEqual([
        "startup-discovered-device-id:attic1@attic",
        "startup-discovered-device-id:desk01@desk",
      ]);
    });

    test("for someone who has never connected, the first answer is held back until a second one shows it may not be the only C64", async ({
      page,
    }) => {
      await page.addInitScript(() => {
        const saved = JSON.parse(localStorage.getItem("c64u_saved_devices:v1") ?? "null");
        if (!saved) return;
        for (const device of saved.devices) device.lastSuccessfulConnectionAt = null;
        localStorage.setItem("c64u_saved_devices:v1", JSON.stringify(saved));
      });
      await page.reload({ waitUntil: "domcontentloaded" });
      const dialog = page.getByRole("dialog");

      await page.waitForTimeout(3_000);
      await expect(dialog.getByRole("heading", { name: "Choose your C64" })).toHaveCount(0);

      await expect(dialog.getByRole("heading", { name: "Choose your C64" })).toBeVisible({ timeout: 8_000 });
      expect(await rowIds(page)).toEqual([
        "startup-discovered-device-id:attic1@attic",
        "startup-discovered-device-id:desk01@desk",
      ]);
    });

    test("a row, its buttons and the dialog do not move when another C64 answers or the search ends", async ({
      page,
    }) => {
      const dialog = page.getByRole("dialog");
      const row = "startup-discovered-device-id:attic1@attic";
      const use = "startup-use-discovered-device-id:attic1@attic";
      const save = "startup-save-discovered-device-id:attic1@attic";
      const dialogBox = async () => (await dialog.boundingBox())!;
      await expect(page.getByTestId(row)).toBeVisible({ timeout: 8_000 });
      await expect(page.getByTestId("startup-device-discovery-searching")).toBeVisible();
      await page.waitForTimeout(500);
      const before = {
        row: await position(page, row),
        use: await position(page, use),
        save: await position(page, save),
        dialog: await dialogBox(),
      };

      await expect(page.getByTestId("startup-discovered-device-id:desk01@desk")).toHaveCount(1, { timeout: 8_000 });
      await page.waitForTimeout(500);
      const afterLateAnswer = {
        row: await position(page, row),
        use: await position(page, use),
        save: await position(page, save),
        dialog: await dialogBox(),
      };
      await expect(page.getByTestId("startup-device-discovery-searching")).toHaveCount(0, {
        timeout: SEARCH_ENDS_AFTER_MS,
      });
      await page.waitForTimeout(500);
      const afterSearchEnds = {
        row: await position(page, row),
        use: await position(page, use),
        save: await position(page, save),
        dialog: await dialogBox(),
      };

      expect(afterLateAnswer).toEqual(before);
      expect(afterSearchEnds).toEqual(before);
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
}
