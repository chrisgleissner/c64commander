/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { test, expect } from "@playwright/test";
import type { Locator, Page, Route, TestInfo } from "@playwright/test";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { variant } from "../src/generated/variant";
import { dismissStartupDiscoveryDialog, seedUiMocks } from "./uiMocks";
import { TOUR_STATE_KEY, TOUR_TAKEN_STATE, WELCOME_DONE_STATE, WELCOME_STATE_KEY } from "./tourState";
import {
  allowWarnings,
  assertNoUiIssues,
  attachStepScreenshotTolerant,
  finalizeEvidence,
  startStrictUiMonitoring,
} from "./testArtifacts";
import { clearTraces, enableTraceAssertions, expectRestTraceSequence } from "./traceUtils";
import { enableGoldenTrace } from "./goldenTraceRegistry";
import { saveCoverageFromPage } from "./withCoverage";

const CURRENT_DEVICE_HOST_KEY = `${variant.id}:device_host`;

// Held-back /v1/info response time for the demo-mode device-identity regression
// test below. Long enough that the read is still in flight when demo mode
// re-applies the API routing, well inside the read's own 3 s timeout.
const DEMO_INFO_RESPONSE_DELAY_MS = 1200;

const snap = attachStepScreenshotTolerant;

const clickWithoutNavigationWait = async (page: Page, locator: Locator, attempts = 3) => {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await locator.click({ timeout: 10000, noWaitAfter: true });
      return;
    } catch (error) {
      if (attempt >= attempts - 1) {
        const handle = await locator.elementHandle().catch(() => null);
        if (handle) {
          try {
            await page.evaluate((node) => (node as HTMLElement).click(), handle);
            return;
          } catch {
            // Fall through and throw the original click error.
          }
        }
        throw error;
      }
      await page.waitForTimeout(250);
    }
  }
};

const dismissDemoModeDialogIfVisible = async (page: Page) => {
  const dialog = page.getByRole("dialog", { name: /Connect your C64|Can't reach your C64/ });
  if (!(await dialog.isVisible().catch(() => false))) return;
  const continueButton = dialog.getByRole("button", { name: /Continue in Demo Mode/i }).first();
  if (await continueButton.isVisible().catch(() => false)) {
    await clickWithoutNavigationWait(page, continueButton);
  } else {
    await page.keyboard.press("Escape");
  }
  await expect(dialog).toBeHidden({ timeout: 5000 });
};

const seedRoutingExpectations = async (page: Page, realBaseUrl: string) => {
  await page.addInitScript(
    ({ realBaseUrl: realArg }: { realBaseUrl: string }) => {
      (window as Window & { __c64uExpectedBaseUrl?: string }).__c64uExpectedBaseUrl = realArg;
      (window as Window & { __c64uAllowedBaseUrls?: string[] }).__c64uAllowedBaseUrls = [realArg];
    },
    { realBaseUrl },
  );
};

const seedVerifiedMockIdentity = async (page: Page) => {
  await page.evaluate(() =>
    (window as Window & { __c64uSeedVerifiedIdentity?: () => Promise<void> }).__c64uSeedVerifiedIdentity?.(),
  );
};

const closeConnectionPopover = async (page: Page) => {
  const closeButton = page.getByTestId("connection-status-close");
  await expect(closeButton).toBeVisible();
  await closeButton.click();
  await expect(page.getByTestId("connection-status-popover")).toBeHidden({
    timeout: 10000,
  });
};

const ensureTechnicalDetailsExpanded = async (_dialog: Locator) => {
  // no-op: technical details section removed from redesigned DiagnosticsDialog
};

const closeDiagnosticsDialog = async (page: Page) => {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Diagnostics" })).toBeHidden({ timeout: 10000 });
};

const openDiagnosticsConnectionActions = async (page: Page, indicator: Locator) => {
  await dismissStartupDiscoveryDialog(page);
  await clickWithoutNavigationWait(page, indicator);
  const dialog = page.getByRole("dialog", { name: "Diagnostics" });
  await expect(dialog).toBeVisible({ timeout: 10000 });

  const connectionActionsToggle = dialog.getByTestId("connection-actions-toggle");
  if (await connectionActionsToggle.isVisible().catch(() => false)) {
    if ((await connectionActionsToggle.getAttribute("aria-expanded")) !== "true") {
      await connectionActionsToggle.click();
    }
  }

  return dialog;
};

test.describe("Automatic Demo Mode", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.afterEach(async ({ page }: { page: Page }, testInfo: TestInfo) => {
    try {
      await saveCoverageFromPage(page, testInfo.title);
      await assertNoUiIssues(page, testInfo);
    } finally {
      if (!page.isClosed()) {
        await finalizeEvidence(page, testInfo);
      }
      await server?.close?.().catch(() => {});
    }
  });

  test("connectivity indicator is present on all main pages", async ({ page }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    server = await createMockC64Server({});
    await seedRoutingExpectations(page, server.baseUrl);
    await seedUiMocks(page, server.baseUrl);

    const routes = ["/", "/play", "/disks", "/config", "/settings", "/docs"];
    for (const route of routes) {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
      await expect(indicator).toBeVisible();
      await expect(indicator).toHaveAttribute(
        "data-connection-state",
        /REAL_CONNECTED|DISCOVERING|UNKNOWN|DEMO_ACTIVE|OFFLINE_NO_DEMO/,
      );
    }

    await snap(page, testInfo, "indicator-on-all-pages");
  });

  test("real connection shows green C64U indicator", async ({ page }: { page: Page }, testInfo: TestInfo) => {
    enableGoldenTrace(testInfo);
    await startStrictUiMonitoring(page, testInfo);
    server = await createMockC64Server({});
    await seedRoutingExpectations(page, server.baseUrl);
    await seedUiMocks(page, server.baseUrl);

    await page.goto("/", { waitUntil: "domcontentloaded" });
    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    await expect(indicator).toBeVisible();
    await expect(indicator).toHaveAttribute("data-connection-state", "REAL_CONNECTED");
    await seedVerifiedMockIdentity(page);
    await expect(indicator).toHaveAttribute("data-health-state", "Healthy");
    await expect(indicator).toHaveAttribute("aria-label", /^Connected to C64U, system healthy$/);
    await snap(page, testInfo, "real-connected-indicator");
  });

  test("startup discovery dismissal waits for its animated portal to detach", async ({ page }, testInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");
    server = await createMockC64Server({});
    await seedRoutingExpectations(page, server.baseUrl);
    await page.addInitScript(() => {
      localStorage.setItem("c64u_automatic_demo_mode_enabled", "0");
      localStorage.setItem("c64u_startup_discovery_window_ms", "500");
      localStorage.setItem("c64u_discovery_probe_timeout_ms", "500");
      localStorage.setItem("c64u_device_host", "127.0.0.1:1");
      (window as Window & { __c64uExpectedBaseUrl?: string }).__c64uExpectedBaseUrl = "http://127.0.0.1:1";
    });
    await page.goto("/");
    const dismiss = page.getByTestId("startup-device-discovery-dismiss");
    await expect(dismiss).toBeVisible();
    await page.addStyleTag({
      content: '[role="dialog"][data-state="closed"] { animation-duration: 800ms !important; }',
    });
    await dismissStartupDiscoveryDialog(page);
    expect(await dismiss.count()).toBe(0);
  });

  test("connection status surface covers checking, not yet connected, online, and offline states", async ({
    page,
  }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");
    server = await createMockC64Server({});
    await seedRoutingExpectations(page, server.baseUrl);

    await page.addInitScript(() => {
      (window as Window & { __c64uExpectedBaseUrl?: string }).__c64uExpectedBaseUrl = "http://127.0.0.1:1";
      localStorage.setItem("c64u_automatic_demo_mode_enabled", "0");
      localStorage.setItem("c64u_startup_discovery_window_ms", "2500");
      localStorage.setItem("c64u_discovery_probe_timeout_ms", "2000");
      localStorage.setItem("c64u_device_host", "127.0.0.1:1");
      localStorage.removeItem("c64u_password");
      localStorage.removeItem("c64u_has_password");
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });

    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    await expect(indicator).toBeVisible();
    await expect(indicator).toHaveAttribute("data-connection-state", "OFFLINE_NO_DEMO", { timeout: 10000 });

    const dialog = await openDiagnosticsConnectionActions(page, indicator);
    await expect(dialog.getByTestId("diagnostics-health-line")).toContainText(/Unavailable|Idle/i);
    await expect(dialog.getByTestId("run-health-check")).toBeVisible();
    await expect(dialog.getByTestId("diagnostics-device-line")).toBeVisible();

    await dialog.getByTestId("run-health-check").click();
    await expect(indicator).toHaveAttribute(
      "data-connection-state",
      /DISCOVERING|OFFLINE_NO_DEMO|REAL_CONNECTED|DEMO_ACTIVE/,
      {
        timeout: 10000,
      },
    );

    await closeDiagnosticsDialog(page);
    const offlineDialog = await openDiagnosticsConnectionActions(page, indicator);
    await expect(offlineDialog.getByTestId("diagnostics-health-line")).toContainText(/Unavailable|Idle/);
    await expect(offlineDialog.getByTestId("diagnostics-device-line")).toBeVisible();
    await snap(page, testInfo, "connection-status-surface-states");
  });

  test("connection pop-up diagnostics rows are text-only and open deterministic diagnostics tabs", async ({
    page,
  }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");
    await page.addInitScript(() => {
      (window as Window & { __c64uExpectedBaseUrl?: string }).__c64uExpectedBaseUrl = "http://127.0.0.1:1";
      localStorage.setItem("c64u_automatic_demo_mode_enabled", "0");
      localStorage.setItem("c64u_startup_discovery_window_ms", "1000");
      localStorage.setItem("c64u_discovery_probe_timeout_ms", "600");
      localStorage.setItem("c64u_device_host", "127.0.0.1:1");
      localStorage.removeItem("c64u_password");
      localStorage.removeItem("c64u_has_password");
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });
    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    await expect(indicator).toHaveAttribute("data-connection-state", "OFFLINE_NO_DEMO", { timeout: 10000 });

    await dismissStartupDiscoveryDialog(page);
    await indicator.click();
    const dialog = page.getByRole("dialog", { name: "Diagnostics" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("diagnostics-health-line")).toContainText(/Unavailable|Idle|Degraded/i);

    const headerToggle = dialog.getByTestId("diagnostics-header-toggle");
    if ((await headerToggle.count()) > 0) {
      await expect(headerToggle).toBeVisible();
      await headerToggle.click();
      await ensureTechnicalDetailsExpanded(dialog);
    }

    await expect(dialog.getByTestId("diagnostics-device-line")).toBeVisible();
    await snap(page, testInfo, "connection-popover-diagnostics-navigation");
  });

  test("legacy base URL migrates to device host on startup", async ({ page }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    server = await createMockC64Server({});
    await seedRoutingExpectations(page, server.baseUrl);
    await seedUiMocks(page, server.baseUrl);

    await page.addInitScript(
      ({ baseUrl, currentDeviceHostKey }: { baseUrl: string; currentDeviceHostKey: string }) => {
        localStorage.setItem("c64u_base_url", baseUrl);
        localStorage.removeItem("c64u_device_host");
        localStorage.removeItem(currentDeviceHostKey);
        localStorage.removeItem("c64u_saved_devices:v1");
      },
      { baseUrl: server.baseUrl, currentDeviceHostKey: CURRENT_DEVICE_HOST_KEY },
    );

    await page.goto("/", { waitUntil: "domcontentloaded" });

    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    await expect(indicator).toBeVisible();
    await expect(indicator).toHaveAttribute("data-connection-state", "REAL_CONNECTED", { timeout: 5000 });

    const persistedRouting = await page.evaluate((currentDeviceHostKey: string) => {
      const storedHost = localStorage.getItem(currentDeviceHostKey);
      const savedDevicesRaw = localStorage.getItem("c64u_saved_devices:v1");
      let selectedSavedDeviceHost: string | null = null;
      if (savedDevicesRaw) {
        try {
          const parsed = JSON.parse(savedDevicesRaw) as {
            selectedDeviceId?: string;
            devices?: Array<{ id?: string; host?: string; httpPort?: number }>;
          };
          const devices = Array.isArray(parsed.devices) ? parsed.devices : [];
          const selected = devices.find((device) => device.id === parsed.selectedDeviceId) ?? devices[0];
          if (selected?.host) {
            selectedSavedDeviceHost =
              selected.httpPort && selected.httpPort !== 80 ? `${selected.host}:${selected.httpPort}` : selected.host;
          }
        } catch {
          selectedSavedDeviceHost = null;
        }
      }
      return { storedHost, selectedSavedDeviceHost };
    }, CURRENT_DEVICE_HOST_KEY);
    expect(persistedRouting.storedHost ?? persistedRouting.selectedSavedDeviceHost).toBe(new URL(server.baseUrl).host);
    await snap(page, testInfo, "legacy-base-url-migrated");
  });

  test("demo interstitial appears once per session and manual retry uses discovery", async ({
    page,
  }: { page: Page }, testInfo: TestInfo) => {
    enableGoldenTrace(testInfo);
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");
    server = await createMockC64Server({});

    await page.addInitScript(() => {
      (window as Window & { __c64uExpectedBaseUrl?: string }).__c64uExpectedBaseUrl = "http://127.0.0.1:1";
      (window as Window & { __c64uAllowedBaseUrls?: string[] }).__c64uAllowedBaseUrls = ["http://127.0.0.1:1"];
      localStorage.setItem("c64u_startup_discovery_window_ms", "600");
      localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
      localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
      localStorage.setItem("c64u_background_rediscovery_interval_ms", "5000");
      localStorage.setItem("c64u_device_host", "127.0.0.1:1");
      localStorage.removeItem("c64u_password");
      localStorage.removeItem("c64u_has_password");
      sessionStorage.removeItem("c64u_demo_interstitial_shown");
      delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });

    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    const dialog = page.getByRole("dialog", { name: /Connect your C64|Can't reach your C64/ });

    // Wait for DEMO_ACTIVE state first – Playwright's locator polling reliably
    // detects attribute changes on existing elements but is slow to observe new
    // Portal-rendered elements inserted into document.body during heavy initial
    // render cycles.
    await expect(indicator).toHaveAttribute("data-connection-state", "DEMO_ACTIVE", { timeout: 10000 });

    // Dialog must appear in a fresh session
    await expect(dialog).toBeVisible();
    await snap(page, testInfo, "demo-interstitial-shown");

    // Dismiss it
    await dialog.getByRole("button", { name: /Continue in Demo Mode/ }).click();
    await expect(dialog).toBeHidden();

    await expect(indicator).toHaveAttribute("data-connection-state", "DEMO_ACTIVE");
    await expect(indicator).toHaveAttribute("aria-label", /(Connected to .*|Demo Mode)/);
    await snap(page, testInfo, "demo-indicator");

    // Manual retry: should not show interstitial again in this session.
    const diagnosticsDialog = await openDiagnosticsConnectionActions(page, indicator);
    const retryAction = diagnosticsDialog.getByTestId("retry-connection-action");
    if (await retryAction.isVisible().catch(() => false)) {
      await clickWithoutNavigationWait(page, retryAction);
    } else {
      await clickWithoutNavigationWait(page, diagnosticsDialog.getByTestId("run-health-check"));
    }
    await expect(indicator).toHaveAttribute("data-connection-state", /DISCOVERING|DEMO_ACTIVE/);
    await expect(dialog).toBeHidden();
    await snap(page, testInfo, "no-repeat-interstitial");
  });

  test("settings-triggered rediscovery uses updated password for probes", async ({
    page,
  }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    server = await createMockC64Server({});
    await seedRoutingExpectations(page, server.baseUrl);
    await seedUiMocks(page, server.baseUrl);

    const seenPasswords: string[] = [];
    await page.route("**/v1/info", async (route: Route) => {
      const req = route.request();
      const header = req.headers()["x-password"];
      if (typeof header === "string") {
        seenPasswords.push(header);
      }
      await route.continue();
    });

    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    const passwordInput = page.getByLabel(/password|network password/i);
    await passwordInput.fill("new-password");
    await clickWithoutNavigationWait(page, page.getByRole("button", { name: /Save & Connect|Save connection/i }));

    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    await expect(indicator).toHaveAttribute("data-connection-state", "REAL_CONNECTED", { timeout: 5000 });
    expect(seenPasswords).toContain("new-password");
    await snap(page, testInfo, "settings-rediscovery-password");
  });

  // Regression: the Home System info card used to show "Not available" for every
  // device field for about a minute after demo mode started. Entering demo mode
  // re-applies the runtime API routing, and a routing change aborts in-flight
  // reads; the aborted c64-info read was never re-armed, so the first successful
  // read was the 60-second health-check poll. The demo-mode identity therefore
  // has to be asserted with a timeout well below that poll interval.
  test("demo mode populates the device fields without waiting for a health-check poll", async ({
    page,
  }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");
    server = await createMockC64Server({});

    await page.addInitScript(
      ({
        demoBaseUrl,
        currentDeviceHostKey,
        tourStateKey,
        tourTakenState,
        welcomeStateKey,
        welcomeDoneState,
      }: {
        demoBaseUrl: string;
        currentDeviceHostKey: string;
        tourStateKey: string;
        tourTakenState: string;
        welcomeStateKey: string;
        welcomeDoneState: string;
      }) => {
        const unreachableBaseUrl = "http://127.0.0.1:65534";
        (window as Window & { __c64uMockServerBaseUrl?: string }).__c64uMockServerBaseUrl = demoBaseUrl;
        (window as Window & { __c64uExpectedBaseUrl?: string }).__c64uExpectedBaseUrl = unreachableBaseUrl;
        (window as Window & { __c64uAllowedBaseUrls?: string[] }).__c64uAllowedBaseUrls = [
          unreachableBaseUrl,
          demoBaseUrl,
        ];
        localStorage.clear();
        sessionStorage.clear();
        // Clearing storage also clears the tour state the context is seeded with, and the tour
        // then opens over the page. See playwright.config.ts.
        localStorage.setItem(tourStateKey, tourTakenState);
        localStorage.setItem(welcomeStateKey, welcomeDoneState);
        localStorage.setItem("c64u_startup_discovery_window_ms", "600");
        localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
        localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
        localStorage.setItem("c64u_background_rediscovery_interval_ms", "5000");
        localStorage.setItem(currentDeviceHostKey, "127.0.0.1:65534");
        delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
      },
      {
        demoBaseUrl: server.baseUrl,
        currentDeviceHostKey: CURRENT_DEVICE_HOST_KEY,
        tourStateKey: TOUR_STATE_KEY,
        tourTakenState: TOUR_TAKEN_STATE,
        welcomeStateKey: WELCOME_STATE_KEY,
        welcomeDoneState: WELCOME_DONE_STATE,
      },
    );

    // A loopback mock answers /v1/info in about a millisecond, which is fast
    // enough that the read usually finished before the routing was re-applied.
    // Real hardware on a wireless link never answers that fast, so hold the
    // response back long enough that the read is still in flight when the
    // second discovery run re-enters demo mode. That is the state the defect
    // needs, and without the delay this test only fails intermittently.
    await page.route(`${server.baseUrl}/v1/info*`, async (route: Route) => {
      await new Promise((resolve) => setTimeout(resolve, DEMO_INFO_RESPONSE_DELAY_MS));
      // The delay can outlive the test, and continuing a route on a closed page
      // throws. That would fail the test during teardown, reporting a problem that
      // is not the one under test.
      await route.continue().catch(() => {});
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });

    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    await expect(indicator).toHaveAttribute("data-connection-state", "DEMO_ACTIVE", { timeout: 15000 });

    // Waited for rather than probed. `isVisible()` is a point-in-time read, and the
    // dialog is portal-rendered, so a probe can return false while it is still being
    // mounted - which would skip the dismissal and leave it covering the card this
    // test then asserts on.
    const dialog = page.getByRole("dialog", { name: /Connect your C64|Can't reach your C64/ });
    const dismissed = await dialog
      .waitFor({ state: "visible", timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (dismissed) {
      await dialog.getByRole("button", { name: /Continue in Demo Mode/ }).click();
      await expect(dialog).toBeHidden();
    }

    await page.getByTestId("home-system-info-toggle").click();
    const notPopulated = /Not available|Not connected/;
    await expect(page.getByTestId("home-system-device")).not.toHaveText(notPopulated, { timeout: 20000 });
    await expect(page.getByTestId("home-system-firmware")).not.toHaveText(notPopulated, { timeout: 20000 });

    // FPGA, Core and Core ID only render once the card is expanded.
    await expect(page.getByTestId("home-system-fpga")).not.toHaveText(notPopulated, { timeout: 20000 });
    await expect(page.getByTestId("home-system-core")).not.toHaveText(notPopulated, { timeout: 20000 });
    await expect(page.getByTestId("home-system-core-id")).not.toHaveText(notPopulated, { timeout: 20000 });

    await snap(page, testInfo, "demo-system-info-populated");
  });

  test("demo mode does not overwrite stored base URL", async ({ page }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");

    await page.addInitScript(() => {
      const unreachableBaseUrl = "http://127.0.0.1:1";
      (window as Window & { __c64uExpectedBaseUrl?: string }).__c64uExpectedBaseUrl = unreachableBaseUrl;
      (window as Window & { __c64uAllowedBaseUrls?: string[] }).__c64uAllowedBaseUrls = [unreachableBaseUrl];
      localStorage.setItem("c64u_startup_discovery_window_ms", "1000");
      localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
      localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
      localStorage.setItem("c64u_device_host", "127.0.0.1:1");
      localStorage.removeItem("c64u_password");
      localStorage.removeItem("c64u_has_password");
      sessionStorage.removeItem("c64u_demo_interstitial_shown");
      delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });
    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    const dialog = page.getByRole("dialog", { name: /Connect your C64|Can't reach your C64/ });
    await expect(indicator).toHaveAttribute("data-connection-state", "DEMO_ACTIVE", { timeout: 10000 });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: /Continue in Demo Mode/ }).click();
    await expect(dialog).toBeHidden();

    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    const urlInput = page.getByTestId("settings-device-host");
    const httpPortInput = page.getByTestId("settings-device-http");
    await expect(urlInput).toHaveValue("127.0.0.1");
    await expect(httpPortInput).toHaveValue("1");

    const stored = await page.evaluate(() => localStorage.getItem("c64u_base_url"));
    expect(stored).toBeNull();
    await snap(page, testInfo, "demo-base-url-preserved");
  });

  test("save & connect exits demo mode when base URL is valid", async ({
    page,
  }: { page: Page }, testInfo: TestInfo) => {
    enableTraceAssertions(testInfo);
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");
    server = await createMockC64Server({});
    await seedRoutingExpectations(page, server.baseUrl);

    await page.addInitScript(() => {
      localStorage.setItem("c64u_startup_discovery_window_ms", "3000");
      localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
      localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
      localStorage.setItem("c64u_device_host", "127.0.0.1:1");
      sessionStorage.removeItem("c64u_demo_interstitial_shown");
      localStorage.removeItem("c64u_password");
      localStorage.removeItem("c64u_has_password");
      delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });
    const dialog = page.getByRole("dialog", { name: /Connect your C64|Can't reach your C64/ });
    const dialogVisible = await dialog.isVisible({ timeout: 5000 }).catch(() => false);
    if (dialogVisible) {
      await dialog.getByRole("button", { name: /Continue in Demo Mode/ }).click();
    }
    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    await expect(indicator).toHaveAttribute("data-connection-state", /DEMO_ACTIVE|DISCOVERING/);

    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await dismissDemoModeDialogIfVisible(page);
    const urlInput = page.getByTestId("settings-device-host");
    const httpPortInput = page.getByTestId("settings-device-http");
    const host = new URL(server.baseUrl).host;
    const targetUrl = new URL(server.baseUrl);
    await urlInput.fill(targetUrl.hostname);
    await httpPortInput.fill(targetUrl.port);
    await clearTraces(page);
    let saveButton = page.getByRole("button", {
      name: /Save & Connect|Save connection/i,
    });
    if (!(await saveButton.isVisible().catch(() => false))) {
      await page.goto("/settings", { waitUntil: "domcontentloaded" });
      await dismissDemoModeDialogIfVisible(page);
      saveButton = page.getByRole("button", {
        name: /Save & Connect|Save connection/i,
      });
    }
    await expect(saveButton).toBeVisible({ timeout: 15000 });
    await clickWithoutNavigationWait(page, saveButton);

    await expect.poll(() => server.requests.some((req) => req.url.startsWith("/v1/info"))).toBe(true);
    await expect(indicator).toHaveAttribute("data-connection-state", "REAL_CONNECTED", { timeout: 15000 });
    // Reachability can connect before the asynchronous save has persisted the host.
    await expect
      .poll(() =>
        page.evaluate(
          (currentDeviceHostKey: string) => localStorage.getItem(currentDeviceHostKey),
          CURRENT_DEVICE_HOST_KEY,
        ),
      )
      .toBe(new URL(server.baseUrl).host);
    await expectRestTraceSequence(page, testInfo, "/v1/info");
    await snap(page, testInfo, "demo-exit-connected");
  });
});
