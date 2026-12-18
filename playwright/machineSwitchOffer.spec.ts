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
 * The saved C64 does not answer, but another saved C64 does, and it is a different machine (another unique id).
 * The app asks before it switches, and a "Stay" is remembered for the session.
 */

const ANSWERED_AT = 1_760_000_000_000;
const tour = JSON.stringify({ completedAt: null, skippedAt: ANSWERED_AT, lastStepId: null, deviceStepsPending: false });
const welcome = JSON.stringify({ completedAt: null, skippedAt: ANSWERED_AT, choice: null });
const VIEWPORT = variant.appId === "c64commander" ? { width: 393, height: 727 } : { width: 320, height: 427 };

const connectionState = (page: Page) =>
  page.evaluate(
    () =>
      document.querySelector<HTMLElement>('[data-panel-position="1"] [data-testid="unified-health-badge"]')?.dataset
        .connectionState ?? "unknown",
  );

const selectedDeviceId = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("c64u_saved_devices:v1") ?? "{}").selectedDeviceId as string);

test.describe("another saved C64 answers while the selected one does not", () => {
  let desk: Awaited<ReturnType<typeof createMockC64Server>>;
  let attic: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Start-up and device switch offer; no traced user journey.");
    allowWarnings(testInfo, "The selected C64 is deliberately unreachable.");
    test.setTimeout(90_000);
    desk = await createMockC64Server({ deviceInfo: { hostname: "desk", unique_id: "DESK01" } });
    desk.setReachable(false);
    attic = await createMockC64Server({ deviceInfo: { hostname: "attic", unique_id: "ATTIC1" } });
    await page.setViewportSize(VIEWPORT);
    await page.route(
      (url) => url.hostname !== "127.0.0.1" && url.hostname !== "localhost",
      (route) => route.abort("addressunreachable"),
    );
    await seedUiMocks(page, desk.baseUrl);
    await enableKeypad(page);
    const deskUrl = new URL(desk.baseUrl);
    const atticUrl = new URL(attic.baseUrl);
    await page.addInitScript(
      ({ tourKey, tourState, welcomeKey, welcomeState, deskPort, atticPort }) => {
        localStorage.setItem(tourKey, tourState);
        localStorage.setItem(welcomeKey, welcomeState);
        localStorage.removeItem("c64u_startup_mode");
        localStorage.setItem("c64u_startup_discovery_window_ms", "1500");
        localStorage.setItem("c64u_automatic_demo_mode_enabled", "0");
        const device = (id: string, name: string, host: string, httpPort: number, identity: object) => ({
          id,
          name,
          nameSource: "custom",
          host,
          httpPort,
          ftpPort: 21,
          telnetPort: 23,
          lastKnownProduct: "C64U",
          lastUsedAt: null,
          hasPassword: false,
          ...identity,
        });
        localStorage.setItem(
          "c64u_saved_devices:v1",
          JSON.stringify({
            version: 1,
            selectedDeviceId: "desk",
            devices: [
              device("desk", "Desk", "127.0.0.1", Number(deskPort), {
                lastKnownHostname: "desk",
                lastKnownUniqueId: "DESK01",
                lastSuccessfulConnectionAt: "2026-01-01T00:00:00.000Z",
              }),
              device("attic", "Attic", "localhost", Number(atticPort), {
                lastKnownHostname: null,
                lastKnownUniqueId: null,
                lastSuccessfulConnectionAt: null,
              }),
            ],
            summaries: {},
            summaryLru: [],
            hasEverHadMultipleDevices: true,
          }),
        );
        const win = window as Window & {
          __c64uAllowBackgroundRediscovery?: boolean;
          __c64uPlatformOverride?: string;
          __c64uMockNetworkStatus?: object;
        };
        win.__c64uAllowBackgroundRediscovery = true;
        win.__c64uPlatformOverride = "android";
        win.__c64uMockNetworkStatus = { online: true, supported: true, transport: "wifi" };
      },
      {
        tourKey: TOUR_STATE_KEY,
        tourState: tour,
        welcomeKey: WELCOME_STATE_KEY,
        welcomeState: welcome,
        deskPort: deskUrl.port,
        atticPort: atticUrl.port,
      },
    );
    await page.goto("/", { waitUntil: "domcontentloaded" });
  });

  test.afterEach(async () => {
    await desk.close();
    await attic.close();
  });

  test("asks first, and the keypad can choose Switch with the direction keys and OK", async ({ page }) => {
    const dialog = page.getByTestId("machine-switch-offer-dialog");
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toContainText("Desk did not answer, but Attic did.");
    expect(await selectedDeviceId(page), "nothing switched before the answer").toBe("desk");
    expect(await connectionState(page)).toBe("OFFLINE_NO_DEMO");

    expect(await ringFocus(page, page.getByTestId("machine-switch-offer-switch"), 6)).toBe(true);
    await page.keyboard.press("Enter");

    await expect.poll(() => connectionState(page), { timeout: 30_000 }).toBe("REAL_CONNECTED");
    expect(await selectedDeviceId(page)).toBe("attic");
  });

  test("Stay keeps the selected C64 and the question does not come back in the same session", async ({ page }) => {
    const dialog = page.getByTestId("machine-switch-offer-dialog");
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("machine-switch-offer-stay")).toBeFocused();

    await page.keyboard.press("Enter");

    await expect(dialog).toHaveCount(0);
    expect(await selectedDeviceId(page)).toBe("desk");

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect.poll(() => connectionState(page), { timeout: 30_000 }).toBe("OFFLINE_NO_DEMO");
    await page.waitForTimeout(5_000);
    await expect(dialog).toHaveCount(0);
    expect(await selectedDeviceId(page)).toBe("desk");
  });

  test("a question that arrives over an open search keeps its keys, and Stay with OK closes only the question", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("c64u_startup_discovery_window_ms", "6000"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => document.querySelector('[data-testid="app-shell"]')?.getAttribute("data-launch-phase") === "app-ready",
    );
    const dialog = page.getByTestId("machine-switch-offer-dialog");
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("7");
    await expect(page.getByTestId("search-overlay")).toBeVisible();

    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("machine-switch-offer-stay")).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("search-overlay")).toBeVisible();
    expect(await selectedDeviceId(page)).toBe("desk");
  });

  test("asks, and keeps the picker closed, when the search lists the machine that answered", async ({ page }) => {
    const atticPort = Number(new URL(attic.baseUrl).port);
    await page.addInitScript((port) => {
      const candidate = {
        id: "lan-attic",
        address: "localhost",
        host: "localhost",
        httpPort: port,
        product: "C64 Ultimate",
        hostname: "attic",
        uniqueId: "ATTIC1",
        source: ["lan-scan"],
        firmwareVersion: "1.2.1",
        coreVersion: null,
        fpgaVersion: null,
        requiresPassword: false,
        alreadySavedDeviceId: "attic",
        confidence: "verified",
        lastSeenAt: new Date().toISOString(),
      };
      (window as Window & { __c64uMockDeviceDiscovery?: object }).__c64uMockDeviceDiscovery = {
        supported: true,
        scannedHosts: 254,
        elapsedMs: 1_500,
        unsupported: false,
        candidates: [candidate],
        early: [{ afterMs: 100, candidate }],
      };
    }, atticPort);
    await page.reload({ waitUntil: "domcontentloaded" });

    const dialog = page.getByTestId("machine-switch-offer-dialog");
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("startup-device-discovery-list")).toHaveCount(0);
    expect(await selectedDeviceId(page)).toBe("desk");
  });
});
