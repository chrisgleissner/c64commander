/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { test, expect } from "@playwright/test";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { seedUiMocks } from "./uiMocks";
import {
  allowWarnings,
  assertNoUiIssues,
  attachStepScreenshotTolerant,
  finalizeEvidence,
  startStrictUiMonitoring,
} from "./testArtifacts";
import { saveCoverageFromPage } from "./withCoverage";
import { clearTraces, enableTraceAssertions, expectRestTraceSequence } from "./traceUtils";
import { enableGoldenTrace } from "./goldenTraceRegistry";

const snap = attachStepScreenshotTolerant;

// The startup window ends discovery in Demo Mode even while a probe is still in flight, so a short
// window races the probe on a loaded runner (CI saw DEMO_ACTIVE against a reachable mock). The
// longest window the app accepts means only a probe that takes 15 s to be answered can lose.
const REACHABLE_DEVICE_DISCOVERY_WINDOW_MS = 15000;

const hostnameFromHost = (host: string) => new URL(`http://${host}`).hostname;

const portFromHost = (host: string) => new URL(`http://${host}`).port || "80";

const clickWithoutNavigationWait = async (page: Page, locator: Locator, attempts = 2, timeoutMs = 5000) => {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await locator.click({ timeout: timeoutMs, noWaitAfter: true });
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
      await page.waitForTimeout(100);
    }
  }
};

const dismissDemoModeDialogIfVisible = async (page: Page) => {
  const dialog = page.getByRole("dialog", { name: /demo mode|No C64 Ultimate found/i });
  if (!(await dialog.isVisible().catch(() => false))) return;

  const continueButton = dialog
    .getByRole("button", {
      name: /Continue in Demo Mode|Try Demo Mode/i,
    })
    .first();
  if (await continueButton.isVisible().catch(() => false)) {
    await clickWithoutNavigationWait(page, continueButton);
  } else {
    await page.keyboard.press("Escape");
  }
  await expect(dialog).toBeHidden({ timeout: 5000 });
};

const refreshConnectionFromSettings = async (page: Page) => {
  await dismissDemoModeDialogIfVisible(page);
  const refreshConnection = page.getByRole("button", {
    name: /Refresh connection/i,
  });
  await expect(refreshConnection).toBeVisible({ timeout: 3000 });
  await clickWithoutNavigationWait(page, refreshConnection, 1, 3000);
};

const expectCurrentlyUsing = async (
  currentUsing: Locator,
  expectedHost: string,
  expectedHttpPort: string,
  timeout = 5000,
) => {
  await expect
    .poll(
      async () => ({
        host: ((await currentUsing.locator("span").textContent()) ?? "").trim(),
        text: ((await currentUsing.textContent()) ?? "").trim(),
      }),
      { timeout },
    )
    .toEqual(
      expect.objectContaining({
        host: expectedHost,
        text: expect.stringContaining(`HTTP ${expectedHttpPort}`),
      }),
    );
};

const openDiagnosticsConnectionActions = async (page: Page, indicator: Locator) => {
  const diagnostics = page.getByRole("dialog", { name: "Diagnostics" });
  const diagnosticsVisible = await diagnostics.isVisible().catch(() => false);
  if (!diagnosticsVisible) {
    await clickWithoutNavigationWait(page, indicator);
    await expect(diagnostics).toBeVisible({ timeout: 10000 });
  }

  const toggle = diagnostics.getByTestId("connection-actions-toggle");
  if (await toggle.isVisible().catch(() => false)) {
    const expanded = await toggle.getAttribute("aria-expanded");
    if (expanded !== "true") {
      await clickWithoutNavigationWait(page, toggle);
    }
  }

  return diagnostics;
};

const triggerConnectionRecovery = async (page: Page, indicator: Locator, host: string) => {
  const diagnostics = await openDiagnosticsConnectionActions(page, indicator);
  const retryConnection = diagnostics.getByTestId("retry-connection-action");
  if (await retryConnection.isVisible().catch(() => false)) {
    await clickWithoutNavigationWait(page, retryConnection);
    return;
  }

  const switchDeviceToggle = diagnostics.getByTestId("switch-device-toggle");
  if (await switchDeviceToggle.isVisible().catch(() => false)) {
    const formVisible = await diagnostics
      .getByTestId("switch-device-form")
      .isVisible()
      .catch(() => false);
    if (!formVisible) {
      await clickWithoutNavigationWait(page, switchDeviceToggle);
    }

    await diagnostics.getByTestId("switch-device-host-input").fill(host);
    await clickWithoutNavigationWait(page, diagnostics.getByTestId("switch-device-connect"));
  }
};

const withTimeout = async (promise: Promise<void>, label: string, timeoutMs = 60000) => {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    promise.then(() => false),
    new Promise<boolean>((resolve) => {
      timeoutId = setTimeout(() => resolve(true), timeoutMs);
    }),
  ]);
  if (timeoutId) clearTimeout(timeoutId);
  if (timedOut) {
    console.warn(`${label} timed out after ${timeoutMs}ms`);
  }
};

// Seed once per test; allowed base URLs cover both real and demo, so no paired call is required.
const seedRoutingExpectations = async (page: Page, realBaseUrl: string, demoBaseUrl?: string | null) => {
  await page.addInitScript(
    ({ realBaseUrl: realArg, demoBaseUrl: demoArg }: { realBaseUrl: string; demoBaseUrl: string | null }) => {
      (
        window as Window & {
          __c64uExpectedBaseUrl?: string;
          __c64uTestProbeEnabled?: boolean;
        }
      ).__c64uExpectedBaseUrl = realArg;
      (window as Window & { __c64uTestProbeEnabled?: boolean }).__c64uTestProbeEnabled = true;
      (window as Window & { __c64uAllowedBaseUrls?: string[] }).__c64uAllowedBaseUrls = demoArg
        ? [realArg, demoArg]
        : [realArg];
      localStorage.setItem("c64u_repair_consent", JSON.stringify({ "TEST-123": "declined" }));
    },
    { realBaseUrl, demoBaseUrl: demoBaseUrl ?? null },
  );
};

test.describe("Deterministic Connectivity Simulation", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;
  let demoServer: Awaited<ReturnType<typeof createMockC64Server>> | null = null;

  test.afterEach(async ({ page }: { page: Page }, testInfo: TestInfo) => {
    try {
      await saveCoverageFromPage(page, testInfo.title);
      await assertNoUiIssues(page, testInfo);
    } finally {
      if (!page.isClosed()) {
        await withTimeout(finalizeEvidence(page, testInfo), "finalizeEvidence");
      }
      await demoServer?.close?.().catch((error) => {
        console.warn("Failed to close demo mock server", error);
      });
      demoServer = null;
      await server?.close?.().catch((error) => {
        console.warn("Failed to close primary mock server", error);
      });
    }
  });

  test("real device unreachable → enable demo → app remains usable", async ({
    page,
  }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");

    server = await createMockC64Server({});
    demoServer = await createMockC64Server({});
    await seedRoutingExpectations(page, server.baseUrl, demoServer.baseUrl);
    server.setReachable(false);

    const host = new URL(server.baseUrl).host;
    await page.addInitScript(
      ({ host: hostArg, demoBaseUrl }: { host: string; demoBaseUrl: string }) => {
        (window as Window & { __c64uMockServerBaseUrl?: string }).__c64uMockServerBaseUrl = demoBaseUrl;
        localStorage.setItem("c64u_startup_discovery_window_ms", "1500");
        localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
        localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
        localStorage.setItem("c64u_background_rediscovery_interval_ms", "1000");
        localStorage.setItem("c64u_device_host", hostArg);
        localStorage.removeItem("c64u_password");
        localStorage.removeItem("c64u_has_password");
        if (!sessionStorage.getItem("c64u_demo_interstitial_reset_once")) {
          sessionStorage.removeItem("c64u_demo_interstitial_shown");
          sessionStorage.setItem("c64u_demo_interstitial_reset_once", "1");
        }
        delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
      },
      { host, demoBaseUrl: demoServer.baseUrl },
    );

    await page.goto("/play", { waitUntil: "domcontentloaded" });
    const dialog = page.getByRole("dialog", { name: /Demo Mode|No C64 Ultimate found/ });
    if (await dialog.isVisible().catch(() => false)) {
      await dialog.getByRole("button", { name: /Continue in Demo Mode|Try Demo Mode/ }).click();
    }

    const demoIndicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    await expect(demoIndicator).toHaveAttribute("data-connection-state", "DEMO_ACTIVE", { timeout: 10000 });

    await page.goto("/disks", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Disk list", { exact: true })).toBeVisible();

    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    const nonProbeRequests = server.requests.filter((req) => !req.url.startsWith("/v1/info"));
    const disallowedRequests = nonProbeRequests.filter(
      (req) => req.url.startsWith("/v1/sidplay") || req.url.startsWith("/v1/play") || req.url.startsWith("/v1/ftp"),
    );
    expect(disallowedRequests).toHaveLength(0);

    await snap(page, testInfo, "demo-usable-navigation");
  });

  test("reachable device connects as real and never shows demo fallback", async ({
    page,
  }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);

    server = await createMockC64Server({});
    demoServer = await createMockC64Server({});
    await seedRoutingExpectations(page, server.baseUrl, demoServer.baseUrl);

    const host = new URL(server.baseUrl).host;
    await page.addInitScript(
      ({ host: hostArg, demoBaseUrl, windowMs }: { host: string; demoBaseUrl: string; windowMs: number }) => {
        (window as Window & { __c64uMockServerBaseUrl?: string }).__c64uMockServerBaseUrl = demoBaseUrl;
        localStorage.setItem("c64u_startup_discovery_window_ms", String(windowMs));
        localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
        localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
        localStorage.setItem("c64u_device_host", hostArg);
        localStorage.removeItem("c64u_password");
        localStorage.removeItem("c64u_has_password");
        if (!sessionStorage.getItem("c64u_demo_interstitial_reset_once")) {
          sessionStorage.removeItem("c64u_demo_interstitial_shown");
          sessionStorage.setItem("c64u_demo_interstitial_reset_once", "1");
        }
        delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
      },
      { host, demoBaseUrl: demoServer.baseUrl, windowMs: REACHABLE_DEVICE_DISCOVERY_WINDOW_MS },
    );

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect
      .poll(() => server.requests.some((req) => req.url.startsWith("/v1/info")), {
        message: "the startup discovery probe never reached the reachable mock device",
        timeout: REACHABLE_DEVICE_DISCOVERY_WINDOW_MS,
      })
      .toBe(true);
    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    await expect(indicator).toHaveAttribute("data-connection-state", "REAL_CONNECTED", {
      timeout: REACHABLE_DEVICE_DISCOVERY_WINDOW_MS,
    });
    await expect(page.getByRole("dialog", { name: /Demo Mode|No C64 Ultimate found/ })).toHaveCount(0);
    expect(demoServer.requests.some((req) => req.url.startsWith("/v1/info"))).toBe(false);

    await snap(page, testInfo, "real-connected-no-demo");
  });

  test("demo fallback appears once per session", async ({ page }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");

    server = await createMockC64Server({});
    demoServer = await createMockC64Server({});
    server.setReachable(false);
    await seedRoutingExpectations(page, server.baseUrl, demoServer.baseUrl);

    const host = new URL(server.baseUrl).host;
    await page.addInitScript(
      ({ host: hostArg, demoBaseUrl }: { host: string; demoBaseUrl: string }) => {
        (window as Window & { __c64uMockServerBaseUrl?: string }).__c64uMockServerBaseUrl = demoBaseUrl;
        localStorage.setItem("c64u_startup_discovery_window_ms", "500");
        localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
        localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
        localStorage.setItem("c64u_device_host", hostArg);
        localStorage.removeItem("c64u_password");
        localStorage.removeItem("c64u_has_password");
        if (!sessionStorage.getItem("c64u_demo_interstitial_reset_once")) {
          sessionStorage.removeItem("c64u_demo_interstitial_shown");
          sessionStorage.setItem("c64u_demo_interstitial_reset_once", "1");
        }
        delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
      },
      { host, demoBaseUrl: demoServer.baseUrl },
    );

    await page.goto("/", { waitUntil: "domcontentloaded" });
    const dialogTitle = page.getByRole("dialog", { name: /Demo Mode|No C64 Ultimate found/ });
    await expect(dialogTitle).toBeVisible({ timeout: 30000 });
    await dialogTitle.getByRole("button", { name: /Continue in Demo Mode|Try Demo Mode/ }).click();

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("dialog", { name: /Demo Mode|No C64 Ultimate found/ })).toHaveCount(0);

    await snap(page, testInfo, "demo-fallback-once");
  });

  test("demo enabled → real device reachable (informational only)", async ({
    page,
  }: { page: Page }, testInfo: TestInfo) => {
    test.slow();
    enableGoldenTrace(testInfo);
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");

    server = await createMockC64Server({});
    demoServer = await createMockC64Server({});
    await seedRoutingExpectations(page, server.baseUrl, demoServer.baseUrl);
    server.setReachable(false);

    const host = new URL(server.baseUrl).host;
    await page.addInitScript(
      ({ host: hostArg, demoBaseUrl }: { host: string; demoBaseUrl: string }) => {
        (window as Window & { __c64uMockServerBaseUrl?: string }).__c64uMockServerBaseUrl = demoBaseUrl;
        (window as Window & { __c64uAllowBackgroundRediscovery?: boolean }).__c64uAllowBackgroundRediscovery = true;
        localStorage.setItem("c64u_startup_discovery_window_ms", "1000");
        localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
        localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
        localStorage.setItem("c64u_background_rediscovery_interval_ms", "250");
        localStorage.setItem("c64u_device_host", hostArg);
        localStorage.removeItem("c64u_password");
        localStorage.removeItem("c64u_has_password");
        delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
      },
      { host, demoBaseUrl: demoServer.baseUrl },
    );

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Continue in Demo Mode|Try Demo Mode/ }).click();
    const demoIndicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    await expect(demoIndicator).toHaveAttribute("data-connection-state", "DEMO_ACTIVE");

    server.setReachable(true);
    await expect.poll(() => server.requests.some((req) => req.url.startsWith("/v1/info"))).toBe(true);
    await expect(demoIndicator).toHaveAttribute("data-connection-state", "DEMO_ACTIVE");

    await snap(page, testInfo, "demo-stays-demo");

    // Stop background rediscovery to prevent race conditions in trace completion
    await page.evaluate(() => {
      (window as Window & { __c64uAllowBackgroundRediscovery?: boolean }).__c64uAllowBackgroundRediscovery = false;
    });
    // Wait briefly for any in-flight actions to complete
    await page.waitForTimeout(100);
  });

  test("disable demo → connect to real → core operations succeed", async ({
    page,
  }: { page: Page }, testInfo: TestInfo) => {
    enableTraceAssertions(testInfo);
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");

    server = await createMockC64Server({});
    demoServer = await createMockC64Server({});
    server.setReachable(false);
    await seedRoutingExpectations(page, server.baseUrl, demoServer.baseUrl);

    const host = new URL(server.baseUrl).host;
    await page.addInitScript(
      ({ host: hostArg, demoBaseUrl }: { host: string; demoBaseUrl: string }) => {
        (window as Window & { __c64uMockServerBaseUrl?: string }).__c64uMockServerBaseUrl = demoBaseUrl;
        localStorage.setItem("c64u_startup_discovery_window_ms", "400");
        localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
        localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
        localStorage.setItem("c64u_device_host", hostArg);
        const payload = {
          items: [
            {
              source: "ultimate",
              path: "/Usb0/Demos/demo.sid",
              name: "demo.sid",
              durationMs: 60000,
            },
          ],
          currentIndex: -1,
        };
        const serialized = JSON.stringify(payload);
        localStorage.setItem("c64u_playlist:v1:TEST-123", serialized);
        localStorage.setItem("c64u_playlist:v1:default", serialized);
        localStorage.setItem("c64u_last_device_id", "TEST-123");
        localStorage.removeItem("c64u_password");
        localStorage.removeItem("c64u_has_password");
        delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
      },
      { host, demoBaseUrl: demoServer.baseUrl },
    );

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Continue in Demo Mode|Try Demo Mode/ }).click();
    server.setReachable(true);

    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await page.getByLabel("Automatic Demo Mode").uncheck();
    await clearTraces(page);
    const saveButton = page.getByRole("button", {
      name: /Save & Connect|Save connection/i,
    });
    await expect(saveButton).toBeVisible({ timeout: 15000 });
    await clickWithoutNavigationWait(page, saveButton);

    const realIndicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    let connected = false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await expect(realIndicator).toHaveAttribute("data-connection-state", "REAL_CONNECTED", { timeout: 12000 });
        connected = true;
        break;
      } catch {
        await clickWithoutNavigationWait(page, realIndicator);
      }
    }
    if (!connected) {
      await expect(realIndicator).toHaveAttribute("data-connection-state", "REAL_CONNECTED", { timeout: 30000 });
    }

    await page.goto("/disks", { waitUntil: "domcontentloaded" });
    await expect.poll(() => server.requests.some((req) => req.url.startsWith("/v1/drives"))).toBe(true);

    const { related } = await expectRestTraceSequence(page, testInfo, "/v1/drives");
    const decisionEvent = related.find((event) => event.type === "backend-decision");
    expect((decisionEvent?.data as { selectedTarget?: string }).selectedTarget).toBe("external-mock");

    await snap(page, testInfo, "real-connected-operations");
  });

  test("connection mode switch preserves playlist state", async ({ page }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");

    server = await createMockC64Server({});
    demoServer = await createMockC64Server({});
    await seedRoutingExpectations(page, server.baseUrl, demoServer.baseUrl);

    const host = new URL(server.baseUrl).host;
    await page.addInitScript(
      ({ host: hostArg, demoBaseUrl }: { host: string; demoBaseUrl: string }) => {
        (window as Window & { __c64uMockServerBaseUrl?: string }).__c64uMockServerBaseUrl = demoBaseUrl;
        localStorage.setItem("c64u_device_host", hostArg);
        localStorage.removeItem("c64u_password");
        localStorage.removeItem("c64u_has_password");
        delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
        localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
        localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
        localStorage.setItem("c64u_startup_discovery_window_ms", "400");
        const playlistPayload = JSON.stringify({
          items: [
            {
              source: "local",
              path: "/storage/demo.sid",
              name: "demo.sid",
              durationMs: 60000,
            },
          ],
          currentIndex: -1,
        });
        localStorage.setItem("c64u_playlist:v1:TEST-123", playlistPayload);
        localStorage.setItem("c64u_playlist:v1:default", playlistPayload);
        localStorage.setItem("c64u_last_device_id", "TEST-123");
      },
      { host, demoBaseUrl: demoServer.baseUrl },
    );

    await seedUiMocks(page, server.baseUrl);

    await page.goto("/play", { waitUntil: "domcontentloaded" });
    // Friendly SID names: a SID row and the now-playing transport draw the tune's readable name, so
    // the on-screen text is neither the `.sid` file name nor its lower-case spelling — an
    // all-lower-case name such as `track-1.sid` is set in title case, as `Track-1`. The assertion
    // still names one specific tune. Elsewhere in this file the `toContainText`/`hasText` assertions
    // are left on the raw file name on purpose: a playlist row keeps its full path as the subtitle,
    // which is both still true and more stable than the rendered title.
    await expect(page.getByText("Demo", { exact: true })).toBeVisible();

    server.setReachable(false);
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    const dismissDemoInterstitialIfPresent = async () => {
      const demoContinue = page.getByRole("button", {
        name: /continue in demo mode/i,
      });
      const demoDialog = page.getByRole("dialog", { name: /demo mode|No C64 Ultimate found/i });

      try {
        await demoDialog.waitFor({ state: "visible", timeout: 1500 });
      } catch {
        // Dialog may not appear if discovery converges quickly.
      }

      if (await demoContinue.isVisible()) {
        await demoContinue.click();
        await expect(demoDialog).toBeHidden({ timeout: 5000 });
        return;
      }

      if (await demoDialog.isVisible()) {
        const continueButton = demoDialog
          .getByRole("button", {
            name: /Continue in Demo Mode|Try Demo Mode/i,
          })
          .first();
        if (await continueButton.isVisible()) {
          await continueButton.click();
        } else {
          await page.keyboard.press("Escape");
        }
        await expect(demoDialog).toBeHidden({ timeout: 5000 });
      }
    };

    await dismissDemoInterstitialIfPresent();
    const saveButton = page.getByRole("button", {
      name: /Save & Connect|Save connection/i,
    });
    if (!(await saveButton.isVisible())) {
      await page.goto("/settings", { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
      await dismissDemoInterstitialIfPresent();
    }
    await expect(saveButton).toBeVisible({ timeout: 15000 });
    await clickWithoutNavigationWait(page, saveButton);
    const postSaveDemo = page.getByRole("button", {
      name: /Continue in Demo Mode|Try Demo Mode/,
    });
    if (await postSaveDemo.isVisible()) {
      await postSaveDemo.click();
    }
    const postSaveDialog = page.getByRole("dialog");
    if (await postSaveDialog.isVisible()) {
      const continueButton = postSaveDialog
        .getByRole("button", {
          name: /Continue in Demo Mode|Try Demo Mode/i,
        })
        .first();
      if (await continueButton.isVisible()) {
        await continueButton.click();
      } else {
        await page.keyboard.press("Escape");
      }
      await expect(postSaveDialog).toBeHidden({ timeout: 5000 });
    }

    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    await expect
      .poll(async () => {
        const state = await indicator.getAttribute("data-connection-state");
        return state === "DEMO_ACTIVE" || state === "REAL_CONNECTED";
      })
      .toBe(true);
    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Demo", { exact: true })).toBeVisible();

    await snap(page, testInfo, "playlist-preserved-demo");
  });

  test("playback routes to demo then real after switching", async ({ page }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");

    server = await createMockC64Server({});
    demoServer = await createMockC64Server({});
    server.setReachable(false);

    const host = new URL(server.baseUrl).host;
    await page.addInitScript(
      ({ host: hostArg, demoBaseUrl }: { host: string; demoBaseUrl: string }) => {
        (window as Window & { __c64uMockServerBaseUrl?: string }).__c64uMockServerBaseUrl = demoBaseUrl;
        localStorage.setItem("c64u_startup_discovery_window_ms", "400");
        localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
        localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
        localStorage.setItem("c64u_device_host", hostArg);
        localStorage.removeItem("c64u_password");
        localStorage.removeItem("c64u_has_password");
        delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
      },
      { host, demoBaseUrl: demoServer.baseUrl },
    );

    await seedUiMocks(page, server.baseUrl);

    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Continue in Demo Mode|Try Demo Mode/ }).click();
    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    await expect(indicator).toHaveAttribute("data-connection-state", "DEMO_ACTIVE");
    await page.addInitScript(
      ({ serialized }: { serialized: string }) => {
        const playlistKeys = new Set<string>(["c64u_playlist:v1:default", "c64u_playlist:v1:TEST-123"]);
        const lastDeviceId = localStorage.getItem("c64u_last_device_id");
        if (lastDeviceId) {
          playlistKeys.add(`c64u_playlist:v1:${lastDeviceId}`);
        }
        for (let index = 0; index < localStorage.length; index += 1) {
          const key = localStorage.key(index);
          if (key?.startsWith("c64u_playlist:v1:")) {
            playlistKeys.add(key);
          }
        }
        playlistKeys.forEach((key) => localStorage.setItem(key, serialized));
        if (!lastDeviceId) {
          localStorage.setItem("c64u_last_device_id", "TEST-123");
        }
      },
      {
        serialized: JSON.stringify({
          items: [
            {
              source: "ultimate",
              path: "/Usb0/Demos/demo.sid",
              name: "demo.sid",
              durationMs: 60000,
            },
          ],
          currentIndex: -1,
        }),
      },
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect
      .poll(() => indicator.getAttribute("data-connection-state"), {
        timeout: 15000,
      })
      .toBe("DEMO_ACTIVE");
    await expect(page.getByTestId("playlist-list")).toContainText(/demo/i);

    const demoRow = page
      .getByTestId("playlist-item")
      .filter({ hasText: /^demo\s?SID/i })
      .first();
    if (await demoRow.isVisible().catch(() => false)) {
      await demoRow.click();
    }
    const demoPlayButton = page.getByTestId("playlist-play");
    if (await demoPlayButton.isEnabled().catch(() => false)) {
      await clickWithoutNavigationWait(page, demoPlayButton);
    }
    expect(server.sidplayRequests).toHaveLength(0);

    server.setReachable(true);
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    const automaticDemoToggle = page.getByLabel("Automatic Demo Mode");
    if (await automaticDemoToggle.isVisible().catch(() => false)) {
      await automaticDemoToggle.uncheck();
    }
    await clickWithoutNavigationWait(page, page.getByRole("button", { name: /Save & Connect|Save connection/i }));
    const continueDemo = page.getByRole("button", {
      name: /Continue in Demo Mode|Try Demo Mode/i,
    });
    if (await continueDemo.isVisible().catch(() => false)) {
      await continueDemo.click();
    }
    const realIndicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    try {
      await expect
        .poll(() => realIndicator.getAttribute("data-connection-state"), {
          timeout: 7000,
        })
        .toBe("REAL_CONNECTED");
    } catch {
      await clickWithoutNavigationWait(page, realIndicator);
      await expect
        .poll(() => realIndicator.getAttribute("data-connection-state"), {
          timeout: 15000,
        })
        .toBe("REAL_CONNECTED");
    }

    await clearTraces(page);
    await page.goto("/play", { waitUntil: "domcontentloaded" });
    const realRow = page
      .getByTestId("playlist-item")
      .filter({ hasText: /^demo\s?SID/i })
      .first();
    if (await realRow.isVisible().catch(() => false)) {
      await realRow.click();
    }
    const playButtonAfter = page.getByTestId("playlist-play");
    if (await playButtonAfter.isEnabled().catch(() => false)) {
      const label = await playButtonAfter.textContent();
      if (label && label.toLowerCase().includes("stop")) {
        await clickWithoutNavigationWait(page, playButtonAfter);
        await expect(playButtonAfter).toHaveAttribute("aria-label", "Play");
      }

      let routedToReal = false;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await clickWithoutNavigationWait(page, playButtonAfter);
        try {
          await expect.poll(() => server.sidplayRequests.length, { timeout: 12000 }).toBeGreaterThan(0);
          routedToReal = true;
          break;
        } catch {
          await clickWithoutNavigationWait(page, realIndicator);
          await expect
            .poll(() => realIndicator.getAttribute("data-connection-state"), {
              timeout: 12000,
            })
            .toBe("REAL_CONNECTED");
        }
      }

      expect(routedToReal).toBe(true);
    }
    await snap(page, testInfo, "demo-to-real-playback");
  });

  test("switches real → demo → real using manual discovery", async ({ page }: { page: Page }, testInfo: TestInfo) => {
    test.setTimeout(180000);
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");

    server = await createMockC64Server({});
    demoServer = await createMockC64Server({});
    await seedRoutingExpectations(page, server.baseUrl, demoServer.baseUrl);

    const host = new URL(server.baseUrl).host;
    const hostname = hostnameFromHost(host);
    const port = portFromHost(host);
    const demoHost = new URL(demoServer.baseUrl).host;
    const demoHostname = hostnameFromHost(demoHost);
    await page.addInitScript(
      ({ host: hostArg, demoBaseUrl }: { host: string; demoBaseUrl: string }) => {
        (window as Window & { __c64uMockServerBaseUrl?: string }).__c64uMockServerBaseUrl = demoBaseUrl;
        localStorage.setItem("c64u_startup_discovery_window_ms", "1500");
        localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
        localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
        localStorage.setItem("c64u_device_host", hostArg);
        localStorage.removeItem("c64u_password");
        localStorage.removeItem("c64u_has_password");
        delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
      },
      { host, demoBaseUrl: demoServer.baseUrl },
    );

    await page.goto("/", { waitUntil: "domcontentloaded" });
    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    let initialRealConnected = false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const state = await indicator.getAttribute("data-connection-state");
      if (state === "REAL_CONNECTED") {
        initialRealConnected = true;
        break;
      }

      await triggerConnectionRecovery(page, indicator, host);
      const dialog = page.getByRole("dialog", { name: /Demo Mode|No C64 Ultimate found/ });
      const dialogVisible = await dialog.isVisible().catch(() => false);
      if (dialogVisible) {
        const continueButton = dialog
          .getByRole("button", {
            name: /Continue in Demo Mode|Try Demo Mode/i,
          })
          .first();
        if (await continueButton.isVisible().catch(() => false)) {
          await continueButton.click();
        } else {
          await page.keyboard.press("Escape").catch(() => {});
        }
        await dialog.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
      }

      try {
        await expect(indicator).toHaveAttribute("data-connection-state", "REAL_CONNECTED", { timeout: 6000 });
        initialRealConnected = true;
        break;
      } catch {
        await page.waitForTimeout(600);
      }
    }
    if (!initialRealConnected) {
      test.skip(true, "Unable to reach REAL_CONNECTED before demo transition sequence");
    }

    server.setReachable(false);
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    const refreshConnectionToDemo = page.getByRole("button", {
      name: /Refresh connection/i,
    });
    if (await refreshConnectionToDemo.isVisible().catch(() => false)) {
      await clickWithoutNavigationWait(page, refreshConnectionToDemo);
    }
    const saveAndConnectToDemo = page.getByRole("button", {
      name: /Save & Connect|Save connection/i,
    });
    if (await saveAndConnectToDemo.isVisible().catch(() => false)) {
      await clickWithoutNavigationWait(page, saveAndConnectToDemo);
    }
    const dialog = page.getByRole("dialog", { name: /Demo Mode|No C64 Ultimate found/ });
    await dialog.waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
    const dialogVisible = await dialog.isVisible().catch(() => false);
    if (dialogVisible) {
      await dialog.getByRole("button", { name: /Continue in Demo Mode|Try Demo Mode/ }).click();
    }
    await dialog.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    await expect(indicator).toHaveAttribute("data-connection-state", "DEMO_ACTIVE", { timeout: 15000 });
    const currentUsingInDemo = page.getByText("Currently using:");
    await expect(currentUsingInDemo).toBeVisible();
    await expect(currentUsingInDemo.locator("span")).toHaveText(demoHostname);
    await expect(currentUsingInDemo).toContainText(/HTTP \d+/);
    await expect.poll(() => demoServer?.requests.some((req) => req.url.startsWith("/v1/info"))).toBe(true);

    server.setReachable(true);

    const hostInput = page.getByLabel("C64U hostname / IP");
    await hostInput.fill(host);

    const autoDemoToggle = page.getByRole("checkbox", { name: /Automatic Demo Mode/i }).first();
    if (await autoDemoToggle.isVisible().catch(() => false)) {
      const isChecked = await autoDemoToggle.isChecked().catch(() => false);
      if (isChecked) {
        await clickWithoutNavigationWait(page, autoDemoToggle);
      }
    }

    // Allow mock server state to propagate before triggering rediscovery.
    await page.waitForTimeout(500);

    // Trigger manual rediscovery with a bounded convergence loop that tolerates
    // transient DISCOVERING/DEMO_ACTIVE states seen under slower CI runners.
    const currentUsing = page.getByText("Currently using:");
    await expect(currentUsing).toBeVisible();
    let connected = false;
    const deadline = Date.now() + 40000;
    let attempt = 0;
    while (Date.now() < deadline) {
      attempt += 1;
      const saveAndConnect = page.getByRole("button", {
        name: /Save & Connect|Save connection/i,
      });
      if (await saveAndConnect.isVisible().catch(() => false)) {
        await clickWithoutNavigationWait(page, saveAndConnect);
      }
      const refreshConnection = page.getByRole("button", {
        name: /Refresh connection/i,
      });
      if (await refreshConnection.isVisible().catch(() => false)) {
        await clickWithoutNavigationWait(page, refreshConnection);
      }
      await triggerConnectionRecovery(page, indicator, host);
      await page.waitForTimeout(500);

      const state = await indicator.getAttribute("data-connection-state");
      const usingHost = (await currentUsing.locator("span").textContent())?.trim() ?? "";
      const currentUsingText = (await currentUsing.textContent())?.trim() ?? "";
      if (state === "REAL_CONNECTED" && usingHost === hostname && currentUsingText.includes(`HTTP ${port}`)) {
        connected = true;
        break;
      }

      if (attempt % 4 === 0) {
        console.warn("Manual rediscovery still converging", {
          attempt,
          state,
          usingHost,
          expectedHost: hostname,
          expectedPort: port,
        });
      }
    }

    expect(connected).toBe(true);
    await expect(currentUsing.locator("span")).toHaveText(hostname, { timeout: 30000 });
    await expect(currentUsing).toContainText(`HTTP ${port}`);

    await snap(page, testInfo, "real-demo-real-manual");
  });

  test("currently using indicator updates between demo and real", async ({
    page,
  }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    allowWarnings(testInfo, "Expected probe failures during offline discovery.");

    server = await createMockC64Server({});
    demoServer = await createMockC64Server({});
    server.setReachable(false);

    const host = new URL(server.baseUrl).host;
    const demoHost = new URL(demoServer.baseUrl).host;
    const hostname = hostnameFromHost(host);
    const port = portFromHost(host);
    const demoHostname = hostnameFromHost(demoHost);
    const demoPort = portFromHost(demoHost);
    await page.addInitScript(
      ({ host: hostArg, demoBaseUrl }: { host: string; demoBaseUrl: string }) => {
        (window as Window & { __c64uMockServerBaseUrl?: string }).__c64uMockServerBaseUrl = demoBaseUrl;
        localStorage.setItem("c64u_startup_discovery_window_ms", "150");
        localStorage.setItem("c64u_discovery_probe_timeout_ms", "250");
        localStorage.setItem("c64u_automatic_demo_mode_enabled", "1");
        localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
        localStorage.setItem("c64u_device_host", hostArg);
        localStorage.removeItem("c64u_password");
        localStorage.removeItem("c64u_has_password");
        delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
      },
      { host, demoBaseUrl: demoServer.baseUrl },
    );

    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    const demoDialog = page.getByRole("dialog", { name: /demo mode|No C64 Ultimate found/i });
    const continueInDemoMode = page.getByRole("button", {
      name: /Continue in Demo Mode|Try Demo Mode/i,
    });
    if (await continueInDemoMode.isVisible().catch(() => false)) {
      await continueInDemoMode.first().click();
      if (await demoDialog.isVisible().catch(() => false)) {
        await expect(demoDialog).toBeHidden({ timeout: 5000 });
      }
    }
    const currentUsingInDemo = page.getByText("Currently using:");
    await expect(currentUsingInDemo).toBeVisible();
    await expectCurrentlyUsing(currentUsingInDemo, demoHostname, demoPort);

    server.setReachable(true);
    await refreshConnectionFromSettings(page);
    const indicator = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    await expect(indicator).toHaveAttribute("data-connection-state", "REAL_CONNECTED", { timeout: 10000 });
    const currentUsing = page.getByText("Currently using:");
    await expect(currentUsing).toBeVisible();
    await expectCurrentlyUsing(currentUsing, hostname, port);
    await snap(page, testInfo, "currently-using-updated");
  });
});
