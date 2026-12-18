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

/**
 * The dialog that confirms the only C64 found has to fit the smallest supported screen with its buttons in view.
 */

const ANSWERED_AT = 1_760_000_000_000;
const tour = JSON.stringify({ completedAt: null, skippedAt: ANSWERED_AT, lastStepId: null, deviceStepsPending: false });
const welcome = JSON.stringify({ completedAt: null, skippedAt: ANSWERED_AT, choice: null });
const SMALLEST_SCREEN = { width: 320, height: 426 };
const CLOSE_AFTER_MS = 15_000;
const SHORTENED_CLOSE_AFTER_MS = 500;
const ANSWER_DELAY_MS = 9_000;
const PROBE_TIMEOUT_MS = 10_000;

type LaunchOptions = { shortenCloseDelay?: boolean };

const launchWithFoundC64 = async (page: Page, port: number, options: LaunchOptions = {}) => {
  await page.addInitScript(
    ({ tourKey, tourState, welcomeKey, welcomeState, port, closeAfterMs, shortenedMs, shorten, probeTimeoutMs }) => {
      if (shorten) {
        const nativeSetTimeout = window.setTimeout.bind(window);
        window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
          nativeSetTimeout(handler, delay === closeAfterMs ? shortenedMs : delay, ...args)) as typeof window.setTimeout;
        localStorage.setItem("c64u_discovery_probe_timeout_ms", String(probeTimeoutMs));
      }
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
      win.__c64uMockNetworkStatus = { online: true, supported: true, transport: "wifi" };
      const searchResult = (candidates: object[]) => ({
        supported: true,
        scannedHosts: 254,
        elapsedMs: 50,
        unsupported: false,
        candidates,
      });
      const candidate = {
        id: "lan-1",
        address: "localhost",
        host: "localhost",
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
      win.__c64uMockDeviceDiscovery = searchResult([]);
      setTimeout(() => {
        win.__c64uMockDeviceDiscovery = searchResult([candidate]);
      }, 8_000);
    },
    {
      tourKey: TOUR_STATE_KEY,
      tourState: tour,
      welcomeKey: WELCOME_STATE_KEY,
      welcomeState: welcome,
      port,
      closeAfterMs: CLOSE_AFTER_MS,
      shortenedMs: SHORTENED_CLOSE_AFTER_MS,
      shorten: options.shortenCloseDelay === true,
      probeTimeoutMs: PROBE_TIMEOUT_MS,
    },
  );
  await page.goto("/", { waitUntil: "domcontentloaded" });
};

test.describe("the dialog for the only C64 that was found, on the smallest screen", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;
  let found: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Layout of one dialog; no traced user journey.");
    allowWarnings(testInfo, "The saved C64 is deliberately unreachable until the found one is used.");
    test.setTimeout(120_000);
    server = await createMockC64Server({});
    server.setReachable(false);
    found = await createMockC64Server({});
    await page.setViewportSize(SMALLEST_SCREEN);
    await page.route(
      (url) => url.hostname !== "127.0.0.1" && url.hostname !== "localhost",
      (route) => route.abort("addressunreachable"),
    );
    await seedUiMocks(page, server.baseUrl);
    await enableKeypad(page);
  });

  test.afterEach(async () => {
    await server.close();
    await found.close();
  });

  test("shows its text and both buttons without scrolling, and the title stays in view on the second button", async ({
    page,
  }) => {
    await launchWithFoundC64(page, Number(new URL(found.baseUrl).port));
    const dialog = page.getByTestId("auto-connect-dialog");
    await expect(dialog).toBeVisible({ timeout: 75_000 });

    const fit = await dialog.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }));
    expect(fit.scrollHeight, "the dialog needs no scrolling").toBeLessThanOrEqual(fit.clientHeight + 1);

    expect(await ringFocus(page, page.getByTestId("auto-connect-not-this-one"), 10)).toBe(true);

    const rects = await page.evaluate(() => {
      const box = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect() ?? null;
      const title = document.querySelector(
        '[data-testid="auto-connect-dialog"] [role="heading"], [data-testid="auto-connect-dialog"] h2',
      );
      return {
        dialog: box("auto-connect-dialog"),
        title: title?.getBoundingClientRect() ?? null,
        useIt: box("auto-connect-use-it"),
        notThisOne: box("auto-connect-not-this-one"),
        viewportHeight: window.innerHeight,
      };
    });
    for (const [name, rect] of Object.entries({
      useIt: rects.useIt,
      notThisOne: rects.notThisOne,
      title: rects.title,
    })) {
      expect(rect, `${name} exists`).not.toBeNull();
      expect(rect!.top, `${name} starts inside the dialog`).toBeGreaterThanOrEqual(rects.dialog!.top - 1);
      expect(rect!.bottom, `${name} ends inside the dialog`).toBeLessThanOrEqual(rects.dialog!.bottom + 1);
    }
    expect(rects.useIt!.height).toBeGreaterThanOrEqual(44);
    expect(rects.notThisOne!.height).toBeGreaterThanOrEqual(44);
    expect(rects.dialog!.bottom).toBeLessThanOrEqual(rects.viewportHeight);
  });

  test("offers Close in view and large enough while still connecting, and Close ends the attempt", async ({ page }) => {
    found.setLatencyMs(ANSWER_DELAY_MS);
    await launchWithFoundC64(page, Number(new URL(found.baseUrl).port), { shortenCloseDelay: true });
    const dialog = page.getByTestId("auto-connect-dialog");
    const close = page.getByTestId("auto-connect-close");
    await expect(dialog).toBeVisible({ timeout: 75_000 });
    await expect(dialog).toContainText("Connecting to your C64");
    await expect(close).toBeVisible({ timeout: 5_000 });

    const rects = await page.evaluate(() => {
      const box = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect() ?? null;
      return {
        dialog: box("auto-connect-dialog"),
        close: box("auto-connect-close"),
        viewportHeight: window.innerHeight,
      };
    });
    expect(rects.close!.top).toBeGreaterThanOrEqual(rects.dialog!.top - 1);
    expect(rects.close!.bottom).toBeLessThanOrEqual(rects.dialog!.bottom + 1);
    expect(rects.close!.height).toBeGreaterThanOrEqual(44);
    expect(rects.dialog!.bottom).toBeLessThanOrEqual(rects.viewportHeight);
    expect(await ringFocus(page, close, 10)).toBe(true);

    await close.click();
    await expect(dialog).toBeHidden();
  });
});
