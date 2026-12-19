/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { test, expect, type Locator, type Page } from "@playwright/test";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { seedUiMocks } from "./uiMocks";
import { disableTraceAssertions } from "./traceUtils";
import { allowWarnings } from "./testArtifacts";
import { KEY_SELECTED_ATTRIBUTE, enableKeypad } from "./focusRing";
import { DISPLAY_PROFILE_VIEWPORTS } from "./displayProfileViewports";
import { WELCOME_STATE_KEY } from "./tourState";
import { tourStepsFor } from "../src/lib/tour/steps";

/**
 * The first-run welcome, driven on a real first launch.
 *
 * seedUiMocks and the context's storage state record the welcome and the tour as already done, because
 * otherwise a full-screen guide covers every other spec. This spec clears both for the first load only.
 */

type MockServer = Awaited<ReturnType<typeof createMockC64Server>>;

const COMPACT = DISPLAY_PROFILE_VIEWPORTS.compact.viewport;
const MIN_TEXT_PX = 14;
const MIN_TARGET_PX = 44;

type Candidate = { address: string; httpPort: number; product: string; hostname: string; uniqueId: string };

/** Starts the app as a new installation on a handset: the saved C64 is unreachable and nothing has been answered. */
const startFirstLaunch = async (
  page: Page,
  server: MockServer,
  { found = [] as Candidate[], tourTaken = false }: { found?: Candidate[]; tourTaken?: boolean } = {},
) => {
  await seedUiMocks(page, server.baseUrl);
  await page.addInitScript(
    (seed: { candidates: Candidate[]; tourTaken: boolean }) => {
      if (sessionStorage.getItem("__welcomeClearedOnce") !== "1") {
        sessionStorage.setItem("__welcomeClearedOnce", "1");
        localStorage.removeItem("c64u_welcome_state:v1");
        if (!seed.tourTaken) localStorage.removeItem("c64u_tour_state:v1");
        localStorage.setItem("c64u_e2e_first_launch", "1");
      }
      const win = window as Window & {
        __c64uPlatformOverride?: string;
        __c64uMockNetworkStatus?: { online: boolean; supported: boolean };
        __c64uMockDeviceDiscovery?: unknown;
      };
      win.__c64uPlatformOverride = "android";
      win.__c64uMockNetworkStatus = { online: true, supported: true };
      win.__c64uMockDeviceDiscovery = {
        supported: true,
        scannedHosts: 254,
        elapsedMs: 50,
        unsupported: false,
        candidates: seed.candidates.map((candidate) => ({
          ...candidate,
          host: candidate.address,
          source: ["lan-scan"],
          firmwareVersion: "1.1.0",
          coreVersion: "1.4B",
          fpgaVersion: null,
          requiresPassword: false,
          alreadySavedDeviceId: null,
          confidence: "verified",
          lastSeenAt: new Date().toISOString(),
        })),
      };
      localStorage.setItem("c64u_startup_discovery_window_ms", "1500");
      localStorage.setItem("c64u_background_rediscovery_interval_ms", "60000");
      localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
      localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
    },
    { candidates: found, tourTaken },
  );
};

const overlay = (page: Page) => page.getByTestId("welcome-overlay");
const stepOf = (page: Page) => overlay(page).getAttribute("data-welcome-step");
const title = (page: Page) => overlay(page).getByRole("heading", { level: 2 });
const connectionState = (page: Page) =>
  page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge").first();

const openChoices = async (page: Page) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(overlay(page)).toBeVisible({ timeout: 30_000 });
  await expect(overlay(page)).toHaveAttribute("data-welcome-step", "intro");
  await page.getByTestId("welcome-next").click();
  await expect(overlay(page)).toHaveAttribute("data-welcome-step", "choose");
};

const fontSizesOf = (surface: Locator) =>
  surface.evaluate((root) => {
    const sizes = new Set<number>();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.parentElement;
      if (!element || !node.textContent?.trim()) continue;
      const style = getComputedStyle(element);
      if (style.visibility === "hidden" || style.display === "none") continue;
      if (element.closest(".sr-only")) continue;
      sizes.add(Math.round(parseFloat(style.fontSize) * 10) / 10);
    }
    return [...sizes].sort((a, b) => a - b);
  });

/**
 * One type scale: a title size, a body size and a caption size, with every button label at one size.
 * The display profile scales the whole set, so the test reads what the screen uses instead of fixed pixels.
 */
const expectTypeScale = async (page: Page, label: string) => {
  const sizes = await fontSizesOf(overlay(page));
  expect(sizes.length, `${label}: sizes in use ${sizes.join(", ")}`).toBeGreaterThan(0);
  expect(sizes.length, `${label}: at most title, body and caption (${sizes.join(", ")})`).toBeLessThanOrEqual(3);
  expect(Math.min(...sizes), `${label}: smallest text`).toBeGreaterThanOrEqual(MIN_TEXT_PX);
  const heading = await title(page).evaluate(
    (element) => Math.round(parseFloat(getComputedStyle(element).fontSize) * 10) / 10,
  );
  expect(heading, `${label}: the title is the largest size`).toBe(Math.max(...sizes));
  const buttonSizes = await overlay(page).evaluate((root) => [
    ...new Set(
      [...root.querySelectorAll<HTMLElement>("button:not([data-guided-type='body'])")]
        .filter(
          (element) => element.getClientRects().length > 0 && element.dataset.testid?.startsWith("welcome-") === true,
        )
        .filter((element) => !element.dataset.testid?.startsWith("welcome-choice-"))
        .map((element) => Math.round(parseFloat(getComputedStyle(element).fontSize) * 10) / 10),
    ),
  ]);
  expect(buttonSizes.length, `${label}: one button label size (${buttonSizes.join(", ")})`).toBeLessThanOrEqual(1);
};

const expectTargetsAtLeast44 = async (page: Page, label: string) => {
  const small = await overlay(page).evaluate((root, min) => {
    const targets = root.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [role='button']");
    return [...targets]
      .filter((element) => element.getClientRects().length > 0 && !element.closest(".sr-only"))
      .map((element) => ({
        id: element.dataset.testid ?? element.textContent?.trim(),
        box: element.getBoundingClientRect(),
      }))
      .filter(({ box }) => box.width < min || box.height < min)
      .map(({ id, box }) => `${id}: ${Math.round(box.width)}x${Math.round(box.height)}`);
  }, MIN_TARGET_PX);
  expect(small, `${label}: controls under ${MIN_TARGET_PX}px`).toEqual([]);
};

const expectInsideViewport = async (page: Page, locator: Locator, label: string) => {
  const viewport = page.viewportSize()!;
  const box = await locator.boundingBox();
  expect(box, `${label} is laid out`).not.toBeNull();
  expect(box!.y, `${label} top`).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height, `${label} bottom`).toBeLessThanOrEqual(viewport.height);
  expect(box!.x + box!.width, `${label} right`).toBeLessThanOrEqual(viewport.width);
};

test.describe("first-run welcome", () => {
  let server: MockServer;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "A first-launch walkthrough; no traced user journey.");
    allowWarnings(testInfo, "The saved C64 is deliberately unreachable until a test makes it answer.");
    server = await createMockC64Server({});
    server.setReachable(false);
    await page.setViewportSize({ width: 393, height: 727 });
  });

  test.afterEach(async () => {
    await server.close();
  });

  test("opens before anything else, says nothing about Demo Mode, and offers three equal choices", async ({ page }) => {
    await startFirstLaunch(page, server);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(overlay(page)).toBeVisible({ timeout: 30_000 });
    await expect(title(page)).toContainText("Welcome to");
    await expect(page.getByTestId("welcome-intro-body")).toContainText(
      /Control your C64 from this phone(?: or tablet)?, or play C64 music right here\./,
    );
    await expect(page.getByTestId("welcome-progress")).toContainText("Setup. Step 1 of 3");
    await expect(page.getByTestId("welcome-back")).toBeDisabled();

    await page.getByTestId("welcome-next").click();
    await expect(title(page)).toHaveText("How do you want to start?");
    await expect(page.getByTestId("welcome-progress")).toContainText("Setup. Step 2 of 3");
    const cards = ["c64", "sid-player", "demo"].map((choice) => page.getByTestId(`welcome-choice-${choice}`));
    const heights = [];
    for (const card of cards) {
      await expect(card).toBeVisible();
      heights.push((await card.boundingBox())!.height);
    }
    for (const height of heights) expect(height).toBeGreaterThanOrEqual(MIN_TARGET_PX);
    expect(Math.max(...heights) - Math.min(...heights), "the three choices have equal height").toBeLessThanOrEqual(1);
    await expect(cards[0]).toContainText("Connect a C64");
    await expect(cards[0]).toContainText("C64 Ultimate, Ultimate 64 or Ultimate-II+");
    await expect(cards[1]).toContainText("Play C64 music");
    await expect(cards[1]).toContainText("no C64 needed");
    await expect(cards[2]).toContainText("Try Demo Mode");
    await expect(cards[2]).toContainText("Explore a simulated C64");
    await expect(page.getByTestId("welcome-searching")).toHaveCount(0);

    // Nothing competes with the welcome while it is open, however long the search takes to end.
    await page.waitForTimeout(3_000);
    await expect(page.getByRole("dialog", { name: /Choose your C64|Can't reach your C64/ })).toHaveCount(0);
    await expect(page.getByTestId("demo-interstitial-connect")).toHaveCount(0);
    await expect(page.getByTestId("connection-help-setup-hint")).toHaveCount(0);
    await expect(overlay(page)).toBeVisible();
  });

  test("Try Demo Mode pins Demo Mode, and Next starts the tour with no gap", async ({ page }) => {
    await startFirstLaunch(page, server);
    await openChoices(page);

    await page.getByTestId("welcome-choice-demo").click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "demo");
    await expect(title(page)).toHaveText("This is a simulated C64");
    await expect(connectionState(page)).toHaveAttribute("data-connection-state", "DEMO_ACTIVE", { timeout: 15_000 });

    const startedAt = Date.now();
    await page.getByTestId("welcome-next").click();
    await expect(overlay(page)).toHaveCount(0);
    await expect(page.getByTestId("tour-overlay")).toBeVisible({ timeout: 3_000 });
    expect(Date.now() - startedAt, "the tour follows without its own settle delay").toBeLessThan(2_500);
    await expect(page.getByTestId("tour-overlay")).toHaveAttribute("data-tour-step", tourStepsFor("full")[1].id);
    await expect(page.getByTestId("tour-progress")).toContainText("Tour. Step 1 of");

    const state = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), WELCOME_STATE_KEY);
    expect(state).toMatchObject({ choice: "demo", skippedAt: null });
    expect(state.completedAt).toBeGreaterThan(0);
  });

  test("Play C64 music enters SID Player on the Play page", async ({ page }) => {
    await startFirstLaunch(page, server);
    await openChoices(page);

    await page.getByTestId("welcome-choice-sid-player").click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "sid-player");
    await expect(title(page)).toContainText("Play music on this");
    await expect(page).toHaveURL(/\/play$/);

    await page.getByTestId("welcome-next").click();
    await expect(overlay(page)).toHaveCount(0);
    await expect(page.getByTestId("tour-overlay")).toBeVisible({ timeout: 3_000 });
    await expect(connectionState(page)).toHaveAttribute("data-connectivity-state", "SID Player");
  });

  test("Back from a choice undoes it and returns to the choices", async ({ page }) => {
    await startFirstLaunch(page, server);
    await openChoices(page);

    await page.getByTestId("welcome-choice-demo").click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "demo");
    await page.getByTestId("welcome-back").click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "choose");
    await expect(page.getByTestId("welcome-choice-demo")).toBeVisible();
    await expect(connectionState(page)).not.toHaveAttribute("data-connection-state", "DEMO_ACTIVE", {
      timeout: 15_000,
    });
  });

  test("I have a C64 shows why it does not answer, keeps checking, and moves on by itself when it does", async ({
    page,
  }) => {
    await startFirstLaunch(page, server);
    await openChoices(page);

    await page.getByTestId("welcome-choice-c64").click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connect");
    await expect(title(page)).toHaveText("Connect your C64");
    await expect(page.getByTestId("welcome-connection-help-card")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("welcome-connect-watching")).toHaveText(
      "Checking every few seconds. We’ll continue when your C64 answers.",
    );
    await expect(page.getByTestId("welcome-next")).toHaveText("Try again");

    server.setReachable(true);
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connected", { timeout: 40_000 });
    await expect(title(page)).toHaveText(/^Connected to C64 Ultimate/);
    await expect(page.getByTestId("welcome-next")).toHaveText("Next");
    await expect(page.getByTestId("welcome-live-view")).toContainText("For Live View");
  });

  test("Try again answers in place and never closes the step", async ({ page }) => {
    await startFirstLaunch(page, server);
    await openChoices(page);
    await page.getByTestId("welcome-choice-c64").click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connect");

    await page.getByTestId("welcome-next").click();
    await expect(page.getByTestId("welcome-connect-result")).toHaveText("Still no answer. Checked just now.", {
      timeout: 30_000,
    });
    await expectInsideViewport(page, page.getByTestId("welcome-connect-result"), "retry result");
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connect");
  });

  test("Enter address connects to a C64 with another name without leaving the step", async ({ page }) => {
    const other = await createMockC64Server({});
    try {
      await startFirstLaunch(page, server);
      await openChoices(page);
      await page.getByTestId("welcome-choice-c64").click();
      await expect(page.getByTestId("welcome-connection-help-card")).toBeVisible({ timeout: 15_000 });

      await page.getByTestId("welcome-enter-address").click();
      const field = page.getByTestId("welcome-address-input");
      await expect(field).toBeVisible();
      await field.fill(new URL(other.baseUrl).host);
      await page.getByTestId("welcome-address-connect").click();

      await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connected", { timeout: 40_000 });
    } finally {
      await other.close();
    }
  });

  test("the welcome lets a C64 owner answer the normal password challenge and continue", async ({ page }) => {
    await startFirstLaunch(page, server);
    await openChoices(page);
    await page.getByTestId("welcome-choice-c64").click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connect");

    server.setFaultMode("auth");
    server.setReachable(true);
    await page.getByTestId("welcome-next").click();

    const passwordDialog = page.getByRole("dialog", { name: "Network password required" });
    await expect(passwordDialog).toBeVisible();
    await passwordDialog.getByTestId("device-auth-challenge-input").fill("mock-device-password");
    server.setFaultMode("none");
    await passwordDialog.getByTestId("device-auth-challenge-submit").click();

    await expect(passwordDialog).toHaveCount(0);
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connected");
  });

  test("a C64 found while the welcome is open is offered with Use it, and Use it connects to it", async ({ page }) => {
    const { port } = new URL(server.baseUrl);
    await startFirstLaunch(page, server, {
      found: [
        {
          address: "127.0.0.1",
          httpPort: Number(port),
          product: "C64 Ultimate",
          hostname: "ultimate-in-the-living-room-on-the-second-floor",
          uniqueId: "FOUND-1",
        },
      ],
    });
    await openChoices(page);

    const card = page.getByTestId(/^welcome-found-device-/);
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText("Found your C64");
    const fullName = "C64 Ultimate · ultimate-in-the-living-room-on-the-second-floor";
    await expect(card).toContainText(fullName);
    const nameLineHeight = await card
      .getByText(fullName)
      .evaluate((element) => parseFloat(getComputedStyle(element).lineHeight));
    const nameBox = await card.getByText(fullName).boundingBox();
    expect(nameBox!.height, "the full device name wraps instead of being truncated").toBeGreaterThan(nameLineHeight);

    server.setReachable(true);
    await card.getByRole("button", { name: "Use it" }).click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connected", { timeout: 40_000 });
    await expect(title(page)).toContainText("Connected to C64 Ultimate");
  });

  test("a found C64 replaces the missing-device diagnosis when its owner chooses Connect your C64", async ({
    page,
  }) => {
    await page.setViewportSize({ width: COMPACT.width, height: COMPACT.height });
    const { port } = new URL(server.baseUrl);
    await startFirstLaunch(page, server, {
      found: [
        {
          address: "127.0.0.1",
          httpPort: Number(port),
          product: "C64 Ultimate",
          hostname: "c64u-livingroom",
          uniqueId: "FOUND-CONNECT-1",
        },
      ],
    });
    await openChoices(page);

    const card = page.getByTestId(/^welcome-found-device-/);
    await expect(card).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("welcome-choice-c64").click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connect");
    await expect(card).toBeVisible();
    await expect(card.getByRole("button", { name: "Use it" })).toBeVisible();
    await expect(page.getByTestId("welcome-next")).toHaveText("Enter address");
    await expectInsideViewport(page, page.getByTestId("welcome-next"), "Enter address on the compact connect step");
    await expect(page.getByTestId("welcome-connection-help-card")).toHaveCount(0);
    await expect(page.getByTestId("welcome-connect-watching")).toHaveCount(0);
    await expect(page.getByTestId("welcome-connect-result")).toHaveCount(0);
    await expect(
      overlay(page).getByText(/Can't reach the C64|Checking every few seconds|Still no answer\. Checked just now\./),
    ).toHaveCount(0);
    await expectTypeScale(page, "connect with a found C64");
    await expectTargetsAtLeast44(page, "connect with a found C64");

    server.setReachable(true);
    await card.getByRole("button", { name: "Use it" }).click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connected", { timeout: 40_000 });
    await expect(title(page)).toContainText("Connected to C64 Ultimate");
  });

  test("the only found C64 matching the configured short name is connected by itself from the C64 path", async ({
    page,
  }) => {
    await page.route(/^http:\/\/c64u(?::\d+)?\//, (route) => route.abort());
    const { port } = new URL(server.baseUrl);
    server.setReachable(true);
    await startFirstLaunch(page, server, {
      found: [
        {
          address: "127.0.0.1",
          httpPort: Number(port),
          product: "C64 Ultimate",
          hostname: "c64u",
          uniqueId: "FOUND-SHORT-NAME-1",
        },
      ],
    });
    await page.addInitScript(() => {
      for (const key of ["c64u_device_host", "c64commander:device_host"]) localStorage.setItem(key, "c64u");
      const saved = JSON.parse(localStorage.getItem("c64u_saved_devices:v1") ?? "null");
      const selected = saved.devices.find((device: { id: string }) => device.id === saved.selectedDeviceId);
      selected.host = "c64u";
      selected.httpPort = 80;
      localStorage.setItem("c64u_saved_devices:v1", JSON.stringify(saved));
    });
    await openChoices(page);

    await page.getByTestId("welcome-choice-c64").click();
    await expect(page.getByTestId("auto-connect-device")).toContainText("C64 Ultimate · c64u", { timeout: 40_000 });
    await page.getByTestId("auto-connect-use-it").click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connected", { timeout: 40_000 });
    await expect(title(page)).toHaveText("Connected to C64 Ultimate · c64u");
  });

  test("Skip from the connect step leaves the C64 choice offline without starting the tour", async ({ page }) => {
    await startFirstLaunch(page, server);
    await openChoices(page);
    await page.getByTestId("welcome-choice-c64").click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connect");

    await page.getByTestId("welcome-skip").click();
    await expect(overlay(page)).toHaveCount(0);
    await expect(connectionState(page)).toHaveAttribute("data-connection-state", "OFFLINE_NO_DEMO", {
      timeout: 20_000,
    });
    await expect(page.getByTestId("tour-overlay")).toHaveCount(0);
    const state = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), WELCOME_STATE_KEY);
    expect(state).toMatchObject({ choice: "c64", completedAt: null });
    expect(state.skippedAt).toBeGreaterThan(0);
  });

  for (const profile of [
    { label: "desktop", viewport: { width: 393, height: 727 } },
    { label: "compact", viewport: COMPACT },
  ]) {
    for (const choice of ["sid-player", "demo"] as const) {
      test(`Skip from the ${choice} step returns to Home offline on ${profile.label}`, async ({ page }) => {
        await page.setViewportSize(profile.viewport);
        await startFirstLaunch(page, server);
        await openChoices(page);
        await page.getByTestId(`welcome-choice-${choice}`).click();
        await expect(overlay(page)).toHaveAttribute("data-welcome-step", choice);
        if (choice === "sid-player") await expect(page).toHaveURL(/\/play$/);

        await page.getByTestId("welcome-skip").click();
        await expect(overlay(page)).toHaveCount(0);
        await expect(page).toHaveURL(/\/$/);
        await expect(connectionState(page)).toHaveAttribute("data-connection-state", "OFFLINE_NO_DEMO", {
          timeout: 20_000,
        });
        await expect.poll(() => page.evaluate(() => localStorage.getItem("c64u_startup_mode"))).toBe("default");
        await page.waitForTimeout(2_500);
        await expect(page.getByTestId("tour-overlay")).toHaveCount(0);
      });
    }
  }

  test("Skip ends the welcome and the tour, and leaves the app offline on Home", async ({ page }) => {
    await startFirstLaunch(page, server);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(overlay(page)).toBeVisible({ timeout: 30_000 });

    await page.getByTestId("welcome-skip").click();
    await expect(overlay(page)).toHaveCount(0);
    await page.waitForTimeout(2_500);
    await expect(page.getByTestId("tour-overlay")).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: /Connect your C64|Can't reach your C64/ })).toHaveCount(0);
    await expect(connectionState(page)).toHaveAttribute("data-connection-state", "OFFLINE_NO_DEMO", {
      timeout: 20_000,
    });

    const state = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), WELCOME_STATE_KEY);
    expect(state.skippedAt).toBeGreaterThan(0);
    const tour = await page.evaluate(() => JSON.parse(localStorage.getItem("c64u_tour_state:v1") ?? "null"));
    expect(tour.skippedAt).toBeGreaterThan(0);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2_500);
    await expect(overlay(page)).toHaveCount(0);
    await expect(page.getByTestId("tour-overlay")).toHaveCount(0);
  });

  test.describe("on an installation that updated with its tour taken and never connected", () => {
    const openUpdate = async (page: Page) => {
      await startFirstLaunch(page, server, { tourTaken: true });
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await expect(overlay(page)).toBeVisible({ timeout: 30_000 });
      await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connect");
    };
    const tourRecord = (page: Page) =>
      page.evaluate(() => JSON.parse(localStorage.getItem("c64u_tour_state:v1") ?? "null"));

    test("opens at the connect step with its own title and no way back", async ({ page }) => {
      await openUpdate(page);
      await expect(title(page)).toHaveText("Let's connect your C64");
      await expect(page.getByTestId("welcome-progress")).toContainText("Setup. Step 1 of 2");
      await expect(page.getByTestId("welcome-back")).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connect");
    });

    test("Skip leaves the tour record alone and the wizard does not return", async ({ page }) => {
      await openUpdate(page);
      const before = await tourRecord(page);
      await page.getByTestId("welcome-skip").click();
      await expect(overlay(page)).toHaveCount(0);
      expect(await tourRecord(page)).toEqual(before);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForTimeout(2_500);
      await expect(overlay(page)).toHaveCount(0);
      await expect(page.getByTestId("tour-overlay")).toHaveCount(0);
    });

    test("connecting ends on Home with Done and does not start the tour", async ({ page }) => {
      await openUpdate(page);
      server.setReachable(true);
      await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connected", { timeout: 40_000 });
      await expect(page.getByTestId("welcome-next")).toHaveText("Done");
      await page.getByTestId("welcome-next").click();
      await expect(overlay(page)).toHaveCount(0);
      await expect(page).toHaveURL(/\/$/);
      await page.waitForTimeout(2_500);
      await expect(page.getByTestId("tour-overlay")).toHaveCount(0);
    });
  });

  test("an installation that has answered before never sees it", async ({ page }) => {
    await seedUiMocks(page, server.baseUrl);
    await page.addInitScript(() => {
      localStorage.removeItem("c64u_welcome_state:v1");
      localStorage.removeItem("c64u_tour_state:v1");
      const saved = JSON.parse(localStorage.getItem("c64u_saved_devices:v1") ?? "null");
      saved.devices[0].lastSuccessfulConnectionAt = "2026-01-01T00:00:00.000Z";
      localStorage.setItem("c64u_saved_devices:v1", JSON.stringify(saved));
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.locator("nav.tab-bar").first().waitFor({ state: "visible", timeout: 30_000 });
    await page.waitForTimeout(2_000);
    await expect(overlay(page)).toHaveCount(0);
  });

  test("uses one type scale on every step, with every control at least 44 px", async ({ page }) => {
    await startFirstLaunch(page, server);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(overlay(page)).toBeVisible({ timeout: 30_000 });
    await expectTypeScale(page, "intro");
    await expectTargetsAtLeast44(page, "intro");

    await page.getByTestId("welcome-next").click();
    await expectTypeScale(page, "choose");
    await expectTargetsAtLeast44(page, "choose");

    await page.getByTestId("welcome-choice-c64").click();
    await expect(page.getByTestId("welcome-connection-help-card")).toBeVisible({ timeout: 15_000 });
    await expectTypeScale(page, "connect");
    await expectTargetsAtLeast44(page, "connect");

    await page.getByTestId("welcome-back").click();
    await page.getByTestId("welcome-choice-demo").click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "demo");
    await expectTypeScale(page, "demo");
    await expectTargetsAtLeast44(page, "demo");

    await page.getByTestId("welcome-back").click();
    await page.getByTestId("welcome-choice-sid-player").click();
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "sid-player");
    await expectTypeScale(page, "sid-player");
    await expectTargetsAtLeast44(page, "sid-player");

    await page.getByTestId("welcome-back").click();
    await page.getByTestId("welcome-choice-c64").click();
    server.setReachable(true);
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connected", { timeout: 40_000 });
    await expectTypeScale(page, "connected");
    await expectTargetsAtLeast44(page, "connected");
  });

  test("keeps every step usable when the system font is 50 percent larger", async ({ page }) => {
    await startFirstLaunch(page, server);
    await page.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () => {
        document.documentElement.style.fontSize = "24px";
      });
    });
    await openChoices(page);
    for (const [label, locator] of [
      ["choices", page.getByTestId("welcome-choice-demo")],
      ["footer primary", page.getByTestId("welcome-next")],
      ["footer skip", page.getByTestId("welcome-skip")],
    ] as const) {
      await locator.scrollIntoViewIfNeeded();
      await expectInsideViewport(page, locator, `${label} at 150 percent`);
    }
    const overflow = await overlay(page).evaluate((root) => root.scrollWidth - root.clientWidth);
    expect(overflow, "no sideways scrolling").toBeLessThanOrEqual(0);

    await page.getByTestId("welcome-choice-c64").click();
    await expect(page.getByTestId("welcome-connection-help-card")).toBeVisible({ timeout: 15_000 });
    await expectInsideViewport(page, page.getByTestId("welcome-next"), "connect primary at 150 percent");
    await expectInsideViewport(page, page.getByTestId("welcome-skip"), "connect skip at 150 percent");
  });

  test.describe("on the compact screen", () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: COMPACT.width, height: COMPACT.height });
    });

    test("the choices fit without scrolling and the connect step keeps its primary in view", async ({ page }) => {
      {
        await startFirstLaunch(page, server);
        await openChoices(page);

        const scroll = page.getByTestId("welcome-scroll");
        // Let the display profile and fonts settle before measuring the no-device layout.
        await expect(page.locator("html")).toHaveAttribute("data-display-profile", "compact");
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await expect(page.locator('[data-testid^="welcome-found-device-"]')).toHaveCount(0);
        await expect
          .poll(() => scroll.evaluate((element) => element.scrollHeight - element.clientHeight), {
            message: "the choices step does not scroll",
          })
          .toBeLessThanOrEqual(1);
        for (const choice of ["c64", "sid-player", "demo"]) {
          await expectInsideViewport(page, page.getByTestId(`welcome-choice-${choice}`), choice);
        }
        for (const id of ["welcome-skip", "welcome-back", "welcome-next"]) {
          await expectInsideViewport(page, page.getByTestId(id), id);
        }
        await expectTargetsAtLeast44(page, "compact choices");

        await page.getByTestId("welcome-choice-c64").click();
        await expect(page.getByTestId("welcome-connection-help-card")).toBeVisible({ timeout: 15_000 });
        await expectInsideViewport(page, page.getByTestId("welcome-next"), "connect primary");
        await expectInsideViewport(page, page.getByTestId("welcome-skip"), "connect skip");
        const sideways = await overlay(page).evaluate((root) => root.scrollWidth - root.clientWidth);
        expect(sideways, "device names and steps wrap instead of scrolling sideways").toBeLessThanOrEqual(0);
      }
    });
  });

  test("the connect step keeps Enter address and Search this network reachable with the keypad on the compact screen", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      (window as Window & { __c64uPlatformOverride?: string }).__c64uPlatformOverride = "android";
    });
    await enableKeypad(page);
    await startFirstLaunch(page, server);
    await page.setViewportSize({ width: COMPACT.width, height: COMPACT.height });
    await openChoices(page);
    await page.getByTestId("welcome-choice-c64").click();
    await expect(page.getByTestId("welcome-enter-address")).toBeVisible({ timeout: 15_000 });

    const selectedTestId = () =>
      page.evaluate(
        (attribute) => document.querySelector<HTMLElement>(`[${attribute}="true"]`)?.dataset.testid ?? "",
        KEY_SELECTED_ATTRIBUTE,
      );
    const scrollBox = (await page.getByTestId("welcome-scroll").boundingBox())!;
    const reached = new Set<string>();
    for (let press = 0; press < 30 && reached.size < 2; press += 1) {
      await page.keyboard.press("ArrowDown");
      const current = await selectedTestId();
      if (current !== "welcome-enter-address" && current !== "welcome-search-network") continue;
      reached.add(current);
      const box = (await page.locator(`[${KEY_SELECTED_ATTRIBUTE}="true"]`).boundingBox())!;
      expect(box.height, `${current} is at least 44 px high`).toBeGreaterThanOrEqual(44);
      expect(box.y, `${current} starts inside the panel`).toBeGreaterThanOrEqual(scrollBox.y - 1);
      expect(box.y + box.height, `${current} ends inside the panel`).toBeLessThanOrEqual(
        scrollBox.y + scrollBox.height + 1,
      );
    }
    expect([...reached].sort()).toEqual(["welcome-enter-address", "welcome-search-network"]);

    await page.getByTestId("welcome-enter-address").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("welcome-address-input")).toBeVisible();
  });

  test("the connect step asks first whether the C64 is on the home network and keeps the answer while it checks", async ({
    page,
  }) => {
    await startFirstLaunch(page, server);
    await openChoices(page);
    await page.getByTestId("welcome-choice-c64").click();

    const question = page.getByTestId("welcome-network-question");
    await expect(question).toContainText("Is your C64 connected to your home network?", { timeout: 15_000 });
    await expect(page.getByTestId("welcome-connection-help-card")).toBeVisible();
    const order = await overlay(page).evaluate((root) => {
      const position = (testId: string) =>
        [...root.querySelectorAll("*")].indexOf(root.querySelector(`[data-testid="${testId}"]`)!);
      return [
        position("welcome-connect-watching"),
        position("welcome-network-question"),
        position("welcome-connection-help-card"),
      ];
    });
    expect(order, "the question comes before the remote control steps").toEqual([...order].sort((a, b) => a - b));
    await expect(page.getByTestId("welcome-network-steps")).toHaveCount(0);

    for (const [answer, expected] of [
      ["cable", "WIRED NETWORK SETUP"],
      ["wifi", "WI-FI NETWORK SETUP"],
      ["unsure", "A cable is the simplest way to connect"],
    ] as const) {
      await page.getByTestId(`welcome-network-${answer}`).click();
      await expect(page.getByTestId(`welcome-network-${answer}`)).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("welcome-network-steps")).toContainText(expected);
      await expectTypeScale(page, `network ${answer}`);
      await expectTargetsAtLeast44(page, `network ${answer}`);
      const smallest = await page
        .getByTestId("welcome-network-steps")
        .evaluate((root) =>
          Math.min(...[...root.querySelectorAll("li, p")].map((el) => parseFloat(getComputedStyle(el).fontSize))),
        );
      expect(smallest, `network ${answer}: step text size`).toBeGreaterThanOrEqual(16);
    }

    await page.getByTestId("welcome-network-wifi").click();
    await page.waitForTimeout(4_000);
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "connect");
    await expect(page.getByTestId("welcome-connect-watching")).toBeVisible();
    await expect(page.getByTestId("welcome-network-wifi")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("welcome-network-steps")).toContainText("Select AP from list");
  });

  test("the home network question works with the keypad alone on the compact screen", async ({ page }) => {
    await enableKeypad(page);
    await startFirstLaunch(page, server);
    await page.setViewportSize({ width: COMPACT.width, height: COMPACT.height });
    await openChoices(page);
    await page.getByTestId("welcome-choice-c64").click();
    await expect(page.getByTestId("welcome-network-question")).toBeVisible({ timeout: 15_000 });

    const selectedTestId = () =>
      page.evaluate((attribute) => {
        const element = document.querySelector<HTMLElement>(`[${attribute}="true"]`);
        return element ? { testId: element.dataset.testid ?? "", text: element.textContent ?? "" } : null;
      }, KEY_SELECTED_ATTRIBUTE);
    for (let press = 0; press < 12; press += 1) {
      if ((await selectedTestId())?.testId === "welcome-network-cable") break;
      await page.keyboard.press("ArrowDown");
    }
    expect((await selectedTestId())?.testId).toBe("welcome-network-cable");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("welcome-network-steps")).toContainText("WIRED NETWORK SETUP");

    const scrollBox = (await page.getByTestId("welcome-scroll").boundingBox())!;
    const read: string[] = [];
    for (let press = 0; press < 8; press += 1) {
      await page.keyboard.press("ArrowDown");
      const current = await selectedTestId();
      if (current?.testId === "welcome-network-step") {
        read.push(current.text);
        const box = (await page.locator(`[${KEY_SELECTED_ATTRIBUTE}="true"]`).boundingBox())!;
        expect(box.y, "the step being read starts inside the panel").toBeGreaterThanOrEqual(scrollBox.y - 1);
        expect(box.y + box.height, "the step being read ends inside the panel").toBeLessThanOrEqual(
          scrollBox.y + scrollBox.height + 1,
        );
      }
    }
    expect(read.length, "the ring stops on every step").toBe(3);
    expect(read.at(-1)).toContain("Link Up");
  });

  test("works with the keypad alone, from the greeting to the tour", async ({ page }) => {
    await enableKeypad(page);
    await startFirstLaunch(page, server);
    await page.setViewportSize({ width: COMPACT.width, height: COMPACT.height });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(overlay(page)).toBeVisible({ timeout: 30_000 });

    const selected = (testId: string) =>
      page
        .getByTestId(testId)
        .evaluate((element, attribute) => element.getAttribute(attribute) === "true", KEY_SELECTED_ATTRIBUTE);
    const walkTo = async (testId: string) => {
      for (let step = 0; step < 12; step += 1) {
        if (await selected(testId)) return;
        await page.keyboard.press("ArrowDown");
      }
      throw new Error(`The focus ring never reached ${testId}`);
    };

    await walkTo("welcome-next");
    await page.keyboard.press("Enter");
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "choose");

    await walkTo("welcome-choice-demo");
    await page.keyboard.press("Enter");
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "demo");

    await page.keyboard.press("Escape");
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "choose");

    await walkTo("welcome-choice-demo");
    await page.keyboard.press("Enter");
    await expect(overlay(page)).toHaveAttribute("data-welcome-step", "demo");
    await walkTo("welcome-next");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("tour-overlay")).toBeVisible({ timeout: 5_000 });
  });
});
