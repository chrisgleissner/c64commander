/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Runs on the default appearance style only; see appearanceGeometryInvariance.spec.ts, which proves
 * switching style changes zero geometry so this overflow coverage holds for all twelve generated
 * palettes.
 */

import { test, expect } from "@playwright/test";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { seedUiMocks } from "./uiMocks";
import { seedFtpConfig, startFtpTestServers } from "./ftpTestUtils";
import { assertNoUiIssues, attachStepScreenshot, finalizeEvidence, startStrictUiMonitoring } from "./testArtifacts";
import { disableTraceAssertions } from "./traceUtils";
import { enableGoldenTrace } from "./goldenTraceRegistry";
import { saveCoverageFromPage } from "./withCoverage";
import { clickSourceSelectionButton } from "./sourceSelection";
import { layoutTest, enforceDeviceTestMapping } from "./layoutTest";
import { DISPLAY_PROFILE_VIEWPORT_SEQUENCE, DISPLAY_PROFILE_VIEWPORTS } from "./displayProfileViewports";

const snap = async (page: Page, testInfo: TestInfo, label: string) => {
  await attachStepScreenshot(page, testInfo, label);
};

const expectNoHorizontalOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    const body = document.body;
    return {
      docOverflow: doc.scrollWidth - doc.clientWidth,
      bodyOverflow: body.scrollWidth - body.clientWidth,
    };
  });
  expect(overflow.docOverflow, "Document width overflow detected").toBeLessThanOrEqual(1);
  expect(overflow.bodyOverflow, "Body width overflow detected").toBeLessThanOrEqual(1);
};

const expectDialogWithinViewport = async (page: Page, dialog: Locator) => {
  await expect(dialog).toBeVisible();
  await expect
    .poll(async () => {
      const dialogBox = await dialog.boundingBox();
      const viewport = page.viewportSize();
      if (!dialogBox || !viewport) return false;
      return (
        dialogBox.x >= 0 &&
        dialogBox.y >= 0 &&
        dialogBox.x + dialogBox.width <= viewport.width &&
        dialogBox.y + dialogBox.height <= viewport.height
      );
    })
    .toBe(true);
};

const applyDisplayProfileOverride = async (page: Page, profileId: keyof typeof DISPLAY_PROFILE_VIEWPORTS) => {
  const profile = DISPLAY_PROFILE_VIEWPORTS[profileId];
  await page.setViewportSize(profile.viewport);
  await page.addInitScript(
    ({ override }) => {
      localStorage.setItem("c64u_display_profile_override", override);
    },
    { override: profile.override },
  );
};

const waitForConnectedBadge = async (page: Page) => {
  const badge = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
  await expect(badge).toBeVisible();
  await expect(badge).toHaveAttribute("data-connection-state", /REAL_CONNECTED|DEMO_CONNECTED/, { timeout: 10000 });
  return badge;
};

const readRect = async (locator: Locator) =>
  locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      left: rect.left,
      width: rect.width,
      height: rect.height,
    };
  });

const expectVerticalOverflowHandled = async (container: Locator) => {
  const metrics = await container.evaluate((el: HTMLElement) => {
    const style = window.getComputedStyle(el);
    return {
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      overflowY: style.overflowY,
    };
  });

  if (metrics.scrollHeight > metrics.clientHeight) {
    expect(metrics.overflowY).not.toBe("visible");
  }
};

const seedDiskLibrary = async (
  page: Page,
  disks: Array<{
    id: string;
    name: string;
    path: string;
    location: "local" | "ultimate";
    group?: string | null;
    importOrder?: number | null;
  }>,
) => {
  await page.addInitScript(
    ({ disks: seedDisks }) => {
      const payload = {
        disks: seedDisks.map((disk) => ({
          ...disk,
          group: disk.group ?? null,
          importedAt: new Date().toISOString(),
          sizeBytes: 1234,
          modifiedAt: new Date().toISOString(),
        })),
      };
      localStorage.setItem("c64u_disk_library:TEST-123", JSON.stringify(payload));
    },
    { disks },
  );
};

const seedPlaylistStorage = async (
  page: Page,
  items: Array<{
    source: "ultimate" | "local";
    path: string;
    name: string;
    durationMs?: number;
  }>,
) => {
  await page.addInitScript(
    ({ seedItems }) => {
      const payload = {
        items: seedItems,
        currentIndex: -1,
      };
      localStorage.setItem("c64u_playlist:v1:TEST-123", JSON.stringify(payload));
    },
    { seedItems: items },
  );
};

test.describe("Layout overflow safeguards", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Layout-only coverage; trace assertions disabled.");
    enforceDeviceTestMapping(testInfo);
    await startStrictUiMonitoring(page, testInfo);
    server = await createMockC64Server();
    await seedUiMocks(page, server.baseUrl);
    await page.setViewportSize({ width: 360, height: 740 });
  });

  test.afterEach(async ({ page }, testInfo) => {
    try {
      await saveCoverageFromPage(page, testInfo.title);
      await assertNoUiIssues(page, testInfo);
    } finally {
      await finalizeEvidence(page, testInfo);
      await server.close();
    }
  });

  layoutTest("disks page handles long names without overflow @layout", async ({ page }, testInfo) => {
    await seedDiskLibrary(page, [
      {
        id: "local:/Extremely/Long/Path/With/Deep/Structure/And-A-Super-Long-Disk-Name-That-Should-Not-Overflow-Device-Width.d64",
        name: "Super-Long-Disk-Name-That-Should-Not-Overflow-Device-Width.d64",
        path: "/Extremely/Long/Path/With/Deep/Structure/And-A-Super-Long-Disk-Name-That-Should-Not-Overflow-Device-Width.d64",
        location: "local",
        group: "Group-With-An-Extra-Long-Name-For-Overflow-Testing",
        importOrder: 1,
      },
      {
        id: "ultimate:/Usb0/Long-Names-For-Overflow-Testing/Another-Very-Long-Disk-Name-That-Should-Not-Overflow.d64",
        name: "Another-Very-Long-Disk-Name-That-Should-Not-Overflow.d64",
        path: "/Usb0/Long-Names-For-Overflow-Testing/Another-Very-Long-Disk-Name-That-Should-Not-Overflow.d64",
        location: "ultimate",
        group: null,
        importOrder: 2,
      },
    ]);

    await page.goto("/disks", { waitUntil: "domcontentloaded" });
    await snap(page, testInfo, "disks-long-names");
    await expectNoHorizontalOverflow(page);

    const viewAll = page.getByRole("button", { name: "View all" }).first();
    if (await viewAll.isVisible()) {
      await viewAll.click();
      const dialog = page.getByRole("dialog");
      await expectDialogWithinViewport(page, dialog);
      await snap(page, testInfo, "disks-view-all");
      await expectNoHorizontalOverflow(page);
      await page.keyboard.press("Escape");
    }
  });

  layoutTest("playlist list handles long names without overflow @layout", async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      const payload = {
        items: [
          {
            source: "ultimate",
            path: "/Usb0/Long/Path/With/An-Extremely-Long-File-Name-That-Should-Not-Overflow-When-Rendered.sid",
            name: "An-Extremely-Long-File-Name-That-Should-Not-Overflow-When-Rendered.sid",
            durationMs: 60000,
            songNr: 1,
            sourceId: null,
          },
        ],
        currentIndex: 0,
      };
      localStorage.setItem("c64u_playlist:v1:TEST-123", JSON.stringify(payload));
    });

    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await snap(page, testInfo, "playlist-long-names");
    await expectNoHorizontalOverflow(page);

    const viewAll = page.getByRole("button", { name: "View all" }).first();
    if (await viewAll.isVisible()) {
      await viewAll.click();
      const dialog = page.getByRole("dialog");
      await expectDialogWithinViewport(page, dialog);
      await snap(page, testInfo, "playlist-view-all");
      await expectNoHorizontalOverflow(page);
      await page.keyboard.press("Escape");
    }
  });

  layoutTest("playlist filter header does not cause overflow @layout", async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      localStorage.setItem("c64u_list_preview_limit", "5");
    });
    await seedPlaylistStorage(
      page,
      Array.from({ length: 60 }, (_, index) => ({
        source: "ultimate" as const,
        path: `/Usb0/Demos/Track_${String(index + 1).padStart(3, "0")}.sid`,
        name: `Track_${String(index + 1).padStart(3, "0")}.sid`,
        durationMs: 5000,
      })),
    );

    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "View all" }).click();
    const dialog = page.getByRole("dialog");
    await expectDialogWithinViewport(page, dialog);

    await page.getByTestId("view-all-filter-toggle").click();
    const filter = page.getByTestId("view-all-filter-input");
    await filter.fill("Track_0");
    await snap(page, testInfo, "view-all-filter");
    await expectNoHorizontalOverflow(page);
  });

  layoutTest("FTP browser handles long names without overflow @layout", async ({ page }, testInfo) => {
    const ftpServers = await startFtpTestServers();
    await seedFtpConfig(page, {
      host: ftpServers.ftpServer.host,
      port: ftpServers.ftpServer.port,
      bridgeUrl: ftpServers.bridgeServer.baseUrl,
      password: "",
    });

    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Add items|Add more items/i }).click();
    await clickSourceSelectionButton(page.getByRole("dialog"), "C64 Ultimate");

    const dialog = page.getByRole("dialog");
    await expectDialogWithinViewport(page, dialog);
    await expect(dialog.getByText("Usb0", { exact: true })).toBeVisible();
    await dialog.locator('[data-testid="source-entry-row"]', { hasText: "Usb0" }).first().click();
    await dialog
      .locator('[data-testid="source-entry-row"]', {
        hasText: "Long-Names-For-Overflow-Testing",
      })
      .first()
      .click();
    await dialog
      .locator('[data-testid="source-entry-row"]', {
        hasText: "Super-Long-Folder-Name-That-Is-Definitely-Too-Wide-For-Mobile-Viewports-And-Should-Wrap",
      })
      .first()
      .click();
    await snap(page, testInfo, "ftp-long-names");
    await expectNoHorizontalOverflow(page);
    await expectDialogWithinViewport(page, dialog);

    await ftpServers.close();
  });

  layoutTest("diagnostics dialog stays within viewport @layout", async ({ page }, testInfo) => {
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await snap(page, testInfo, "settings-open");
    await expectNoHorizontalOverflow(page);

    await page.getByRole("button", { name: "Open diagnostics", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await snap(page, testInfo, "diagnostics-dialog");
    await expectNoHorizontalOverflow(page);
    await expectDialogWithinViewport(page, dialog);
  });

  layoutTest("settings page handles long hostnames without overflow @layout", async ({ page }, testInfo) => {
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    const hostInput = page.getByLabel("Address of your C64");
    await hostInput.fill(
      "super-long-hostname-with-many-subdomains-and-segments-that-should-wrap-without-overflow.example.c64u.local",
    );
    const passwordInput = page.getByLabel("Network Password");
    await passwordInput.fill("ultra-long-password-value-that-should-not-force-horizontal-scrolling-on-small-devices");
    await snap(page, testInfo, "settings-long-hostname");
    await expectNoHorizontalOverflow(page);
  });

  layoutTest("settings logs handle long error messages without overflow @layout", async ({ page }, testInfo) => {
    enableGoldenTrace(testInfo);
    await page.addInitScript(() => {
      const payload = [
        {
          id: "long-error-1",
          level: "error",
          message:
            "Extremely-long-error-message-with-a-very-long-url-https://example.c64u.local/some/really/long/path/that/should-not-overflow",
          timestamp: new Date().toISOString(),
          details: {
            requestUrl:
              "https://example.c64u.local/some/really/long/path/that/should-not-overflow?with=query&and=parameters",
          },
        },
      ];
      localStorage.setItem("c64u_app_logs", JSON.stringify(payload));
    });

    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Open diagnostics", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await snap(page, testInfo, "settings-long-log");
    await expectNoHorizontalOverflow(page);
  });

  layoutTest(
    "settings header badge avoids overflow in compact and medium worst cases @layout",
    async ({ page }, testInfo) => {
      for (const profileId of ["compact", "medium"] as const) {
        await applyDisplayProfileOverride(page, profileId);
        await page.goto("/settings", { waitUntil: "domcontentloaded" });
        await page.waitForFunction(
          (expected) => document.documentElement.dataset.displayProfile === expected,
          profileId,
        );
        const headerRow = page.getByTestId("app-bar-row");
        const badge = page.getByTestId("unified-health-badge");

        await expect(badge).toHaveAttribute("data-connectivity-state", "Online");
        await badge.evaluate((element) => {
          element.setAttribute("data-health-state", "Unhealthy");
          element.setAttribute("aria-label", "Connected to 127.0.0.1, unhealthy, 999+ problems");
          element.textContent = "127.0.0.1 999+";
        });

        await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
        await expect(badge).toBeVisible();
        await expect(badge).toHaveAttribute("data-health-state", "Unhealthy");
        await expect(badge).toContainText("999+");

        const badgeMetrics = await badge.evaluate((element) => ({
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
        }));
        expect(badgeMetrics.scrollWidth, `${profileId} badge overflow detected`).toBeLessThanOrEqual(
          badgeMetrics.clientWidth + 1,
        );

        const headerMetrics = await headerRow.evaluate((element) => ({
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
        }));
        expect(headerMetrics.scrollWidth, `${profileId} header row overflow detected`).toBeLessThanOrEqual(
          headerMetrics.clientWidth + 1,
        );

        await snap(page, testInfo, `settings-header-badge-${profileId}`);
        await expectNoHorizontalOverflow(page);
      }
    },
  );

  layoutTest(
    "shared header stays dense across profiles and workflow sheets reuse the reclaimed top space @layout",
    async ({ page }, testInfo) => {
      for (const profileId of DISPLAY_PROFILE_VIEWPORT_SEQUENCE) {
        await applyDisplayProfileOverride(page, profileId);
        await page.goto("/settings", { waitUntil: "domcontentloaded" });
        await page.waitForFunction(
          (expected) => document.documentElement.dataset.displayProfile === expected,
          DISPLAY_PROFILE_VIEWPORTS[profileId].expectedProfile,
        );

        const header = page.locator("header").first();
        const headerRow = page.getByTestId("app-bar-row");
        const titleZone = page.getByTestId("app-bar-title-zone");
        const badge = page.getByTestId("unified-health-badge");
        const scrollContainer = page.locator('main[data-page-scroll-container="true"]').first();
        const tabBar = page.locator("nav.tab-bar").first();
        // Settings' content blocks are now collapsible chapters, which carry their padding on
        // the header and body rather than on the card, so they are not `.profile-card`.
        const firstCard = page.locator("main .profile-card, main section[data-testid^='settings-section-']").first();

        await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
        await expect(badge).toBeVisible();
        await expect.poll(() => header.evaluate((element) => getComputedStyle(element).paddingTop)).toBe("0px");

        const chromeStyles = await Promise.all([
          header.evaluate((element) => ({
            backgroundColor: getComputedStyle(element).backgroundColor,
            borderBottomColor: getComputedStyle(element).borderBottomColor,
          })),
          tabBar.evaluate((element) => ({
            backgroundColor: getComputedStyle(element).backgroundColor,
            borderTopColor: getComputedStyle(element).borderTopColor,
          })),
        ]);

        const [headerBox, headerRowBox, titleBox, badgeBox, tabBarBox, firstCardBox] = await Promise.all([
          readRect(header),
          readRect(headerRow),
          readRect(titleZone),
          readRect(badge),
          readRect(tabBar),
          readRect(firstCard),
        ]);

        expect(
          chromeStyles[0].backgroundColor,
          `${profileId} header/footer rails should share one surface family`,
        ).toBe(chromeStyles[1].backgroundColor);
        expect(
          chromeStyles[0].borderBottomColor,
          `${profileId} header/footer rails should share one divider tone`,
        ).toBe(chromeStyles[1].borderTopColor);
        expect(badgeBox.top, `${profileId} badge should stay inside the header`).toBeGreaterThanOrEqual(
          headerBox.top - 1,
        );
        expect(badgeBox.bottom, `${profileId} badge should stay inside the header`).toBeLessThanOrEqual(
          headerBox.bottom + 1,
        );
        expect(titleBox.bottom, `${profileId} title should stay inside the shared header row`).toBeLessThanOrEqual(
          headerRowBox.bottom + 1,
        );
        /*
         * The header may be shorter than the footer, but it must still hold its target.
         *
         * This was `Math.abs(header - tabBar) <= 20`, which bounded the difference in BOTH
         * directions. The risk it was written for is one-directional — a header that grows and eats
         * the page — and the assertion below already covers that. The two rails also no longer
         * track each other: the header is sized by the 44px touch target, in pixels, while the
         * footer is sized by an icon and a label that both scale with the profile's type ramp. On
         * the expanded profile that is a 49.9px header against a 71.7px footer, and a two-sided
         * bound reads that 21.8px gap as a defect when it is the header being dense, which is what
         * this test's name asks for.
         *
         * What must not happen is the rail collapsing under the target it exists to carry, so that
         * is what is asserted: at least the 44px target plus its own hairline border.
         */
        expect(
          headerBox.height,
          `${profileId} header rail must still hold the 44px touch target it carries`,
        ).toBeGreaterThanOrEqual(44);
        expect(headerBox.height, `${profileId} header rail should not exceed the footer rail`).toBeLessThanOrEqual(
          tabBarBox.height,
        );
        expect(
          firstCardBox.top - headerBox.bottom,
          `${profileId} first content block should start close to the header`,
        ).toBeGreaterThanOrEqual(6);
        expect(
          firstCardBox.top - headerBox.bottom,
          `${profileId} first content block should avoid a detached blank band`,
        ).toBeLessThanOrEqual(16);

        await scrollContainer.evaluate((element) => {
          if (!(element instanceof HTMLElement)) return;
          element.scrollTop = element.scrollHeight;
        });
        await expect(badge).toBeVisible();

        const scrolledBadgeBox = await readRect(badge);
        expect(
          scrolledBadgeBox.bottom,
          `${profileId} badge should remain in header chrome after scroll`,
        ).toBeLessThanOrEqual(headerBox.bottom + 1);

        await snap(page, testInfo, `dense-header-${profileId}`);
        await expectNoHorizontalOverflow(page);
      }

      await applyDisplayProfileOverride(page, "medium");
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await page.waitForFunction(
        (expected) => document.documentElement.dataset.displayProfile === expected,
        DISPLAY_PROFILE_VIEWPORTS.medium.expectedProfile,
      );
      await waitForConnectedBadge(page);

      const titleZone = page.getByTestId("app-bar-title-zone");
      const badge = page.getByTestId("unified-health-badge");
      // Lighting is a collapsible card, closed by default - its Studio button is not in
      // the DOM until the section is opened.
      await page.getByTestId("home-section-toggle-lighting").click();
      await page.getByTestId("home-lighting-studio").click();

      const lightingSheet = page.getByTestId("lighting-studio-sheet");
      await expect(lightingSheet).toBeVisible();

      const [titleBox, badgeCriticalBox, badgeBox, sheetBox] = await Promise.all([
        readRect(titleZone),
        badge.evaluate((element) => {
          const rects = Array.from(element.querySelectorAll<HTMLElement>('[data-overlay-critical="badge"]')).map(
            (node) => {
              const rect = node.getBoundingClientRect();
              return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left };
            },
          );
          // Returning a zero box for an empty match would make the safe-zone assertion below
          // pass against `bottom - 1 === -1`, so removing or renaming the attribute would
          // silently delete the check rather than fail it. `getBadgeCriticalBounds` in
          // `interstitialStyles.ts` returns null in the same case for the same reason.
          if (rects.length === 0) return null;
          return rects.reduce((combined, rect) => ({
            top: Math.min(combined.top, rect.top),
            right: Math.max(combined.right, rect.right),
            bottom: Math.max(combined.bottom, rect.bottom),
            left: Math.min(combined.left, rect.left),
          }));
        }),
        readRect(badge),
        readRect(lightingSheet),
      ]);

      expect(sheetBox.top, "workflow sheet should stop below the title safe zone").toBeGreaterThanOrEqual(
        titleBox.bottom - 1,
      );
      expect(badgeCriticalBox, "the badge draws no [data-overlay-critical] node to measure").not.toBeNull();
      expect(sheetBox.top, "workflow sheet should stop below the badge critical safe zone").toBeGreaterThanOrEqual(
        (badgeCriticalBox as { bottom: number }).bottom - 1,
      );
      expect(sheetBox.top, "workflow sheet should not cover the badge body").toBeGreaterThanOrEqual(badgeBox.top - 1);

      await snap(page, testInfo, "dense-header-lighting-sheet");
      await expectNoHorizontalOverflow(page);
    },
  );

  layoutTest("play dialogs stay within viewport @layout", async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      const payload = {
        items: [
          {
            source: "ultimate",
            path: "/Usb0/Demos/demo.sid",
            name: "demo.sid",
            durationMs: 60000,
            songNr: 1,
            sourceId: null,
          },
          {
            source: "ultimate",
            path: "/Usb0/Demos/demo2.sid",
            name: "demo2.sid",
            durationMs: 60000,
            songNr: 1,
            sourceId: null,
          },
        ],
        currentIndex: 0,
      };
      localStorage.setItem("c64u_list_preview_limit", "1");
      localStorage.setItem("c64u_playlist:v1:TEST-123", JSON.stringify(payload));
    });

    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await snap(page, testInfo, "play-open");

    await page.getByRole("button", { name: /Add items|Add more items/i }).click();
    const addDialog = page.getByRole("dialog");
    await expectDialogWithinViewport(page, addDialog);
    await snap(page, testInfo, "add-items-dialog");
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "View all" }).click();
    const playlistDialog = page.getByRole("dialog");
    await expectDialogWithinViewport(page, playlistDialog);
    await snap(page, testInfo, "playlist-dialog");
    await page.keyboard.press("Escape");

    await expectNoHorizontalOverflow(page);
  });

  layoutTest("primary pages avoid horizontal overflow @layout", async ({ page }, testInfo) => {
    const pages = [
      { path: "/", label: "home" },
      { path: "/play", label: "play" },
      { path: "/disks", label: "disks" },
      { path: "/config", label: "config" },
      { path: "/settings", label: "settings" },
      { path: "/docs", label: "docs" },
    ];

    for (const entry of pages) {
      await page.goto(entry.path, { waitUntil: "domcontentloaded" });
      await snap(page, testInfo, `page-${entry.label}`);
      await expectNoHorizontalOverflow(page);
    }
  });

  layoutTest("disk dialogs stay within viewport @layout", async ({ page }, testInfo) => {
    const closeDialog = async (dialog: Locator) => {
      const dismissButton = dialog.getByRole("button", { name: /^(Cancel|Close)$/ }).first();
      if (await dismissButton.isVisible().catch(() => false)) {
        await dismissButton.click();
      } else {
        await page.keyboard.press("Escape");
      }
      await expect(dialog).toBeHidden();
    };

    await seedDiskLibrary(page, [
      {
        id: "local:/Extremely/Long/Path/With/Deep/Structure/And-A-Super-Long-Disk-Name-That-Should-Not-Overflow-Device-Width.d64",
        name: "Super-Long-Disk-Name-That-Should-Not-Overflow-Device-Width.d64",
        path: "/Extremely/Long/Path/With/Deep/Structure/And-A-Super-Long-Disk-Name-That-Should-Not-Overflow-Device-Width.d64",
        location: "local",
        group: "Group-With-An-Extra-Long-Name-For-Overflow-Testing",
        importOrder: 1,
      },
    ]);

    await page.goto("/disks", { waitUntil: "domcontentloaded" });
    await snap(page, testInfo, "disks-open");
    await expectNoHorizontalOverflow(page);

    await page.getByRole("button", { name: /Add disks|Add more disks/i }).click();
    const addDialog = page.getByRole("dialog");
    await expectDialogWithinViewport(page, addDialog);
    await snap(page, testInfo, "disks-add-items-dialog");
    await closeDialog(addDialog);

    const row = page.getByTestId("disk-row").first();
    await row.getByRole("button", { name: "Item actions" }).click();
    await page.getByTestId("action-list-item-sheet").getByRole("button", { name: "Set group…" }).click();
    const groupDialog = page.getByRole("dialog");
    await expectDialogWithinViewport(page, groupDialog);
    await snap(page, testInfo, "disk-group-dialog");
    await closeDialog(groupDialog);

    await row.getByRole("button", { name: "Item actions" }).click();
    await page.getByTestId("action-list-item-sheet").getByRole("button", { name: "Rename disk…" }).click();
    const renameDialog = page.getByRole("dialog");
    await expectDialogWithinViewport(page, renameDialog);
    await snap(page, testInfo, "disk-rename-dialog");
    await closeDialog(renameDialog);

    await row.getByRole("button", { name: "Item actions" }).click();
    await page.getByTestId("action-list-item-sheet").getByRole("button", { name: "Remove from collection" }).click();
    const deleteDialog = page.getByRole("dialog");
    await expectDialogWithinViewport(page, deleteDialog);
    await snap(page, testInfo, "disk-delete-dialog");
    await closeDialog(deleteDialog);

    await expectNoHorizontalOverflow(page);
  });

  layoutTest("viewport matrix preserves layout and scrolling @layout", async ({ page }, testInfo) => {
    testInfo.setTimeout(210_000);
    const viewports = [
      { width: 360, height: 640, label: "phone-small" },
      { width: 428, height: 926, label: "phone-large" },
      { width: 800, height: 1280, label: "tablet-portrait" },
      { width: 844, height: 390, label: "phone-landscape" },
    ];

    const seededDisks = [
      {
        id: "local:/Usb0/Overflow/Long-Disk-Name-For-Layout-Matrix-1.d64",
        name: "Long-Disk-Name-For-Layout-Matrix-1.d64",
        path: "/Usb0/Overflow/Long-Disk-Name-For-Layout-Matrix-1.d64",
        location: "local" as const,
        group: "Layout-Matrix-Group",
        importOrder: 1,
      },
      {
        id: "ultimate:/Usb0/Overflow/Long-Disk-Name-For-Layout-Matrix-2.d64",
        name: "Long-Disk-Name-For-Layout-Matrix-2.d64",
        path: "/Usb0/Overflow/Long-Disk-Name-For-Layout-Matrix-2.d64",
        location: "ultimate" as const,
        group: "Layout-Matrix-Group",
        importOrder: 2,
      },
    ];

    const seededPlaylist = [
      {
        source: "ultimate" as const,
        path: "/Usb0/Demos/Layout-Matrix-Long-Track-Name-That-Should-Not-Overflow.sid",
        name: "Layout-Matrix-Long-Track-Name-That-Should-Not-Overflow.sid",
        durationMs: 60000,
      },
    ];

    for (const viewport of viewports) {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await seedDiskLibrary(page, seededDisks);
      await seedPlaylistStorage(page, seededPlaylist);

      await page.goto("/", { waitUntil: "domcontentloaded" });
      await snap(page, testInfo, `matrix-home-${viewport.label}`);
      await expectNoHorizontalOverflow(page);

      await page.goto("/play", { waitUntil: "domcontentloaded" });
      await snap(page, testInfo, `matrix-play-${viewport.label}`);
      await expectNoHorizontalOverflow(page);

      await page.getByRole("button", { name: /Add items|Add more items/i }).click();
      const addDialog = page.getByRole("dialog");
      await expectDialogWithinViewport(page, addDialog);
      await expectVerticalOverflowHandled(addDialog);
      await snap(page, testInfo, `matrix-add-items-${viewport.label}`);
      const scrollArea = addDialog.locator('[data-virtuoso-scroller="true"]');
      if (await scrollArea.count()) {
        const scrollable = await scrollArea.evaluate((node: HTMLElement) => node.scrollHeight > node.clientHeight);
        expect(scrollable).toBeTruthy();
      }
      await page.keyboard.press("Escape");

      const viewAll = page.getByRole("button", { name: "View all" }).first();
      if (await viewAll.isVisible({ timeout: 2000 }).catch(() => false)) {
        await viewAll.click();
        const viewAllDialog = page.getByRole("dialog");
        await expectDialogWithinViewport(page, viewAllDialog);
        await expectVerticalOverflowHandled(viewAllDialog);
        await snap(page, testInfo, `matrix-play-view-all-${viewport.label}`);
        await page.keyboard.press("Escape");
      }

      await page.goto("/disks", { waitUntil: "domcontentloaded" });
      await snap(page, testInfo, `matrix-disks-${viewport.label}`);
      await expectNoHorizontalOverflow(page);

      const diskAddItems = page.getByRole("button", {
        name: /Add disks|Add more disks/i,
      });
      if (await diskAddItems.isVisible({ timeout: 2000 }).catch(() => false)) {
        await diskAddItems.click();
        const diskDialog = page.getByRole("dialog");
        await expectDialogWithinViewport(page, diskDialog);
        await expectVerticalOverflowHandled(diskDialog);
        await snap(page, testInfo, `matrix-disks-add-items-${viewport.label}`);
        await page.keyboard.press("Escape");
      }

      await page.goto("/settings", { waitUntil: "domcontentloaded" });
      await snap(page, testInfo, `matrix-settings-${viewport.label}`);
      await expectNoHorizontalOverflow(page);

      // Settings' collapsible chapter headers are navigation, not dialog triggers, and the
      // Diagnostics chapter's summary line mentions logs. Excluding them keeps this looking for
      // a real Logs dialog trigger.
      const logsButton = page
        .locator("button:not([data-testid^='settings-section-toggle-'])")
        .filter({ hasText: /Logs( and Traces)?/i });
      if (await logsButton.isVisible({ timeout: 2000 }).catch(() => false)) {
        await logsButton.click();
        const logsDialog = page.getByRole("dialog");
        await expectDialogWithinViewport(page, logsDialog);
        await expectVerticalOverflowHandled(logsDialog);
        await snap(page, testInfo, `matrix-logs-${viewport.label}`);
        await page.keyboard.press("Escape");
      }

      await page.goto("/config", { waitUntil: "domcontentloaded" });
      await snap(page, testInfo, `matrix-config-${viewport.label}`);
      await expectNoHorizontalOverflow(page);
    }
  });

  test("AppBar header uses compact top inset only on compact pages @layout", async ({
    page,
  }: { page: Page }, testInfo: TestInfo) => {
    const routes = ["/", "/play", "/disks", "/config", "/settings"];
    for (const route of routes) {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      const header = page.locator("header").first();
      await expect(header).toBeVisible();
      await expect
        .poll(async () => {
          return page.evaluate(() => {
            const currentHeader = document.querySelector("header");
            const profile = document.documentElement.dataset.displayProfile;
            return {
              hasSafeClass: currentHeader?.classList.contains("pt-safe") ?? false,
              profile,
            };
          });
        })
        .toEqual({
          hasSafeClass: false,
          profile: "compact",
        });
      await snap(page, testInfo, `safe-area-${route.replace("/", "root").replace(/\//g, "-")}`);
    }
  });
});
