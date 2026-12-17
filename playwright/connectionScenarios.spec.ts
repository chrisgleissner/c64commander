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
 * What each kind of installation shows when its C64 does not answer, from install history to the first screen.
 * The letters are the scenarios of docs/research/device-discovery/connection-resilience-review.md, section 3.
 * CI runs the default edition; build the other one with APP_VARIANT set and PLAYWRIGHT_SKIP_BUILD=1.
 */

const ANSWERED_AT = 1_760_000_000_000;
const tour = (state: object) =>
  JSON.stringify({ completedAt: null, skippedAt: null, lastStepId: null, deviceStepsPending: false, ...state });
const welcome = (state: object) => JSON.stringify({ completedAt: null, skippedAt: null, choice: null, ...state });

const TOUR_SKIPPED = { [TOUR_STATE_KEY]: tour({ skippedAt: ANSWERED_AT }) };
const TOUR_COMPLETED = { [TOUR_STATE_KEY]: tour({ completedAt: ANSWERED_AT }) };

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

const VIEWPORT = variant.appId === "c64commander" ? { width: 393, height: 727 } : { width: 320, height: 427 };
const SETTLED_MS = 2_000;

type Installation = {
  stored?: Record<string, string>;
  firstLaunch?: boolean;
  connectedBefore?: boolean;
  automaticDemo?: boolean;
  transport?: "wifi" | "cellular";
  c64?: "absent" | "found" | { appearsAfterMs: number };
};

/** The one thing in front of the user: a wizard step, a dialog, or the page itself. */
const readScreen = (page: Page) =>
  page.evaluate(() => {
    const visible = (element: Element) => element.getClientRects().length > 0;
    const wizard = document.querySelector<HTMLElement>('[data-testid="welcome-overlay"]');
    if (wizard && visible(wizard)) return `wizard: ${wizard.dataset.welcomeStep}`;
    const heading = [...document.querySelectorAll('[role="dialog"] h2')].find(visible);
    if (heading) return `dialog: ${heading.textContent?.trim()}`;
    const badge = document.querySelector<HTMLElement>('[data-panel-position="1"] [data-testid="unified-health-badge"]');
    return `page: ${badge?.dataset.connectionState ?? "unknown"}`;
  });

const expectScreen = async (page: Page, screen: string, timeout = 20_000) => {
  await expect.poll(() => readScreen(page), { timeout }).toBe(screen);
  await page.waitForTimeout(SETTLED_MS);
  expect(await readScreen(page), "the screen stays").toBe(screen);
};

test.describe("what an installation shows when its C64 does not answer", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Start-up screens of an unreachable C64; no traced user journey.");
    allowWarnings(testInfo, "The saved C64 is deliberately unreachable.");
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

  const launch = async (page: Page, installation: Installation) => {
    await seedUiMocks(page, server.baseUrl);
    await page.addInitScript(
      ({ installation, found, answerKeys }) => {
        if (sessionStorage.getItem("__scenarioSeeded") !== "1") {
          sessionStorage.setItem("__scenarioSeeded", "1");
          for (const key of [...answerKeys, "c64u_startup_mode", "c64u_e2e_first_launch"]) localStorage.removeItem(key);
          for (const [key, value] of Object.entries(installation.stored ?? {})) localStorage.setItem(key, value);
          if (installation.firstLaunch) localStorage.setItem("c64u_e2e_first_launch", "1");
          const saved = JSON.parse(localStorage.getItem("c64u_saved_devices:v1") ?? "null");
          if (saved) {
            for (const device of saved.devices) {
              device.lastSuccessfulConnectionAt = installation.connectedBefore ? "2026-01-01T00:00:00.000Z" : null;
            }
            localStorage.setItem("c64u_saved_devices:v1", JSON.stringify(saved));
          }
          localStorage.setItem("c64u_startup_discovery_window_ms", "1500");
          localStorage.setItem("c64u_automatic_demo_mode_enabled", installation.automaticDemo === false ? "0" : "1");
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
        win.__c64uMockNetworkStatus = {
          online: true,
          supported: true,
          transport: installation.transport ?? "wifi",
        };
        const searchResult = (candidates: object[]) => ({
          supported: true,
          scannedHosts: 254,
          elapsedMs: 50,
          unsupported: false,
          candidates,
        });
        const candidate = { ...found, lastSeenAt: new Date().toISOString() };
        const c64 = installation.c64 ?? "absent";
        win.__c64uMockDeviceDiscovery = searchResult(c64 === "found" ? [candidate] : []);
        if (typeof c64 === "object") {
          setTimeout(() => {
            win.__c64uMockDeviceDiscovery = searchResult([candidate]);
          }, c64.appearsAfterMs);
        }
      },
      { installation, found: FOUND_C64, answerKeys: [WELCOME_STATE_KEY, TOUR_STATE_KEY] },
    );
    await page.goto("/", { waitUntil: "domcontentloaded" });
  };

  test("A: updated, tour skipped, never connected", async ({ page }) => {
    await launch(page, { stored: TOUR_SKIPPED });
    await expectScreen(page, "wizard: connect");
  });

  test("A2: updated, tour finished, never connected", async ({ page }) => {
    await launch(page, { stored: TOUR_COMPLETED });
    await expectScreen(page, "wizard: connect");
  });

  test("A3: updated, tour skipped, never connected, automatic Demo Mode off", async ({ page }) => {
    await launch(page, { stored: TOUR_SKIPPED, automaticDemo: false });
    await expectScreen(page, "wizard: connect");
  });

  test("B: updated, no tour record, never connected", async ({ page }) => {
    await launch(page, {});
    await expectScreen(page, "wizard: intro");
  });

  test("C: connected once, C64 now silent", async ({ page }) => {
    await launch(page, { stored: TOUR_COMPLETED, connectedBefore: true });
    await expectScreen(page, "dialog: Can't reach your C64");
  });

  test("D: start-up mode is Demo Mode", async ({ page }) => {
    await launch(page, { stored: { ...TOUR_COMPLETED, c64u_startup_mode: "demo" } });
    await expectScreen(page, "page: DEMO_ACTIVE");
  });

  test("E: wizard skipped after choosing to connect a C64", async ({ page }) => {
    await launch(page, {
      stored: { ...TOUR_SKIPPED, [WELCOME_STATE_KEY]: welcome({ skippedAt: ANSWERED_AT, choice: "c64" }) },
    });
    await expectScreen(page, "dialog: No C64 found");
  });

  test("E2: wizard skipped on its first page", async ({ page }) => {
    await launch(page, { stored: { ...TOUR_SKIPPED, [WELCOME_STATE_KEY]: welcome({ skippedAt: ANSWERED_AT }) } });
    await expectScreen(page, "dialog: Connect your C64");
  });

  test("F: fresh install, nothing found", async ({ page }) => {
    await launch(page, { firstLaunch: true });
    await expectScreen(page, "wizard: intro");
  });

  test("F2: fresh install, one C64 found", async ({ page }) => {
    await launch(page, { firstLaunch: true, c64: "found" });
    await expectScreen(page, "wizard: intro");
  });

  test("F3: fresh install on mobile data, connecting a C64 was chosen", async ({ page }) => {
    await launch(page, { firstLaunch: true, transport: "cellular" });
    await page.getByTestId("welcome-next").click();
    await page.getByTestId("welcome-choice-c64").click();
    await expectScreen(page, "wizard: connect");
    // The card does not follow the network type yet (§4.5), so it misses that the phone is not on Wi-Fi.
    await expect(page.getByTestId("welcome-connection-help-card")).toHaveAttribute(
      "data-situation",
      "c64-not-answering",
    );
  });

  test("G: updated, never connected, one C64 found", async ({ page }) => {
    await launch(page, { stored: TOUR_SKIPPED, c64: "found" });
    await expectScreen(page, "wizard: connect");
  });

  test("H: Demo Mode accepted, then a C64 appears", async ({ page }) => {
    test.setTimeout(150_000);
    await launch(page, {
      stored: { ...TOUR_SKIPPED, [WELCOME_STATE_KEY]: welcome({ skippedAt: ANSWERED_AT }) },
      c64: { appearsAfterMs: 8_000 },
    });
    await page.getByTestId("demo-interstitial-continue").click();
    await expect(page.getByTestId("app-toast-title")).toHaveText("Found your C64. Connect?", { timeout: 75_000 });
    await expect(page.getByTestId("demo-found-connect")).toBeVisible();
    expect(await readScreen(page), "Demo Mode stays until the user connects").toBe("page: DEMO_ACTIVE");
  });

  test("H2: offline on Home, then a C64 appears", async ({ page }) => {
    test.setTimeout(150_000);
    await launch(page, {
      stored: { ...TOUR_SKIPPED, [WELCOME_STATE_KEY]: welcome({ skippedAt: ANSWERED_AT }) },
      automaticDemo: false,
      c64: { appearsAfterMs: 8_000 },
    });
    await expectScreen(page, "dialog: Choose your C64", 75_000);
  });

  test("I: updated, never connected, on mobile data", async ({ page }) => {
    await launch(page, { stored: TOUR_SKIPPED, transport: "cellular" });
    await expectScreen(page, "wizard: connect");
  });
});
