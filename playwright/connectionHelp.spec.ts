/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { test, expect, type Page } from "@playwright/test";
import { variant } from "../src/generated/variant";
import type { SituationId } from "../src/lib/connection/connectionHelp";
import { SETUP_FOUND } from "../src/lib/connection/connectionHelpActionMessages";
import { createMockFtpServer } from "../tests/contract/mockFtpServer";
import { createMockC64Server, type MockC64Server } from "../tests/mocks/mockC64Server";
import {
  applyOfflineMode,
  dismissStartupDialog,
  connectionHelpCard,
  connectionHelpCopy,
  expectConnected,
  expectNoForbiddenWords,
  expectSituation,
  holdDeviceSearch,
  forbiddenWordsIn,
  seedConnectedApp,
  seedOfflineApp,
  setDeviceConfigItem,
  type OfflineMode,
  WEB_PROBE_TIMEOUT_MS,
} from "./connectionHelpHarness";
import { DISPLAY_PROFILE_VIEWPORTS } from "./displayProfileViewports";
import { seedFtpConfig, startFtpTestServers } from "./ftpTestUtils";
import { installLiveViewStreamStub } from "./liveViewStreamStub";
import { allowWarnings } from "./testArtifacts";
import { disableTraceAssertions } from "./traceUtils";

/**
 * Connection help in front of a C64 that fails in each way the mock server can fail.
 *
 * The app under test is whichever variant `src/generated/variant.ts` was built for; run the spec once
 * per variant to cover both editions. Every card is also checked for the technical words connection help
 * promises never to show.
 *
 * The web build cannot tell a refused connection from an unanswered one: a browser reports both as
 * "Failed to fetch", which the app classifies as an unknown failure. Android separates them by message
 * text and duration (`classifyAndroidConnectFailure`), so a refused connection reaches
 * c64-remote-control-off there (c64-forgot-settings for a C64 that answered before) and reaches
 * c64-not-answering here. A web page that answers 200 with HTML is likewise classified as an unknown
 * failure, not as a different device. Each case asserts the situation the web build really reaches.
 * A C64 that has already answered before is a saved device, which skips the startup dialog.
 */

const PROFILES = ["compact", "medium"] as const;

type OfflineCase = {
  name: string;
  mode: OfflineMode;
  knownGoodBefore?: boolean;
  /** What the app shows in the browser. */
  situation: SituationId;
};

const OFFLINE_CASES: OfflineCase[] = [
  { name: "refused", mode: "refused", situation: "c64-not-answering" },
  {
    name: "refused for a C64 that answered before",
    mode: "refused",
    knownGoodBefore: true,
    situation: "c64-not-answering",
  },
  { name: "timeout", mode: "timeout", situation: "c64-not-answering" },
  {
    name: "timeout for a C64 that answered before",
    mode: "timeout",
    knownGoodBefore: true,
    situation: "c64-off-or-moved",
  },
  { name: "a web server that answers 404 to everything", mode: "not-ultimate-404", situation: "address-not-a-c64" },
  {
    name: "a web page answering 200",
    mode: "not-ultimate-html-200",
    situation: "c64-not-answering",
  },
];

test.describe(`Connection help, offline (${variant.appId})`, () => {
  let server: MockC64Server;

  test.beforeEach(async () => {
    const testInfo = test.info();
    disableTraceAssertions(testInfo, "Connection help coverage; trace assertions disabled.");
    allowWarnings(testInfo, "The C64 is deliberately unreachable.");
    server = await createMockC64Server({});
  });

  test.afterEach(async () => {
    await server.close();
  });

  for (const profile of PROFILES) {
    for (const offline of OFFLINE_CASES) {
      test(`${profile}: ${offline.name} shows ${offline.situation} on Home, and on the startup dialog for a first connection @layout`, async ({
        page,
      }) => {
        const { viewport, override } = DISPLAY_PROFILE_VIEWPORTS[profile];
        await seedOfflineApp(page, server, { knownGoodBefore: offline.knownGoodBefore });
        await page.addInitScript((profileOverride: string) => {
          localStorage.setItem("c64u_display_profile_override", profileOverride);
        }, override);
        await applyOfflineMode(server, offline.mode);
        await page.setViewportSize(viewport);
        await page.goto("/", { waitUntil: "domcontentloaded" });

        if (!offline.knownGoodBefore) {
          const startupCard = connectionHelpCard(page, "startup");
          await expectSituation(startupCard, offline.situation);
          if (offline.situation === "c64-not-answering") {
            const title = startupCard.getByRole("heading", { name: "Can't reach the C64" });
            await expect(title).toBeVisible();
            const lineCount = await title.evaluate((element) => {
              const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
              return element.getBoundingClientRect().height / lineHeight;
            });
            expect(lineCount).toBeLessThanOrEqual(1.1);
          }
          await expectNoForbiddenWords(startupCard, `startup card for ${offline.name}`);
          await expect(startupCard.getByTestId("startup-connection-help-primary")).toHaveText(
            connectionHelpCopy(offline.situation).primary?.label ?? "",
          );
          await dismissStartupDialog(page);
        }
        const homeCard = connectionHelpCard(page, "home");
        await expectSituation(homeCard, offline.situation);
        await expectNoForbiddenWords(homeCard, `Home card for ${offline.name}`);
      });
    }
  }
});

test.describe(`Connection help on an unreliable link (${variant.appId})`, () => {
  let server: MockC64Server;

  test.beforeEach(async () => {
    const testInfo = test.info();
    disableTraceAssertions(testInfo, "Connection help coverage; trace assertions disabled.");
    allowWarnings(testInfo, "The C64 is deliberately unreachable for part of the test.");
    server = await createMockC64Server({});
  });

  test.afterEach(async () => {
    await server.close();
  });

  test("a C64 that answers again after a dropout is connected by itself, and the app says so @layout", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await seedOfflineApp(page, server, { knownGoodBefore: true });
    await page.addInitScript(() => localStorage.removeItem("c64u_notification_visibility"));
    await applyOfflineMode(server, "timeout");
    await page.goto("/", { waitUntil: "domcontentloaded" });

    const homeCard = connectionHelpCard(page, "home");
    await expectSituation(homeCard, "c64-off-or-moved");

    server.setFaultMode("none");
    server.setLatencyMs(null);

    await expectConnected(page);
    await expect(homeCard).toBeHidden();
    await expect(page.getByText(SETUP_FOUND).first()).toBeVisible();
  });

  test("a slow C64 that still answers within the probe budget connects without a card @layout", async ({ page }) => {
    await seedOfflineApp(page, server, { knownGoodBefore: true });
    server.setLatencyMs(WEB_PROBE_TIMEOUT_MS / 2);
    await page.goto("/", { waitUntil: "domcontentloaded" });

    await expectConnected(page);
    await expect(connectionHelpCard(page, "home")).toBeHidden();
  });
});

test.describe(`Connection help by touch (${variant.appId})`, () => {
  test.use({ hasTouch: true });
  let server: MockC64Server;

  test.beforeEach(async () => {
    const testInfo = test.info();
    disableTraceAssertions(testInfo, "Connection help coverage; trace assertions disabled.");
    allowWarnings(testInfo, "The C64 is deliberately unreachable.");
    server = await createMockC64Server({});
  });

  test.afterEach(async () => {
    await server.close();
  });

  test("a tap opens the sheet from the setup hint, a tap on close closes it, and a tap on its button acts and closes it @layout", async ({
    page,
  }) => {
    await openProfile(page, "compact");
    await seedOfflineApp(page, server, { startupDiscoveryWindowMs: 500 });
    await applyOfflineMode(server, "timeout");
    const releaseSearch = await holdDeviceSearch(page);
    await page.goto("/", { waitUntil: "domcontentloaded" });

    const hint = page.getByTestId("connection-help-setup-hint");
    const sheet = page.getByTestId("connection-help-sheet");
    await hint.tap();
    await expect(sheet).toBeVisible();
    await expect(page.getByTestId("connection-help-sheet-title")).toHaveText(connectionHelpCopy("first-setup").title);
    await sheet.getByRole("button", { name: /close/i }).tap();
    await expect(sheet).toBeHidden();

    await hint.tap();
    await expect(sheet).toBeVisible();
    await sheet.getByTestId("connection-help-primary").tap();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (JSON.parse(localStorage.getItem("c64u_app_logs") ?? "[]") as Array<{ details?: { action?: string } }>).some(
            (entry) => entry.details?.action === "ok",
          ),
        ),
      )
      .toBe(true);
    await expect(sheet).toBeHidden();
    releaseSearch();
  });
});

const STREAM_START = /^\/v1\/streams\/[^/]+:start$/;

const activeSlot = (page: Page) => page.locator('[data-slot-active="true"]');

const openProfile = async (page: Page, profile: (typeof PROFILES)[number]) => {
  const { viewport, override } = DISPLAY_PROFILE_VIEWPORTS[profile];
  await page.addInitScript((profileOverride: string) => {
    localStorage.setItem("c64u_display_profile_override", profileOverride);
  }, override);
  await page.setViewportSize(viewport);
};

/**
 * Test builds answer Telnet from a simulated device whenever the selected host is the mock server.
 * Forgetting the mock server's address makes the repair use the web Telnet plugin, which a browser
 * cannot open and which therefore refuses every connection.
 */
const useWebTelnetPlugin = (page: Page) =>
  page.evaluate(() => {
    const win = window as Window & { __c64uExpectedBaseUrl?: string; __c64uMockServerBaseUrl?: string };
    delete win.__c64uExpectedBaseUrl;
    delete win.__c64uMockServerBaseUrl;
  });

const openDiagnostics = async (page: Page) => {
  const badge = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
  // A plain click is intercepted by the app bar's own overlay at the compact width.
  await badge.evaluate((node) => (node as HTMLButtonElement).click());
  await expect(page.getByTestId("diagnostics-sheet")).toBeVisible();
};

const startVideoStream = async (page: Page) => {
  const toggle = activeSlot(page).getByTestId("home-section-toggle-live-view");
  await expect(toggle).toBeVisible({ timeout: 30_000 });
  await toggle.scrollIntoViewIfNeeded();
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await activeSlot(page).getByTestId("live-view-card").getByTestId("av-video-toggle").click();
};

type ConnectedCase = {
  name: string;
  situation: SituationId;
};

test.describe(`Connection help, connected (${variant.appId})`, () => {
  let server: MockC64Server;

  test.beforeEach(async () => {
    const testInfo = test.info();
    disableTraceAssertions(testInfo, "Connection help coverage; trace assertions disabled.");
    allowWarnings(testInfo, "The mock C64 deliberately fails the request under test.");
    server = await createMockC64Server({});
  });

  test.afterEach(async () => {
    await server.close();
  });

  for (const profile of PROFILES) {
    const streamCases: Array<ConnectedCase & { error: string; status: number }> = [
      {
        name: "stream start 500 with No Operational Network Interface",
        situation: "live-view-needs-cable",
        status: 500,
        error: "No Operational Network Interface",
      },
      {
        name: "unicast resolve 404 with Network Host Resolve Error",
        situation: "live-view-phone-unreachable",
        status: 404,
        error: "Network Host Resolve Error",
      },
    ];
    for (const streamCase of streamCases) {
      test(`${profile}: ${streamCase.name} shows ${streamCase.situation} in the Live View card @layout`, async ({
        page,
      }) => {
        await seedConnectedApp(page, server);
        await installLiveViewStreamStub(page, { answerStreamRequests: false });
        await openProfile(page, profile);
        // Firmware without Wi-Fi streams, so that the refusal of the Ethernet stream is the last word.
        server.setRouteOverrides([
          { pathPattern: /^\/v1\/streams(\/\w+:start_wifi)?$/, status: 404 },
          { method: "PUT", pathPattern: STREAM_START, status: streamCase.status, json: { errors: [streamCase.error] } },
        ]);
        await page.goto("/", { waitUntil: "domcontentloaded" });
        await expectConnected(page);
        await startVideoStream(page);

        const card = connectionHelpCard(page, "live-view");
        await expectSituation(card, streamCase.situation);
        await expectNoForbiddenWords(card, `Live View card for ${streamCase.name}`);
        await expect(card.getByTestId("live-view-connection-help-primary")).toHaveText(
          connectionHelpCopy(streamCase.situation).primary?.label ?? "",
        );
      });
    }

    test(`${profile}: a request the C64 does not support leaves Diagnostics without a connection help card @layout`, async ({
      page,
    }) => {
      await seedConnectedApp(page, server);
      await openProfile(page, profile);
      server.setRouteOverrides([{ pathPattern: /^\/v1\/machine:input$/, status: 404 }]);
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await expectConnected(page);
      await activeSlot(page).getByTestId("home-machine-inline-openRemoteInput").click();
      await expect(page.getByTestId("remote-input-joystick-unavailable-reason")).toBeVisible();
      await page.getByTestId("remote-input-key-a").dispatchEvent("click");
      await expect
        .poll(() => server.requests.filter((request) => request.url.startsWith("/v1/machine:input")).length)
        .toBeGreaterThan(0);
      await page.getByTestId("remote-input-close").click();
      await openDiagnostics(page);

      await expect(page.getByTestId("diagnostics-connection-help")).toBeHidden();
      await expect(connectionHelpCard(page, "diagnostics")).toHaveCount(0);
    });

    const flashSaves = (mock: MockC64Server) =>
      mock.requests.filter((request) => request.method === "PUT" && request.url.includes("save_to_flash")).length;

    test(`${profile}: a C64 with file and menu access already on gets no setup offer and no save @layout`, async ({
      page,
    }) => {
      for (const item of ["FTP File Service", "Telnet Remote Menu Service", "Web Remote Control Service"]) {
        await setDeviceConfigItem(server, "Network Settings", item, "Enabled");
      }
      await seedConnectedApp(page, server, { setupDeclined: false });
      await openProfile(page, profile);
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await expectConnected(page);
      await expect
        .poll(() => server.requests.some((request) => /Network(%20| )Settings/.test(request.url)), {
          message: "the app never read the Network Settings, so the absence of an offer proves nothing",
        })
        .toBe(true);

      await expect(page.getByTestId("connection-help-sheet")).toBeHidden();
      expect(flashSaves(server)).toBe(0);
    });

    test(`${profile}: Turn on file and menu access turns file access on when the service starts listening 1.9 s after the write, as a real C64 does @layout`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const ftp = await startFtpTestServers();
      const { host, port } = ftp.ftpServer;
      await ftp.ftpServer.close();
      let lateFtp: Awaited<ReturnType<typeof createMockFtpServer>> | null = null;
      try {
        await setDeviceConfigItem(server, "Network Settings", "FTP File Service", "Disabled");
        await setDeviceConfigItem(server, "Network Settings", "Telnet Remote Menu Service", "Enabled");
        await seedConnectedApp(page, server, { setupDeclined: false });
        await seedFtpConfig(page, { host, port, bridgeUrl: ftp.bridgeServer.baseUrl });
        await page.addInitScript(() => localStorage.removeItem("c64u_notification_visibility"));
        await openProfile(page, profile);
        await page.goto("/", { waitUntil: "domcontentloaded" });
        await expectConnected(page);

        const card = connectionHelpCard(page, "");
        await expectSituation(card, "finish-setup", { title: page.getByTestId("connection-help-sheet-title") });
        const savesBefore = flashSaves(server);
        const clickedAt = await page.evaluate(() => new Date().toISOString());
        await card.getByTestId("connection-help-primary").click();
        await expect(card.getByRole("status")).toHaveText("Turning on access and checking that it works…");
        await expect(card.getByTestId("connection-help-primary")).toBeDisabled();

        await expect
          .poll(() => server.requests.some((r) => r.method === "PUT" && /FTP%20File%20Service.*Enabled/.test(r.url)))
          .toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 1_900));
        lateFtp = await createMockFtpServer({ rootDir: "playwright/fixtures/ftp-root", host, port });

        await expect(page.getByTestId("connection-help-sheet")).toBeHidden({ timeout: 30_000 });
        await expect(page.getByText("File access is on").first()).toBeVisible();
        expect(flashSaves(server) - savesBefore).toBe(1);
        const problems = await page.evaluate((since) => {
          const logs = JSON.parse(localStorage.getItem("c64u_app_logs") ?? "[]") as Array<{
            level: string;
            message: string;
            timestamp: string;
          }>;
          return logs
            .filter((entry) => entry.timestamp >= since && (entry.level === "warn" || entry.level === "error"))
            .map((entry) => entry.message);
        }, clickedAt);
        expect(problems).toEqual([]);
      } finally {
        await lateFtp?.close();
        await ftp.bridgeServer.close();
      }
    });

    test(`${profile}: browsing the C64 with file access off opens the card, and turning it on lists the folder @layout`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const ftp = await startFtpTestServers();
      const { host, port } = ftp.ftpServer;
      await ftp.ftpServer.close();
      let lateFtp: Awaited<ReturnType<typeof createMockFtpServer>> | null = null;
      try {
        await setDeviceConfigItem(server, "Network Settings", "FTP File Service", "Disabled");
        await setDeviceConfigItem(server, "Network Settings", "Telnet Remote Menu Service", "Enabled");
        await seedConnectedApp(page, server);
        await seedFtpConfig(page, { host, port, bridgeUrl: ftp.bridgeServer.baseUrl });
        await openProfile(page, profile);
        await page.goto("/play", { waitUntil: "domcontentloaded" });
        await expectConnected(page);

        await page.getByRole("button", { name: /Add items|Add more items/i }).click();
        await page.getByTestId("import-option-c64u").click();
        await expect(page.getByTestId("item-selection-browse-error")).toBeVisible();
        const card = connectionHelpCard(page, "");
        await expectSituation(card, "file-access-off", { title: page.getByTestId("connection-help-sheet-title") });
        await expectNoForbiddenWords(page.getByTestId("connection-help-sheet"), "file access card");

        const savesBefore = flashSaves(server);
        await card.getByTestId("connection-help-primary").click();
        await expect
          .poll(() => server.requests.some((r) => r.method === "PUT" && /FTP%20File%20Service.*Enabled/.test(r.url)))
          .toBe(true);
        lateFtp = await createMockFtpServer({ rootDir: "playwright/fixtures/ftp-root", host, port });

        await expect(page.getByTestId("connection-help-sheet")).toBeHidden({ timeout: 30_000 });
        await expect(page.getByTestId("item-selection-browse-error")).toBeHidden({ timeout: 30_000 });
        await expect(page.getByRole("button", { name: /^Open / }).first()).toBeVisible();
        expect(flashSaves(server) - savesBefore).toBe(1);
      } finally {
        await lateFtp?.close();
        await ftp.bridgeServer.close();
      }
    });

    const serviceCases = [
      {
        name: "FTP refused",
        off: "FTP File Service",
        on: "Telnet Remote Menu Service",
        situation: "file-access-repair-failed" as const,
      },
      {
        name: "Telnet refused",
        off: "Telnet Remote Menu Service",
        on: "FTP File Service",
        situation: "menu-access-repair-failed" as const,
      },
    ];
    for (const serviceCase of serviceCases) {
      test(`${profile}: ${serviceCase.name} after turning on file and menu access shows ${serviceCase.situation} in the connection help sheet @layout`, async ({
        page,
      }) => {
        test.setTimeout(120_000);
        const ftp = await startFtpTestServers();
        try {
          await ftp.ftpServer.close();
          await setDeviceConfigItem(server, "Network Settings", serviceCase.off, "Disabled");
          await setDeviceConfigItem(server, "Network Settings", serviceCase.on, "Enabled");
          await seedConnectedApp(page, server, { setupDeclined: false });
          await seedFtpConfig(page, {
            host: ftp.ftpServer.host,
            port: ftp.ftpServer.port,
            bridgeUrl: ftp.bridgeServer.baseUrl,
          });
          await openProfile(page, profile);
          await page.goto("/", { waitUntil: "domcontentloaded" });
          await expectConnected(page);

          const card = connectionHelpCard(page, "");
          const title = page.getByTestId("connection-help-sheet-title");
          await expectSituation(card, "finish-setup", { title });
          await expectNoForbiddenWords(page.getByTestId("connection-help-sheet"), "setup offer sheet");
          await useWebTelnetPlugin(page);
          await card.getByTestId("connection-help-primary").click();

          await expectSituation(card, serviceCase.situation, { title, timeout: 60_000 });
          await expectNoForbiddenWords(page.getByTestId("connection-help-sheet"), `${serviceCase.name} sheet`);
        } finally {
          await ftp.bridgeServer.close();
        }
      });
    }
  }
});

test("the forbidden-word check rejects each technical word and allows the device menu item names", () => {
  for (const text of ["HTTP 404", "an IP address", "the host", "a REST call", "timed out", "WebView", "Telnet"]) {
    expect(forbiddenWordsIn(text), text).not.toBeNull();
  }
  for (const text of ["Choose FTP File Service", "Telnet Remote Menu Service", "Wi-Fi", "Hostess", "iPhone"]) {
    expect(forbiddenWordsIn(text), text).toBeNull();
  }
});
