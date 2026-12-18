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
import { allowWarnings } from "./testArtifacts";
import { disableTraceAssertions } from "./traceUtils";
import { DISPLAY_PROFILE_VIEWPORTS } from "./displayProfileViewports";
import { variant } from "../src/generated/variant";
import { KEY_SELECTED_ATTRIBUTE as SELECTED, enableKeypad, ringFocus } from "./focusRing";
import { TAB_ROUTES } from "../src/lib/navigation/tabRoutes";
import { installAudioFxMock } from "./audioFxMock";
import { PLAYBACK_SESSION_KEY, SHARED_PLAYLIST_STORAGE_KEY } from "../src/pages/playFiles/playFilesUtils";
import { applyOfflineMode, holdDeviceSearch, seedOfflineApp } from "./connectionHelpHarness";

/**
 * The app driven by keys alone, on the smallest screen it supports.
 *
 * Some hardware the app has to run on leads with a physical keypad and a directional
 * pad, with touch present but secondary or awkward to use. On that hardware a control
 * that can only be reached by tapping cannot be reached at all, and the existing
 * keypad tests do not establish this end to end: they prove the focus ring exists and
 * that specific controls respond, but not that a user who never touches the screen can
 * get from the app opening to every primary page.
 *
 * These tests therefore never call click() or tap(). The only input is key presses.
 *
 * They run at the `compact` viewport because the two constraints interact: the smaller
 * the screen, the more the ring has to scroll to bring the next control into view, and
 * a control the ring can select but never scroll on screen is not reachable in any way
 * that matters.
 *
 * Runs on the default appearance style only, and is style-agnostic by construction anyway: reach
 * and scroll depend on box geometry, not colour, and appearanceGeometryInvariance.spec.ts proves
 * switching style changes zero geometry, so this holds for all twelve generated palettes.
 */

/** True when the element is inside the visible viewport, not merely in the DOM. */
const isOnScreen = (target: Locator) =>
  target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return rect.top >= 0 && rect.left >= 0 && rect.bottom <= window.innerHeight && rect.right <= window.innerWidth;
  });

const settle = async (page: Page) => {
  await page.waitForLoadState("domcontentloaded");
  await page.waitForFunction(() => document.documentElement.dataset.displayProfile === "compact");
  await page.waitForTimeout(500);
};

/** The top edge of the keypad guidance bar, which covers whatever lies below it. */
const guidanceBarTop = (page: Page) =>
  page.getByTestId("keypad-guidance-bar").evaluate((element) => element.getBoundingClientRect().top);

/** The layout the edition under test is specified to draw, known without reading what the app rendered. */
const EXPECTED_GUIDANCE_LAYOUT = variant.appId === "c64commander" ? "legend" : "soft-keys";

/**
 * "soft-keys" where the bar draws the key row's picture and no breadcrumb, "legend" where it draws both. The
 * answer comes from the edition; the rendered layout must agree, or the test stops before it checks anything else.
 */
const guidanceLayout = async (page: Page) => {
  const rendered = await page.getByTestId("keypad-guidance-bar").getAttribute("data-layout");
  expect(rendered, `The ${variant.appId} edition draws the ${EXPECTED_GUIDANCE_LAYOUT} guidance bar`).toBe(
    EXPECTED_GUIDANCE_LAYOUT,
  );
  return EXPECTED_GUIDANCE_LAYOUT;
};

/** Every soft key the bar shows names its action whole, and the keys together fit inside the bar. */
const expectSoftKeyLabelsWhole = async (page: Page) => {
  const keys = await page.getByTestId("keypad-guidance-bar").evaluate((bar) => {
    const barRight = bar.getBoundingClientRect().right;
    return Array.from(bar.querySelectorAll<HTMLElement>(".keypad-guidance-key"))
      .filter((key) => key.getClientRects().length > 0)
      .map((key) => {
        const action = key.querySelector<HTMLElement>(".keypad-guidance-action");
        return {
          soft: key.getAttribute("data-soft") ?? "",
          label: action?.textContent ?? "",
          whole: action ? action.scrollWidth <= action.clientWidth + 1 : false,
          inside: key.getBoundingClientRect().right <= barRight + 1,
        };
      });
  });
  expect(keys.length, "The soft-key layout draws at least the left and the OK key").toBeGreaterThanOrEqual(2);
  expect(
    keys.find((key) => key.soft === "center")?.label,
    "The OK key names an action wherever the ring has a selection",
  ).toBeTruthy();
  for (const key of keys) {
    expect(key.whole, `The ${key.soft} key's label "${key.label}" is drawn whole`).toBe(true);
    expect(key.inside, `The ${key.soft} key lies inside the bar`).toBe(true);
  }
};

/** Sheets and menus open with a slide or zoom, so a box measured mid-animation is not where it settles. */
const waitForAnimations = (page: Page) =>
  page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished),
    ),
  );

/** Four Rob Hubbard tunes in the HVSC browse index, enough for "Find a tune" to search and play. */
const seedHubbardBrowseIndex = (page: Page) =>
  page.addInitScript(() => {
    const tunes = ["Commando", "Monty on the Run", "Crazy Comets", "Delta"].map((title) => ({
      virtualPath: `/MUSICIANS/H/Hubbard_Rob/${title.replaceAll(" ", "_")}.sid`,
      fileName: `${title.replaceAll(" ", "_")}.sid`,
      canonicalTitle: title,
      canonicalAuthor: "Rob Hubbard",
      durationSeconds: 120,
      durationsSeconds: [120],
      subsongCount: 1,
      defaultSong: 1,
      metadataStatus: "hydrated",
    }));
    localStorage.setItem(
      "c64u_hvsc_browse_index:v1",
      JSON.stringify({
        schemaVersion: 2,
        updatedAt: "2026-01-01T00:00:00.000Z",
        songs: Object.fromEntries(tunes.map((tune) => [tune.virtualPath, tune])),
        folders: {
          "/": { path: "/", folders: ["/MUSICIANS"], songs: [] },
          "/MUSICIANS": { path: "/MUSICIANS", folders: ["/MUSICIANS/H"], songs: [] },
          "/MUSICIANS/H": { path: "/MUSICIANS/H", folders: ["/MUSICIANS/H/Hubbard_Rob"], songs: [] },
          "/MUSICIANS/H/Hubbard_Rob": {
            path: "/MUSICIANS/H/Hubbard_Rob",
            folders: [],
            songs: tunes.map((tune) => tune.virtualPath),
          },
        },
      }),
    );
  });

test.describe("Keypad-only navigation on the smallest screen", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Navigation-only coverage; trace assertions disabled.");
    server = await createMockC64Server({});
    await seedUiMocks(page, server.baseUrl);
    await enableKeypad(page);
    await page.addInitScript(() => {
      localStorage.setItem("c64u_display_profile_override", "compact");
    });
    await page.setViewportSize(DISPLAY_PROFILE_VIEWPORTS.compact.viewport);
  });

  test.afterEach(async () => {
    await server.close();
  });

  test("SPM-ED-03 SID Player digit keys open the three visible tabs and leave the rest alone", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("c64u_startup_mode", "sid-player"));
    await page.goto("/play");
    await settle(page);

    await page.keyboard.press("2");
    await expect(page).toHaveURL(/\/settings$/);
    await page.keyboard.press("3");
    await expect(page).toHaveURL(/\/docs$/);
    await page.keyboard.press("5");
    await expect(page).toHaveURL(/\/docs$/);
    await page.keyboard.press("1");
    await expect(page).toHaveURL(/\/play$/);
    for (const key of ["8", "9", "0"]) {
      await page.keyboard.press(key);
      await expect(page).toHaveURL(/\/play$/);
    }
  });

  test("SPM-ED-03 SID Player can be entered and left by keypad only", async ({ page }) => {
    await page.goto("/settings");
    await settle(page);
    const section = page.getByTestId("settings-section-app-mode");
    expect(await ringFocus(page, section)).toBe(true);
    await page.keyboard.press("Enter");
    expect(await ringFocus(page, page.getByTestId("device-less-choice-sid-player"))).toBe(true);
    await page.keyboard.press("Enter");
    expect(await ringFocus(page, page.getByTestId("mode-dialog-enter-confirm"))).toBe(true);
    await page.keyboard.press("Enter");

    await expect(page).toHaveURL(/\/play$/);
    await expect(page.getByTestId("tab-home")).toHaveCount(0);
    await expect(page.getByTestId("mode-dialog-enter")).toHaveCount(0);

    await page.keyboard.press("2");
    await expect(page).toHaveURL(/\/settings$/);
    expect(await ringFocus(page, page.getByTestId("device-less-choice-full-app"))).toBe(true);
    await page.keyboard.press("Enter");
    expect(await ringFocus(page, page.getByTestId("mode-dialog-leave-full-app"))).toBe(true);
    await page.keyboard.press("Enter");

    await expect(page.getByTestId("tab-home")).toBeVisible();
  });

  test("Lighting exposes both Case Light and Keyboard Light after opening by keypad @layout", async ({ page }) => {
    await page.goto("/");
    await settle(page);
    const lighting = page.getByTestId("home-lighting-group");
    expect(await ringFocus(page, lighting)).toBe(true);
    await page.keyboard.press("Enter");
    await expect(lighting).toHaveAttribute("data-open", "true");
    await page.waitForTimeout(400);
    // Opening a card is enough to freeze an animation-time scan. Do not force a new scan or
    // use DOM focus: that would repair the stale order before the test can observe it.
    expect(await ringFocus(page, page.getByTestId("home-led-summary"))).toBe(true);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("home-led-mode")).toHaveAttribute(SELECTED, "true");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("home-led-summary")).toHaveAttribute(SELECTED, "true");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("home-keyboard-lighting-summary")).toHaveAttribute(SELECTED, "true");
    expect(await isOnScreen(page.getByTestId("home-keyboard-lighting-mode"))).toBe(true);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("home-keyboard-lighting-mode")).toHaveAttribute(SELECTED, "true");
    await page.keyboard.press("Escape");
    await page.keyboard.press("ArrowUp");
    await expect(page.getByTestId("home-led-summary")).toHaveAttribute(SELECTED, "true");
  });

  test("every enabled control in both lighting groups is selected and visible using only keys @layout", async ({
    page,
  }) => {
    await page.goto("/");
    await settle(page);
    expect(await ringFocus(page, page.getByTestId("home-lighting-group"))).toBe(true);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("home-lighting-group")).toHaveAttribute("data-open", "true");
    for (const prefix of ["home-led", "home-keyboard-lighting"]) {
      const group = page.getByTestId(`${prefix}-summary`);
      expect(await ringFocus(page, group)).toBe(true);
      // Inventory the rendered controls independently of the app's discovery engine. A missing
      // registration must fail here instead of being absent from both the expected and actual sets.
      const inventory = await group.evaluateHandle((element) =>
        Array.from(
          element.querySelectorAll<HTMLElement>("button,input:not([type=hidden]),select,textarea,[role=slider]"),
        )
          .filter((control) => !control.matches(":disabled,[aria-disabled=true]"))
          .filter((control) => !control.closest("[data-key-nav-skip]"))
          .filter((control) => control.getBoundingClientRect().height > 0),
      );
      const count = await inventory.evaluate((controls) => controls.length);
      expect(count).toBeGreaterThan(0);
      await page.keyboard.press("Enter");
      const reached = new Set<number>();
      for (let step = 0; step <= count; step++) {
        const index = await inventory.evaluate((controls) =>
          controls.indexOf(document.querySelector('[data-key-selected="true"]') as HTMLElement),
        );
        expect(index, `${prefix}: the ring must select an inventoried control`).toBeGreaterThanOrEqual(0);
        if (reached.has(index)) break;
        reached.add(index);
        expect(await isOnScreen(page.locator(`[${SELECTED}="true"]`))).toBe(true);
        await page.keyboard.press("ArrowDown");
      }
      expect(reached.size, `${prefix}: every enabled rendered control must be reachable`).toBe(count);
      await inventory.dispose();
      await page.keyboard.press("Escape");
    }
  });

  test("the Spectrum card's Bars and Wave buttons are reached and switched by keys alone @layout", async ({ page }) => {
    await installAudioFxMock(page);
    await page.goto("/play");
    await settle(page);
    const card = page.getByTestId("play-section-spectrum");
    await expect(card).toBeVisible();
    expect(await ringFocus(page, card)).toBe(true);
    if ((await card.getAttribute("data-open")) !== "true") await page.keyboard.press("Enter");
    await expect(card).toHaveAttribute("data-open", "true");
    const bars = page.getByTestId("spectrum-view-bars");
    const wave = page.getByTestId("spectrum-view-wave");
    await expect(bars).toBeVisible();

    expect(await ringFocus(page, bars)).toBe(true);
    expect(await isOnScreen(bars)).toBe(true);
    await page.keyboard.press("ArrowRight");
    await expect(wave).toHaveAttribute(SELECTED, "true");
    expect(await isOnScreen(wave)).toBe(true);
    await page.keyboard.press("Enter");
    await expect(wave).toHaveAttribute("aria-pressed", "true");
    await expect(bars).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("spectrum-canvas")).toHaveAttribute(
      "aria-label",
      "Audio channel meters, with the waveform of the sound below",
    );
    await page.keyboard.press("ArrowLeft");
    await expect(bars).toHaveAttribute(SELECTED, "true");
    await page.keyboard.press("Enter");
    await expect(bars).toHaveAttribute("aria-pressed", "true");
    await expect(wave).toHaveAttribute("aria-pressed", "false");
  });

  test("every primary page is reachable using only the keypad @layout", async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);

    // The first key press is what arms the ring; before it there is no highlight at
    // all, which is the documented "Prime Directive" behaviour.
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.locator(`[${SELECTED}="true"]`).count()).toBeGreaterThan(0);

    for (const route of TAB_ROUTES) {
      const tabId = `tab-${route.label.toLowerCase()}`;
      const tab = page.getByTestId(tabId);

      const reached = await ringFocus(page, tab);
      expect(reached, `The focus ring could not reach the ${route.label} tab using key presses alone`).toBe(true);

      expect(
        await isOnScreen(tab),
        `The ${route.label} tab carries the focus ring but is not on screen, so a keypad user cannot see where they are`,
      ).toBe(true);

      await page.keyboard.press("Enter");
      await expect
        .poll(() => page.evaluate(() => window.location.pathname), {
          message: `Enter on the ${route.label} tab did not navigate`,
          timeout: 15_000,
        })
        .toBe(route.path);
      await page.waitForTimeout(400);
    }
  });

  test("the focus ring keeps its target on screen while walking a page @layout", async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await settle(page);

    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.locator(`[${SELECTED}="true"]`).count()).toBeGreaterThan(0);

    // Walk a long page and check the ring never selects something it has not also
    // scrolled into view. On a 426px-tall viewport this is the difference between a
    // usable page and one where the selection disappears under the tab bar.
    const offScreen: string[] = [];
    for (let step = 0; step < 40; step += 1) {
      const info = await page.evaluate(() => {
        const selected = document.querySelector('[data-key-selected="true"]');
        if (!selected) return null;
        const rect = selected.getBoundingClientRect();
        const label = (selected.getAttribute("data-testid") ?? selected.textContent ?? "").trim().slice(0, 40);
        return {
          label,
          top: rect.top,
          bottom: rect.bottom,
          height: rect.height,
          viewportHeight: window.innerHeight,
        };
      });

      if (info && info.height > 0) {
        // Fully above the fold or fully below it means the user cannot see the ring.
        if (info.bottom <= 0 || info.top >= info.viewportHeight) {
          offScreen.push(`${info.label} (top ${Math.round(info.top)}, bottom ${Math.round(info.bottom)})`);
        }
      }

      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(120);
    }

    expect(offScreen, `The focus ring selected controls that were off screen:\n  ${offScreen.join("\n  ")}`).toEqual(
      [],
    );
  });

  /*
   * A bottom sheet stood on the bottom of the viewport while the keypad guidance bar covered its
   * last 32 px. On a 427 px screen that hid the last line of the empty Liked tunes text, which no
   * key could reveal because the sheet's only stop is Close, and half of the selected Recent row.
   */
  test("a bottom sheet keeps its text above the keypad guidance bar @layout", async ({ page }) => {
    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");

    const opener = page.locator('[data-slot-active="true"]').getByTestId("sid-radio-liked-tunes-open");
    expect(await ringFocus(page, opener), "the ring could not reach Liked tunes").toBe(true);
    await page.keyboard.press("Enter");
    const sheet = page.getByTestId("liked-tunes-sheet");
    await expect(sheet).toBeVisible();
    await expect(page.getByTestId("keypad-guidance-bar")).toHaveAttribute("data-visible", "true");
    await waitForAnimations(page);

    const barTop = await guidanceBarTop(page);
    const sheetBottom = await sheet.evaluate((element) => element.getBoundingClientRect().bottom);
    const textBottom = await sheet
      .getByTestId("liked-tunes")
      .evaluate((element) => element.getBoundingClientRect().bottom);
    expect(sheetBottom, "the sheet runs under the guidance bar").toBeLessThanOrEqual(barTop + 0.5);
    expect(textBottom, "the empty Liked tunes text is under the guidance bar").toBeLessThanOrEqual(barTop + 0.5);
  });

  /*
   * The guidance bar's height is reserved at the bottom of `.page-stack`. Docs laid its cards out
   * without one, so its last card could not scroll clear of the bar and stayed 18 px under it.
   */
  test("every page's selected stop scrolls clear of the guidance bar @layout", async ({ page }) => {
    test.setTimeout(240_000);
    const covered: string[] = [];
    for (const route of TAB_ROUTES) {
      await page.goto(route.path, { waitUntil: "domcontentloaded" });
      await settle(page);
      await page.keyboard.press("ArrowDown");
      await expect(page.getByTestId("keypad-guidance-bar")).toHaveAttribute("data-visible", "true");
      const seen = new Set<string>();
      for (let step = 0; step < 45; step += 1) {
        await page.waitForTimeout(150);
        const stop = await page.evaluate(() => {
          const selected = document.querySelector('[data-key-selected="true"]');
          const scroller = selected?.closest('[data-page-scroll-container="true"]');
          const bar = document.querySelector('[data-testid="keypad-guidance-bar"]');
          if (!selected || !scroller || !bar) return null;
          const rect = selected.getBoundingClientRect();
          const barTop = bar.getBoundingClientRect().top;
          const marginTop = Number.parseFloat(getComputedStyle(selected).scrollMarginTop) || 0;
          const fits = rect.height + marginTop <= barTop - scroller.getBoundingClientRect().top;
          return {
            id: selected.getAttribute("data-testid") ?? selected.textContent?.trim().slice(0, 40) ?? "",
            bottom: rect.bottom,
            barTop,
            fits,
          };
        });
        if (stop && stop.fits && !seen.has(stop.id)) {
          seen.add(stop.id);
          if (stop.bottom > stop.barTop + 0.5) {
            covered.push(
              `${route.path} ${stop.id}: bottom ${Math.round(stop.bottom)} > bar ${Math.round(stop.barTop)}`,
            );
          }
        }
        await page.keyboard.press("ArrowDown");
      }
    }
    expect(covered, `Selected stops left under the guidance bar:\n  ${covered.join("\n  ")}`).toEqual([]);
  });

  test("the last Recent row selected by keypad is clear of the guidance bar @layout", async ({ page }) => {
    await page.addInitScript(() => {
      const entries = Array.from({ length: 12 }, (_, index) => ({
        virtualPath: `/Usb0/Disks/Recent-Disk-${index + 1}.d64`,
        title: `Recent-Disk-${index + 1}.d64`,
        author: null,
        folder: "/Usb0/Disks",
        category: "disk",
        source: "ultimate",
        playedAt: 1_760_000_000_000 - index * 60_000,
      }));
      localStorage.setItem("c64u_recently_played:v2", JSON.stringify(entries));
    });
    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");

    const opener = page.locator('[data-slot-active="true"]').getByTestId("hvsc-search-open");
    expect(await ringFocus(page, opener), "the ring could not reach Find a tune").toBe(true);
    await page.keyboard.press("Enter");
    const sheet = page.getByTestId("hvsc-search-sheet");
    const rows = sheet.getByTestId("recently-played-other-row");
    await expect(rows).toHaveCount(12);
    await expect(page.getByTestId("keypad-guidance-bar")).toHaveAttribute("data-visible", "true");
    await waitForAnimations(page);

    const last = rows.last();
    for (let step = 0; step < 40; step += 1) {
      if (await last.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(60);
    }
    expect(
      await last.evaluate((element) => element === document.activeElement),
      "Down never reached the last row",
    ).toBe(true);
    await page.waitForTimeout(300);

    const barTop = await guidanceBarTop(page);
    const rowBottom = await last.evaluate((element) => element.getBoundingClientRect().bottom);
    expect(rowBottom, "the selected row is partly under the guidance bar").toBeLessThanOrEqual(barTop + 0.5);
  });

  test("the keypad reaches Play all in Find a tune from the search box and activates it with OK @layout", async ({
    page,
  }) => {
    await seedHubbardBrowseIndex(page);
    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");

    const opener = page.locator('[data-slot-active="true"]').getByTestId("hvsc-search-open");
    expect(await ringFocus(page, opener), "the ring could not reach Find a tune").toBe(true);
    await page.keyboard.press("Enter");
    const sheet = page.getByTestId("hvsc-search-sheet");
    await expect(sheet).toBeVisible();
    await waitForAnimations(page);

    await sheet.getByTestId("hvsc-search-input").fill("hubbard");
    const playAll = sheet.getByTestId("hvsc-search-play-all");
    await expect(playAll).toHaveText("Play all 4");
    expect(await playAll.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);

    await expect(sheet.getByTestId("hvsc-search-input")).toHaveAttribute(SELECTED, "true");
    await page.keyboard.press("ArrowDown");
    await expect(playAll).toHaveAttribute(SELECTED, "true");
    expect(await isOnScreen(playAll), "Play all is selected but not on screen").toBe(true);

    await page.keyboard.press("Enter");
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("playlist-item")).toHaveCount(4);
  });

  test("the keypad reaches Share from the About this tune toggle with Right, on the same line at 320 px @layout", async ({
    page,
  }) => {
    await page.addInitScript(
      ({ playlistKey, sessionKey }) => {
        const items = [
          { source: "hvsc", path: "/MUSICIANS/B/Barlow_Kit/Blue Screen Waltz 2.sid", name: "Blue Screen Waltz 2.sid" },
        ].map((item) => ({ ...item, durationMs: 120_000, songNr: 1 }));
        const payload = JSON.stringify({ items, currentIndex: 0 });
        localStorage.setItem(playlistKey, payload);
        localStorage.setItem("c64u_playlist:v1:default", payload);
        sessionStorage.setItem(
          sessionKey,
          JSON.stringify({
            playlistKey,
            currentItemId: null,
            currentItemLabel: items[0].name,
            currentIndex: 0,
            isPlaying: false,
            isPaused: false,
            elapsedMs: 0,
            playedMs: 0,
            durationMs: 120_000,
            autoAdvanceDueAtMs: null,
            shuffleEnabled: false,
            repeatEnabled: false,
            randomSeed: 1,
            updatedAt: new Date().toISOString(),
          }),
        );
        (window as unknown as { __shared: unknown[] }).__shared = [];
        Object.defineProperty(navigator, "share", {
          configurable: true,
          value: (data: unknown) => {
            (window as unknown as { __shared: unknown[] }).__shared.push(data);
            return Promise.resolve();
          },
        });
      },
      { playlistKey: SHARED_PLAYLIST_STORAGE_KEY, sessionKey: PLAYBACK_SESSION_KEY },
    );
    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await settle(page);

    const toggle = page.getByTestId("tune-details-toggle");
    const share = page.getByTestId("tune-share");
    await expect(share).toBeVisible();
    await expect(share).toHaveAccessibleName(/^Share /);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    const [toggleBox, shareBox] = await Promise.all([toggle.boundingBox(), share.boundingBox()]);
    if (!toggleBox || !shareBox) throw new Error("The toggle or Share has no box");
    expect(shareBox.height, "Share target height").toBeGreaterThanOrEqual(44);
    expect(shareBox.width, "Share target width").toBeGreaterThanOrEqual(44);
    expect(shareBox.x, "Share starts after the toggle ends").toBeGreaterThanOrEqual(toggleBox.x + toggleBox.width);
    expect(Math.abs(shareBox.y - toggleBox.y), "Share and the toggle share one line").toBeLessThanOrEqual(1);
    expect(shareBox.x + shareBox.width, "Share ends inside the 320 px viewport").toBeLessThanOrEqual(320);
    const fontPx = await share.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    expect(fontPx, "Share text size").toBeGreaterThanOrEqual(14);

    expect(await ringFocus(page, toggle), "the ring could not reach the About this tune toggle").toBe(true);
    await page.keyboard.press("ArrowRight");
    await expect(share).toHaveAttribute(SELECTED, "true");
    expect(await isOnScreen(share), "Share is selected but not on screen").toBe(true);
    await page.keyboard.press("ArrowLeft");
    await expect(toggle).toHaveAttribute(SELECTED, "true");
    await page.keyboard.press("ArrowRight");

    await page.keyboard.press("Enter");
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared.length))
      .toBe(1);
    const [shared] = await page.evaluate(() => (window as unknown as { __shared: Record<string, string>[] }).__shared);
    expect(shared.url).toBe("https://deepsid.chordian.net/?file=/MUSICIANS/B/Barlow_Kit/Blue%20Screen%20Waltz%202.sid");
    expect(shared.title).toBe("Blue Screen Waltz 2");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  /*
   * A playlist row's menu lists eleven detail rows above its actions. They were disabled menu items,
   * which a menu's arrow keys skip, so a keypad opened the menu on its first action with the details
   * scrolled above it and no key that could bring them back.
   */
  test("a playlist row's item sheet lets the keypad read every detail and reach every action, and Back returns to ⋮ @layout", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const items = Array.from({ length: 3 }, (_, index) => ({
        source: "ultimate",
        path: `/Usb0/Demos/MUSICIANS/Long_Directory_Name_For_Detail_Rows/Keypad_Menu_Tune_${index + 1}.sid`,
        name: `Keypad_Menu_Tune_${index + 1}.sid`,
        durationMs: 214_000,
        songNr: 1,
        sourceId: null,
      }));
      localStorage.setItem("c64u_playlist:v1:TEST-123", JSON.stringify({ items, currentIndex: 0 }));
    });
    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");

    const trigger = page.locator('[data-slot-active="true"]').getByRole("button", { name: "Item actions" }).first();
    await expect(trigger).toBeAttached({ timeout: 15_000 });
    expect(await ringFocus(page, trigger), "the ring could not reach the row's menu button").toBe(true);
    // Near the top of the screen, where the dropdown this sheet replaced had the least room.
    await trigger.evaluate((element) => element.scrollIntoView({ block: "start" }));
    await page.keyboard.press("Enter");
    const sheet = page.getByTestId("action-list-item-sheet");
    await expect(sheet).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await waitForAnimations(page);
    const sheetBottom = await sheet.evaluate((element) => element.getBoundingClientRect().bottom);
    expect(sheetBottom, "the sheet runs under the guidance bar").toBeLessThanOrEqual(
      (await guidanceBarTop(page)) + 0.5,
    );

    const clipped = await sheet
      .locator("dd[data-detail-label], button")
      .evaluateAll((elements) =>
        elements
          .filter((element) => element.scrollWidth > element.clientWidth + 1)
          .map(
            (element) =>
              `${(element.textContent ?? "").trim().slice(0, 40)} (${element.scrollWidth} > ${element.clientWidth})`,
          ),
      );
    expect(clipped, "details or actions whose text runs past the sheet's edge").toEqual([]);

    // Walk the whole sheet both ways, as a reader looking for the details would, and note every detail
    // and action that was wholly inside the sheet's visible body at some step.
    const seen = new Set<string>();
    const record = async () => {
      const visible = await sheet.evaluate((root) => {
        const body = root.querySelector(".overflow-y-auto")!.getBoundingClientRect();
        const bottom = Math.min(body.bottom, window.innerHeight);
        return Array.from(root.querySelectorAll<HTMLElement>("dd[data-detail-label], button"))
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return rect.height > 0 && rect.top >= body.top - 0.5 && rect.bottom <= bottom + 0.5;
          })
          .map((element) => element.getAttribute("data-detail-label") ?? (element.textContent ?? "").trim());
      });
      visible.forEach((label) => seen.add(label));
    };
    for (const key of ["ArrowDown", "ArrowUp"]) {
      for (let step = 0; step < 20; step += 1) {
        await record();
        await page.keyboard.press(key);
        await page.waitForTimeout(60);
      }
    }
    const expected = [
      "Type",
      "Duration",
      "Path",
      "Status",
      "Size",
      "Date",
      "Attached",
      "Origin",
      "Candidates",
      "Overrides",
      "Play",
      "Review playback config",
      "Attach local .cfg",
      "Attach C64U .cfg",
    ];
    expect(
      expected.filter((label) => !seen.has(label)),
      "details or actions the keypad never brought wholly on screen",
    ).toEqual([]);

    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute(SELECTED, "true");
  });

  /*
   * Reordering the playlist from a row's menu, with no pointer: Move down twice walks the first tune
   * to the end, the ring stays on that tune's ⋮ and the tune stays on screen, and the order is still
   * there after the page is loaded again.
   */
  test("a playlist row's Move down, pressed twice from the keypad, reorders the playlist and the order survives a reload @layout", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (sessionStorage.getItem("playlist-seeded")) return;
      sessionStorage.setItem("playlist-seeded", "1");
      const items = Array.from({ length: 3 }, (_, index) => ({
        source: "ultimate",
        path: `/Usb0/Demos/Reorder_Tune_${index + 1}.sid`,
        name: `Reorder_Tune_${index + 1}.sid`,
        durationMs: 214_000,
        songNr: 1,
        sourceId: null,
      }));
      localStorage.setItem("c64u_playlist:v1:TEST-123", JSON.stringify({ items, currentIndex: 0 }));
    });
    const rowTitles = () =>
      page
        .locator('[data-slot-active="true"]')
        .locator('[data-testid="playlist-item"] [data-row-title="true"]')
        .evaluateAll((titles) => titles.map((title) => (title.textContent ?? "").trim()));
    const expectOrder = (order: number[]) =>
      expect.poll(async () => (await rowTitles()).map((title) => title.match(/\d+/)?.[0])).toEqual(order.map(String));

    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");
    const firstRowTrigger = () =>
      page
        .locator('[data-slot-active="true"]')
        .locator('[data-testid="playlist-item"]')
        .first()
        .getByRole("button", { name: "Item actions" });
    await expect(firstRowTrigger()).toBeAttached({ timeout: 15_000 });
    await expectOrder([1, 2, 3]);
    expect(await ringFocus(page, firstRowTrigger()), "the ring could not reach the first row's menu button").toBe(true);

    const moveDownFromTheKeypad = async () => {
      await page.keyboard.press("Enter");
      const sheet = page.getByTestId("action-list-item-sheet");
      await expect(sheet).toBeVisible();
      await waitForAnimations(page);
      const moveDown = sheet.getByRole("button", { name: "Move down" });
      for (let step = 0; step < 8 && !(await moveDown.evaluate((el) => el === document.activeElement)); step += 1) {
        await page.keyboard.press("ArrowDown");
      }
      await expect(moveDown).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(sheet).toBeHidden();
    };

    await moveDownFromTheKeypad();
    await expectOrder([2, 1, 3]);

    const movedRow = () =>
      page
        .locator('[data-slot-active="true"]')
        .locator('[data-testid="playlist-item"]', { hasText: "Reorder Tune 1" })
        .getByRole("button", { name: "Item actions" });
    await expect(movedRow()).toHaveAttribute(SELECTED, "true");
    await expect.poll(() => isOnScreen(movedRow())).toBe(true);

    await moveDownFromTheKeypad();
    await expectOrder([2, 3, 1]);
    await expect(movedRow()).toHaveAttribute(SELECTED, "true");
    await expect.poll(() => isOnScreen(movedRow())).toBe(true);

    await page.reload({ waitUntil: "domcontentloaded" });
    await settle(page);
    await expectOrder([2, 3, 1]);
  });

  test("a playlist row's menu offers Share after Move down for an archive tune only, and OK on it shares the encoded link @layout", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const items = [
        { source: "ultimate", path: "/Usb0/Demos/Share_Plain.sid", name: "Share_Plain.sid", sourceId: null },
        { source: "hvsc", path: "/MUSICIANS/B/Barlow_Kit/Blue Screen Waltz 2.sid", name: "Blue Screen Waltz 2.sid" },
      ].map((item) => ({ ...item, durationMs: 120_000, songNr: 1 }));
      localStorage.setItem("c64u_playlist:v1:TEST-123", JSON.stringify({ items, currentIndex: 0 }));
      (window as unknown as { __shared: unknown[] }).__shared = [];
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: (data: unknown) => {
          (window as unknown as { __shared: unknown[] }).__shared.push(data);
          return Promise.resolve();
        },
      });
    });
    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");

    const rowTrigger = (text: string) =>
      page
        .locator('[data-slot-active="true"]')
        .locator('[data-testid="playlist-item"]', { hasText: text })
        .getByRole("button", { name: "Item actions" });
    const sheet = page.getByTestId("action-list-item-sheet");
    const shareButton = sheet.getByRole("button", { name: "Share", exact: true });

    await expect(rowTrigger("Share Plain")).toBeAttached({ timeout: 15_000 });
    expect(await ringFocus(page, rowTrigger("Share Plain")), "the ring could not reach the first row").toBe(true);
    await page.keyboard.press("Enter");
    await expect(sheet).toBeVisible();
    await waitForAnimations(page);
    await expect(sheet.getByRole("button", { name: "Move down" })).toBeVisible();
    await expect(shareButton, "a file on the Ultimate has no public link").toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();

    expect(await ringFocus(page, rowTrigger("Blue Screen")), "the ring could not reach the archive row").toBe(true);
    await page.keyboard.press("Enter");
    await expect(sheet).toBeVisible();
    await waitForAnimations(page);
    await expect(shareButton).toBeVisible();
    const [moveDownBox, shareBox] = await Promise.all([
      sheet.getByRole("button", { name: "Move down" }).boundingBox(),
      shareButton.boundingBox(),
    ]);
    expect(shareBox!.y, "Share follows Move down").toBeGreaterThan(moveDownBox!.y);
    expect(shareBox!.height, "Share target height").toBeGreaterThanOrEqual(44);
    for (let step = 0; step < 8 && !(await shareButton.evaluate((el) => el === document.activeElement)); step += 1) {
      await page.keyboard.press("ArrowDown");
    }
    await expect(shareButton).toBeFocused();
    expect(await isOnScreen(shareButton), "Share is focused but not on screen").toBe(true);

    await page.keyboard.press("Enter");
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared.length))
      .toBe(1);
    const [shared] = await page.evaluate(() => (window as unknown as { __shared: Record<string, string>[] }).__shared);
    expect(shared.url).toBe("https://deepsid.chordian.net/?file=/MUSICIANS/B/Barlow_Kit/Blue%20Screen%20Waltz%202.sid");
    expect(shared.title).toBe("Blue Screen Waltz 2");
    await expect(sheet).toBeHidden();
  });

  test("a selected card's top edge is never left under the app bar @layout", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await settle(page);

    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.locator(`[${SELECTED}="true"]`).count()).toBeGreaterThan(0);

    // Only the step that selects a card is checked. Down on the page's last card scrolls on to the
    // text below it while the selection stays put, which moves that card up on purpose.
    const underAppBar: string[] = [];
    let previousLabel: string | null = null;
    for (let step = 0; step < 14; step += 1) {
      const info = await page.evaluate(() => {
        const selected = document.querySelector('[data-key-selected="true"]');
        const shell = selected?.closest(".page-shell");
        const appBar =
          shell?.closest("[data-route-index]")?.querySelector("header") ?? document.querySelector("header");
        if (!selected || !shell || !appBar) return null;
        return {
          label: selected.getAttribute("data-testid") ?? selected.tagName,
          top: selected.getBoundingClientRect().top,
          appBarBottom: appBar.getBoundingClientRect().bottom,
        };
      });
      const newlySelected = info !== null && info.label !== previousLabel;
      previousLabel = info?.label ?? null;
      if (info && newlySelected && info.top < info.appBarBottom) {
        underAppBar.push(`${info.label} (top ${Math.round(info.top)}, app bar ends ${Math.round(info.appBarBottom)})`);
      }
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(150);
    }

    expect(underAppBar, `Selected cards whose top edge was under the app bar:\n  ${underAppBar.join("\n  ")}`).toEqual(
      [],
    );
  });

  test("Remote Input's keypad menu opens on its first item, and every item is on screen and big enough @layout", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.locator(`[${SELECTED}="true"]`).count()).toBeGreaterThan(0);

    const openRemoteInput = page
      .locator('[data-slot-active="true"]')
      .getByTestId("home-machine-inline-openRemoteInput");
    expect(await ringFocus(page, openRemoteInput), "The ring could not reach Remote Input on Home").toBe(true);
    await page.keyboard.press("Enter");
    const sheet = page.getByTestId("remote-input-sheet");
    await expect(sheet).toBeVisible();

    await page.keyboard.press("F2");
    const menu = page.getByTestId("remote-input-controls-menu");
    await expect(menu).toBeVisible();
    const items = menu.locator('[data-testid^="remote-input-menu-"]');
    const count = await items.count();
    expect(count).toBeGreaterThanOrEqual(4);
    await expect(items.first()).toBeFocused();
    // The menu zooms in from 95%, so a box measured before that settles reads as low as 41.8 px.
    await waitForAnimations(page);
    const bar = page.getByTestId("keypad-guidance-bar");
    await expect(bar).toHaveAttribute("data-visible", "true");
    // In the legend layout the OK cap stands alone in this menu, since the word "Select" cut entry names off.
    // The soft-key layout has no breadcrumb to cut and keeps the word beside the key picture.
    await expect(bar.getByTestId("keypad-guidance-center")).toBeVisible();
    const okWord = (await guidanceLayout(page)) === "soft-keys" ? "Select" : "";
    await expect(bar.getByTestId("keypad-guidance-center").locator(".keypad-guidance-action")).toHaveText(okWord);

    const problems: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const item = items.nth(index);
      await expect(item).toBeFocused();
      const measured = await item.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          label: element.textContent?.trim() ?? "",
          width: rect.width,
          height: rect.height,
          onScreen:
            rect.top >= 0 && rect.left >= 0 && rect.bottom <= window.innerHeight && rect.right <= window.innerWidth,
          fontPx: Number.parseFloat(window.getComputedStyle(element).fontSize),
        };
      });
      await expect(
        page.getByTestId("keypad-guidance-breadcrumb"),
        "The guidance bar names the selected entry",
      ).toHaveText(measured.label);
      if (
        !(await page
          .locator(".keypad-guidance-breadcrumb-text")
          .evaluate((text) => text.scrollWidth <= text.clientWidth + 1))
      ) {
        problems.push(`${measured.label}: cut off in the guidance bar`);
      }
      if (measured.width < 44 || measured.height < 44) {
        problems.push(`${measured.label}: ${Math.round(measured.width)}x${Math.round(measured.height)}`);
      }
      if (!measured.onScreen) problems.push(`${measured.label}: selected but not on screen`);
      if (measured.fontPx < 14) problems.push(`${measured.label}: ${measured.fontPx}px text`);
      if (index < count - 1) await page.keyboard.press("ArrowDown");
    }
    expect(problems, `Keypad menu items that fail the keypad and size rules:\n  ${problems.join("\n  ")}`).toEqual([]);

    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(sheet).toBeFocused();
  });

  test("closing Remote Input returns the selection to the Home control that opened it @layout", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.locator(`[${SELECTED}="true"]`).count()).toBeGreaterThan(0);

    const openRemoteInput = page
      .locator('[data-slot-active="true"]')
      .getByTestId("home-machine-inline-openRemoteInput");
    expect(await ringFocus(page, openRemoteInput), "The ring could not reach Remote Input on Home").toBe(true);
    await page.keyboard.press("Enter");
    const sheet = page.getByTestId("remote-input-sheet");
    await expect(sheet).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(openRemoteInput).toHaveAttribute(SELECTED, "true");
  });

  test("closing Remote Input from its keypad menu returns the selection to the Home control that opened it @layout", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.locator(`[${SELECTED}="true"]`).count()).toBeGreaterThan(0);

    const openRemoteInput = page
      .locator('[data-slot-active="true"]')
      .getByTestId("home-machine-inline-openRemoteInput");
    expect(await ringFocus(page, openRemoteInput), "The ring could not reach Remote Input on Home").toBe(true);
    await page.keyboard.press("Enter");
    const sheet = page.getByTestId("remote-input-sheet");
    await expect(sheet).toBeVisible();

    await page.keyboard.press("F2");
    const close = page.getByTestId("remote-input-controls-menu").getByTestId("remote-input-menu-close");
    await expect(close).toBeVisible();
    for (
      let step = 0;
      step < 10 && !(await close.evaluate((element) => element === document.activeElement));
      step += 1
    ) {
      await page.keyboard.press("ArrowDown");
    }
    await expect(close).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(sheet).toBeHidden();
    await expect(openRemoteInput).toHaveAttribute(SELECTED, "true");
  });

  test("closing a dialog by Back returns the selection to its opener, not to the tab bar @layout", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.locator(`[${SELECTED}="true"]`).count()).toBeGreaterThan(0);

    const openers = [
      { opener: page.getByTestId("unified-health-badge"), dialog: page.getByTestId("diagnostics-sheet") },
      {
        opener: page.locator('[data-slot-active="true"]').getByTestId("home-save-ram"),
        dialog: page.getByTestId("save-ram-dialog"),
      },
    ];
    for (const { opener, dialog } of openers) {
      expect(await ringFocus(page, opener), "The ring could not reach the opener").toBe(true);
      await page.keyboard.press("Enter");
      await expect(dialog).toBeVisible();
      await waitForAnimations(page);
      // On the keypad handset the first scan after the dialog has gone still sees the page hidden and
      // only the tab bar; desktop Chromium unhides the page first. This hides the page for that scan.
      await page.evaluate(() => {
        const slot = document.querySelector<HTMLElement>('[data-slot-active="true"]');
        const observer = new MutationObserver(() => {
          if (document.querySelector('[role="dialog"]')) return;
          observer.disconnect();
          slot?.setAttribute("aria-hidden", "true");
          setTimeout(() => slot?.removeAttribute("aria-hidden"), 300);
        });
        observer.observe(document.body, { childList: true, subtree: true });
      });
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await page.waitForTimeout(800);
      await expect(opener).toHaveAttribute(SELECTED, "true");
    }
  });

  test("a page jump by number key lands on the new page's first own stop, not on the app bar @layout", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.locator(`[${SELECTED}="true"]`).count()).toBeGreaterThan(0);

    for (const digit of ["2", "6", "1"]) {
      await page.keyboard.press(digit);
      await page.waitForTimeout(600);
      const selected = await page.evaluate(() => {
        const element = document.querySelector('[data-key-selected="true"]');
        return {
          id: element?.getAttribute("data-testid") ?? "",
          inAppBar: element?.closest('[data-testid="app-bar-row"]') !== null,
          inTabBar: element?.closest('[data-focus-scope="tabbar"]') !== null,
        };
      });
      expect(selected.inAppBar || selected.inTabBar, `After ${digit} the selection is ${selected.id}`).toBe(false);
    }
  });

  test("the guidance bar names Home's controls by what they act on, and the badge without cutting it, or keeps its soft-key labels whole @layout", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.locator(`[${SELECTED}="true"]`).count()).toBeGreaterThan(0);
    const crumb = page.getByTestId("keypad-guidance-breadcrumb");
    const home = page.locator('[data-slot-active="true"]');

    const badge = page.getByTestId("unified-health-badge");
    for (let step = 0; step < 10 && (await badge.getAttribute(SELECTED)) !== "true"; step += 1) {
      await page.keyboard.press("ArrowUp");
    }
    await expect(badge).toHaveAttribute(SELECTED, "true");
    const softKeys = (await guidanceLayout(page)) === "soft-keys";
    if (!softKeys) await expect(crumb).toHaveText(/^C64U: /);
    const spare = await page.locator(".keypad-guidance-breadcrumb").evaluate((box) => {
      const text = box.querySelector(".keypad-guidance-breadcrumb-text") as HTMLElement;
      const range = document.createRange();
      range.selectNodeContents(text);
      return {
        whole: text.scrollWidth <= text.clientWidth + 1,
        px: box.getBoundingClientRect().width - range.getBoundingClientRect().width,
      };
    });
    if (softKeys) {
      await expect(page.getByTestId("keypad-guidance-breadcrumb")).toBeHidden();
      await expectSoftKeyLabelsWhole(page);
    } else {
      expect(spare.whole, "The badge's name is drawn whole in the guidance bar").toBe(true);
      expect(
        spare.px,
        "The badge's name leaves room for a wider fallback font than the one measured here",
      ).toBeGreaterThan(8);
    }

    const expected: Array<[string, RegExp]> = [
      ["home-drives-reset", /^Drives: reset$/],
      ["home-drive-toggle-a", /^Drive A power: (on|off)$/],
      ["home-drive-link-a", /^Drive A, #8, \d+, .+$/],
      ["home-drive-details-toggle-a", /^Drive A settings$/],
    ];
    for (const [testId, name] of expected) {
      expect(await ringFocus(page, home.getByTestId(testId), 160), `The ring could not reach ${testId}`).toBe(true);
      if (softKeys) {
        await expect(home.getByTestId(testId), testId).toHaveAttribute(SELECTED, "true");
        await expectSoftKeyLabelsWhole(page);
      } else {
        await expect(crumb, testId).toHaveText(name);
      }
    }
  });

  test("a tab jump back to a page left scrolled down keeps its position and selects a stop seen there @layout", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.locator(`[${SELECTED}="true"]`).count()).toBeGreaterThan(0);
    const scrollTop = () =>
      page.evaluate(
        () =>
          document.querySelector<HTMLElement>('[data-slot-active="true"] [data-page-scroll-container="true"]')
            ?.scrollTop ?? 0,
      );
    await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-slot-active="true"] [data-page-scroll-container="true"]',
      );
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    });
    await page.waitForTimeout(300);
    const leftAt = await scrollTop();
    expect(leftAt, "Play must be long enough to leave scrolled").toBeGreaterThan(200);

    const selectedPlacement = () =>
      page.evaluate(() => {
        const selected = document.querySelector<HTMLElement>('[data-key-selected="true"]');
        const bar = document.querySelector<HTMLElement>('[data-testid="keypad-guidance-bar"]');
        const header = document.querySelector<HTMLElement>('[data-slot-active="true"] header');
        if (!selected || !bar) return null;
        const rect = selected.getBoundingClientRect();
        return {
          id: selected.getAttribute("data-testid") ?? selected.textContent?.trim().slice(0, 30) ?? "",
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
          headerBottom: Math.round(header?.getBoundingClientRect().bottom ?? 0),
          barTop: Math.round(bar.getBoundingClientRect().top),
        };
      });
    for (const digit of ["1", "2"]) {
      await page.keyboard.press(digit);
      await page.waitForTimeout(800);
      const placement = await selectedPlacement();
      expect(placement, `After ${digit} nothing is selected`).not.toBeNull();
      const { id, top, bottom, headerBottom, barTop } = placement!;
      const tall = bottom - top > barTop - headerBottom;
      expect(
        top >= headerBottom - 1 && (bottom <= barTop + 1 || (tall && top < barTop)),
        `After ${digit} ${id} is at ${top}..${bottom}, not whole inside ${headerBottom}..${barTop}`,
      ).toBe(true);
    }
    expect(Math.abs((await scrollTop()) - leftAt), "Play reopened where it was left").toBeLessThan(80);
    // Content above the restored card can finish laying out after the initial focus reveal.
    // Reproduce an upward shift while the destination is settling and keep the card clear of chrome.
    await page.getByTestId("play-section-playlist").evaluate((element) => {
      element.style.position = "relative";
      element.style.top = "-40px";
    });
    await expect
      .poll(async () => {
        const placement = await selectedPlacement();
        return placement !== null && placement.top >= placement.headerBottom - 1;
      })
      .toBe(true);
  });

  test("closing Remote Input from its menu after closing Backup returns to the Input tile, not to Backup @layout", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.locator(`[${SELECTED}="true"]`).count()).toBeGreaterThan(0);
    const home = page.locator('[data-slot-active="true"]');

    const backup = home.getByTestId("home-save-ram");
    expect(await ringFocus(page, backup), "The ring could not reach Backup").toBe(true);
    await page.keyboard.press("Enter");
    const backupDialog = page.getByTestId("save-ram-dialog");
    await expect(backupDialog).toBeVisible();
    await waitForAnimations(page);
    await page.keyboard.press("Escape");
    await expect(backupDialog).toBeHidden();
    await page.waitForTimeout(500);
    await expect(backup).toHaveAttribute(SELECTED, "true");

    const openRemoteInput = home.getByTestId("home-machine-inline-openRemoteInput");
    expect(await ringFocus(page, openRemoteInput), "The ring could not reach Remote Input").toBe(true);
    await page.keyboard.press("Enter");
    const sheet = page.getByTestId("remote-input-sheet");
    await expect(sheet).toBeVisible();
    await page.keyboard.press("F2");
    const close = page.getByTestId("remote-input-controls-menu").getByTestId("remote-input-menu-close");
    await expect(close).toBeVisible();
    for (let step = 0; step < 10 && !(await close.evaluate((e) => e === document.activeElement)); step += 1) {
      await page.keyboard.press("ArrowDown");
    }
    await page.keyboard.press("Enter");
    await expect(sheet).toBeHidden();
    await page.waitForTimeout(500);

    await expect(openRemoteInput).toHaveAttribute(SELECTED, "true");
    await expect(backup).not.toHaveAttribute(SELECTED, "true");
  });

  test("the guidance bar names a Quick menu entry by its label, not the key cap beside it @layout", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => page.locator(`[${SELECTED}="true"]`).count()).toBeGreaterThan(0);

    await page.keyboard.press("ContextMenu");
    const docs = page.getByTestId("keypad-quick-menu-tab-docs");
    await expect(docs).toBeVisible();
    await expect(docs.locator("kbd")).toHaveText("6");
    for (
      let step = 0;
      step < 20 && !(await docs.evaluate((element) => element === document.activeElement));
      step += 1
    ) {
      await page.keyboard.press("ArrowDown");
    }
    await expect(docs).toBeFocused();
    await expect(page.getByTestId("keypad-guidance-breadcrumb")).toHaveText("Docs");
  });

  test("a breadcrumb squeezed to a few characters shows nothing rather than a fragment, and soft keys keep whole labels @layout", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.keyboard.press("ArrowDown");
    const crumb = page.getByTestId("keypad-guidance-breadcrumb").locator(".keypad-guidance-breadcrumb-text");
    if ((await guidanceLayout(page)) === "soft-keys") {
      await expect(page.getByTestId("keypad-guidance-breadcrumb")).toBeHidden();
      await expectSoftKeyLabelsWhole(page);
      return;
    }
    await expect(crumb).toBeVisible();

    // Widen the key legend until the breadcrumb beside it has 2rem left, as Remote Input's Keys mode does.
    const legendWidth = await page.getByTestId("keypad-guidance-bar").evaluate((bar) => {
      const style = getComputedStyle(bar);
      const chrome = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.columnGap);
      return bar.clientWidth - chrome - 2 * parseFloat(getComputedStyle(document.documentElement).fontSize);
    });
    await page.addStyleTag({ content: `.keypad-guidance-keys { min-width: ${legendWidth}px; }` });
    expect(
      await page.getByTestId("keypad-guidance-breadcrumb").evaluate((element) => element.clientWidth),
    ).toBeLessThanOrEqual(32);
    await expect(crumb).toBeHidden();
  });
});

/** The connection help card actions the app has run, read from the log it persists to local storage. */
const loggedConnectionHelpActions = (page: Page) =>
  page.evaluate(() => {
    const entries = JSON.parse(localStorage.getItem("c64u_app_logs") ?? "[]") as Array<{
      message: string;
      details?: { step?: string; action?: string; situation?: string };
    }>;
    return entries
      .filter((entry) => entry.message === "Connection setup" && entry.details?.step === "card-action")
      .map((entry) => `${entry.details?.action}@${entry.details?.situation}`);
  });

/** On screen, and clear of the guidance bar that covers the foot of the page. */
const expectReachedAndVisible = async (page: Page, button: Locator, label: string) => {
  expect(await ringFocus(page, button), `The keypad could not reach ${label}`).toBe(true);
  await waitForAnimations(page);
  await expect(button).toHaveAttribute(SELECTED, "true");
  expect(await isOnScreen(button), `${label} is selected but not on screen`).toBe(true);
  const box = await button.boundingBox();
  expect(box!.y + box!.height, `${label} sits under the guidance bar`).toBeLessThanOrEqual(await guidanceBarTop(page));
};

test.describe("Keypad-only navigation of connection help", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Navigation-only coverage; trace assertions disabled.");
    allowWarnings(testInfo, "The C64 is deliberately unreachable.");
    server = await createMockC64Server({});
    await applyOfflineMode(server, "timeout");
    await enableKeypad(page);
    await page.addInitScript(() => {
      localStorage.setItem("c64u_display_profile_override", "compact");
    });
    await page.setViewportSize(DISPLAY_PROFILE_VIEWPORTS.compact.viewport);
  });

  test.afterEach(async () => {
    await server.close();
  });

  test("the keypad reaches both connection help buttons on Home while offline, each on screen, and OK acts on the primary @layout", async ({
    page,
  }) => {
    await seedOfflineApp(page, server, { startupDiscoveryWindowMs: 500 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);
    await expect(page.getByTestId("startup-device-discovery-dismiss")).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("startup-device-discovery-dismiss")).toBeHidden();

    const card = page.getByTestId("home-connection-help-card");
    await expect(card).toHaveAttribute("data-situation", "c64-not-answering", { timeout: 30_000 });
    const primary = card.getByTestId("home-connection-help-primary");
    const secondary = card.getByTestId("home-connection-help-secondary");

    await expectReachedAndVisible(page, primary, "the Home connection help primary button");
    await page.keyboard.press("Enter");
    await expect
      .poll(() => loggedConnectionHelpActions(page), { message: "OK on the primary button did not run its action" })
      .toContain("retry@c64-not-answering");

    await expectReachedAndVisible(page, secondary, "the Home connection help secondary button");
  });

  test("the keypad reaches both connection help buttons in the startup dialog and OK on the secondary opens the address field @layout", async ({
    page,
  }) => {
    await seedOfflineApp(page, server, { startupDiscoveryWindowMs: 500 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);
    const card = page.getByTestId("startup-connection-help-card");
    await expect(card).toHaveAttribute("data-situation", "c64-not-answering", { timeout: 30_000 });
    const primary = card.getByTestId("startup-connection-help-primary");
    const secondary = card.getByTestId("startup-connection-help-secondary");

    await expectReachedAndVisible(page, primary, "the startup dialog connection help primary button");
    await expectReachedAndVisible(page, secondary, "the startup dialog connection help secondary button");
    await page.keyboard.press("Enter");
    await expect
      .poll(() => loggedConnectionHelpActions(page), { message: "OK on the secondary button did not run its action" })
      .toContain("enter-address@c64-not-answering");
  });

  test("the keypad opens the connection help sheet from the setup hint and reaches both sheet buttons, each on screen @layout", async ({
    page,
  }) => {
    await seedOfflineApp(page, server, { startupDiscoveryWindowMs: 500 });
    const releaseSearch = await holdDeviceSearch(page);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);

    const hint = page.getByTestId("connection-help-setup-hint");
    await expect(hint).toBeVisible({ timeout: 30_000 });
    await expectReachedAndVisible(page, hint, "the setup hint button");
    await page.keyboard.press("Enter");
    const sheet = page.getByTestId("connection-help-sheet");
    await expect(sheet).toBeVisible();
    await waitForAnimations(page);

    const primary = sheet.getByTestId("connection-help-primary");
    const secondary = sheet.getByTestId("connection-help-secondary");
    await expectReachedAndVisible(page, secondary, "the sheet secondary button");
    await expectReachedAndVisible(page, primary, "the sheet primary button");
    await page.keyboard.press("Enter");
    await expect
      .poll(() => loggedConnectionHelpActions(page), {
        message: "OK on the sheet primary button did not run its action",
      })
      .toContain("ok@first-setup");
    await expect(sheet).toBeHidden();
    releaseSearch();
  });
  test("the sheet takes the ring when it opens, keeps it inside while it is open, and Back closes it and returns the ring to the setup hint @layout", async ({
    page,
  }) => {
    await seedOfflineApp(page, server, { startupDiscoveryWindowMs: 500 });
    const releaseSearch = await holdDeviceSearch(page);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);

    const hint = page.getByTestId("connection-help-setup-hint");
    await expect(hint).toBeVisible({ timeout: 30_000 });
    await expectReachedAndVisible(page, hint, "the setup hint button");
    await page.keyboard.press("Enter");
    const sheet = page.getByTestId("connection-help-sheet");
    await expect(sheet).toBeVisible();
    await waitForAnimations(page);

    const selectionIsInSheet = () =>
      page.evaluate(
        (attribute) =>
          Boolean(document.querySelector(`[${attribute}="true"]`)?.closest('[data-testid="connection-help-sheet"]')),
        SELECTED,
      );
    expect(await selectionIsInSheet(), "the ring did not move into the sheet when it opened").toBe(true);
    for (const key of [
      "ArrowDown",
      "ArrowDown",
      "ArrowDown",
      "ArrowDown",
      "ArrowUp",
      "ArrowUp",
      "ArrowUp",
      "ArrowUp",
    ]) {
      await page.keyboard.press(key);
      expect(await selectionIsInSheet(), `${key} moved the ring behind the open sheet`).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await waitForAnimations(page);
    await expect(hint).toHaveAttribute(SELECTED, "true");
    expect(await isOnScreen(hint), "the setup hint is selected but not on screen").toBe(true);
    releaseSearch();
  });
});
