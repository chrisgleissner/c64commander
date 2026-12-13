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
import { DISPLAY_PROFILE_VIEWPORTS } from "./displayProfileViewports";
import { TAB_ROUTES } from "../src/lib/navigation/tabRoutes";
import { clickSourceSelectionButton } from "./sourceSelection";
import { seedFtpConfig, startFtpTestServers } from "./ftpTestUtils";
import { installAudioFxMock, installLiveViewAudioStub, startPhoneSoundAndOpenPlay } from "./audioFxMock";
import {
  applyOfflineMode,
  dismissStartupDialog,
  expectConnected,
  holdDeviceSearch,
  seedConnectedApp,
  seedOfflineApp,
  setDeviceConfigItem,
  type OfflineMode,
} from "./connectionHelpHarness";
import { allowWarnings } from "./testArtifacts";

/**
 * Readability and reach on the smallest screen the app supports.
 *
 * The `compact` viewport is 320x426 CSS pixels. Because CSS pixels are
 * density-independent, text there is the same *physical* size as it is on a large
 * phone - a 3.25in panel does not shrink glyphs. What it does is take away room:
 * this viewport has under half the vertical space of the others, which is exactly
 * the pressure that leads to type being stepped down a size to make something fit.
 * These tests exist so that stops being an option, because the reader this has to
 * work for is a sighted adult of around sixty at a normal holding distance, for whom
 * reduced near focus and lower contrast sensitivity are ordinary rather than
 * exceptional. The answer to "it does not fit" has to be reflow or scroll, never
 * smaller type.
 *
 * The floors below are deliberately modest and are about legibility, not comfort:
 * they are a lower bound that should never be crossed, not a target to design to.
 *
 * This spec measures the type size, which is the cause. It cannot see the consequence
 * of enlarging the type, which is that the same words in the same box stop fitting it.
 * `smallScreenLayoutIntegrity.spec.ts` measures that, and the two are meant to be read
 * and changed together: this one stops type being shrunk to make something fit, and
 * that one stops type being enlarged without being given room.
 *
 * Runs on the default appearance style only. `appearanceGeometryInvariance.spec.ts` proves that
 * switching style changes zero geometry, so a type-size or reach floor measured here holds for all
 * twelve generated palettes without re-running this spec under each one.
 */

/**
 * No rendered text may be smaller than this, in CSS pixels.
 *
 * These floors are set for comfortable reading, not for the threshold of legibility.
 * The difference matters, and the arithmetic is worth writing down.
 *
 * A CSS pixel on Android is a density-independent pixel, about 1/160 inch, so 14px is
 * roughly 2.2mm from ascender to descender and an x-height near 1.1mm whatever the
 * panel's ppi. At a normal phone viewing distance of about 350mm, one arcminute of
 * visual angle is about 0.1mm, so that x-height subtends around 11 arcminutes.
 * Threshold acuity for 20/20 vision is about 5 arcminutes; comfortable sustained
 * reading wants roughly 16 to 18. A reader around sixty has essentially universal
 * presbyopia and measurably reduced contrast sensitivity, which pushes the comfortable
 * figure up rather than down.
 *
 * 14px is therefore a hard floor for incidental text, not a target, and 16px is the
 * floor for anything actually read. Nothing in this app should be set below the
 * `text-xs` step, and the smallest text on screen must still be readable at a glance:
 * the product is meant to be enjoyable to use, not an eye test.
 */
const MIN_TEXT_PX = 14;

/**
 * Body text - the text a user actually reads rather than glances at - may not be
 * smaller than this. 16px is the browser default body size and the usual
 * recommendation for older readers.
 */
const MIN_BODY_TEXT_PX = 16;

/**
 * Minimum size for anything the user has to hit or focus, in CSS pixels.
 *
 * 44 is the WCAG 2.5.5 target size. It matters here even though the target hardware
 * leads with a keypad: a focus ring that lands on a 20px control is as hard to see
 * as a 20px tap target is to hit.
 */
const MIN_TARGET_PX = 44;

type TextViolation = { text: string; fontPx: number; selector: string };
type TargetViolation = { label: string; width: number; height: number; selector: string };
type BodyTextViolation = { text: string; fontPx: number };

/**
 * Each sweep below returns what it found together with how much it looked at.
 *
 * Every assertion here is that a violation list is empty, which is also what a sweep
 * that measured nothing returns. The counts turn that case into a failure. This is not
 * hypothetical: `compactTextSweep.spec.ts` was measuring 3 of Home's 91 text elements
 * and passing, because opening the disclosures on the page left the rest of it
 * `aria-hidden`.
 */
type Swept<T> = { violations: T[]; inspected: number };

/**
 * Text-bearing elements a route must render before its type-size sweep means anything.
 * The thinnest route today is Docs at 22, and the app chrome alone accounts for around
 * ten, so this floor catches a route that rendered nothing rather than describing how
 * much content a route ought to have.
 */
const MIN_TEXT_ELEMENTS = 15;

/**
 * Reachable controls a route must render before its target-size sweep means anything.
 * The thinnest route today is Disks at 24. The app chrome alone - the tab bar and the
 * header - accounts for roughly ten, so this floor separates a route that rendered its
 * content from one that rendered only the frame around it.
 */
const MIN_TARGETS = 15;

/**
 * Paragraph-like elements the six tab routes must render between them before the body
 * text floor means anything. They render 36 today, unevenly: Settings 28, Play 5, Disks
 * 2, Docs 1, and Home and Config none at all.
 */
const MIN_BODY_TEXT_ELEMENTS = 10;

/** Every sweep looks inside `scope`, a CSS selector: the whole page, or one open surface. */
const collectTextViolations = (page: Page, floor: number, scope = "body") => {
  const args = { minPx: floor, scope };
  return page.evaluate(({ minPx, scope }) => {
    const describe = (element: Element) => {
      const parts = [element.tagName.toLowerCase()];
      const testId = element.getAttribute("data-testid");
      if (testId) parts.push(`[data-testid=${testId}]`);
      else if (element.id) parts.push(`#${element.id}`);
      else if (typeof element.className === "string" && element.className.trim()) {
        const cls = element.className.trim().split(/\s+/).slice(0, 3).join(".");
        if (cls) parts.push(`.${cls}`);
      }
      return parts.join("");
    };

    const results: Array<{ text: string; fontPx: number; selector: string }> = [];
    const seen = new Set<Element>();
    let inspected = 0;

    for (const element of Array.from(document.querySelectorAll<HTMLElement>(`${scope} *`))) {
      if (seen.has(element)) continue;
      // Only elements that render text directly, so a wrapper is not blamed for its
      // children's type size.
      const ownText = Array.from(element.childNodes)
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent ?? "")
        .join("")
        .trim();
      if (!ownText) continue;

      const style = window.getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") continue;
      // Effectively invisible, so its size is not a legibility question. This is not a
      // hypothetical: the test heartbeat probe is an 8px counter parked in a corner at
      // 0.01 opacity, and a plain `opacity === 0` check would let it through.
      if (Number.parseFloat(style.opacity) < 0.1) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      // Off-screen (the swipe runway keeps adjacent pages mounted).
      if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= window.innerWidth) continue;

      const fontPx = Number.parseFloat(style.fontSize);
      if (!Number.isFinite(fontPx)) continue;
      inspected += 1;
      if (fontPx >= minPx) continue;

      seen.add(element);
      results.push({ text: ownText.slice(0, 40), fontPx, selector: describe(element) });
    }
    return { violations: results, inspected };
  }, args);
};

const collectTargetViolations = (page: Page, floor: number, scope = "body") => {
  const args = { minPx: floor, scope };
  return page.evaluate(({ minPx, scope }) => {
    const describe = (element: Element) => {
      const parts = [element.tagName.toLowerCase()];
      const testId = element.getAttribute("data-testid");
      if (testId) parts.push(`[data-testid=${testId}]`);
      else if (element.id) parts.push(`#${element.id}`);
      else if (typeof element.className === "string" && element.className.trim()) {
        parts.push(`.${element.className.trim().split(/\s+/).slice(0, 4).join(".")}`);
      }
      const role = element.getAttribute("role");
      if (role) parts.push(`[role=${role}]`);
      return parts.join("");
    };

    // A slider is pressed anywhere along its root, not on the thumb that draws its value.
    const selector =
      'button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="switch"], [role="slider"]';
    const results: Array<{ label: string; width: number; height: number; selector: string }> = [];
    let inspected = 0;

    for (const control of Array.from(document.querySelectorAll<HTMLElement>(`${scope} :is(${selector})`))) {
      const element =
        control.getAttribute("role") === "slider"
          ? (control.closest<HTMLElement>("[data-orientation][dir]") ?? control)
          : control;
      const style = window.getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") continue;
      if (Number.parseFloat(style.opacity) < 0.1) continue;
      if ((element as HTMLButtonElement).disabled) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= window.innerWidth) continue;
      // Hidden inputs and the like.
      if (element.tagName === "INPUT" && (element as HTMLInputElement).type === "hidden") continue;

      inspected += 1;

      // Measure the effective target, not just the control. A small checkbox inside a
      // label is pressed by pressing anywhere on the label - that is the browser's own
      // behaviour, and it is the area the user actually aims at - so the label's box is
      // what decides whether the target is big enough.
      let effective = rect;
      // A label that wraps the control, or one bound to it by `for`, is activated by
      // pressing it and so counts as part of the target either way.
      const wrapping = element.closest("label");
      const bound = element.id ? document.querySelector(`label[for="${CSS.escape(element.id)}"]`) : null;
      for (const candidate of [wrapping, bound]) {
        if (!candidate) continue;
        const candidateRect = candidate.getBoundingClientRect();
        if (candidateRect.width >= effective.width && candidateRect.height >= effective.height) {
          effective = candidateRect;
        }
      }

      // A `hit-area-44` pseudo-element is part of the control for hit testing, so it counts.
      const before = window.getComputedStyle(element, "::before");
      let width = effective.width;
      let height = effective.height;
      if (before.content !== "none" && before.position === "absolute") {
        width = Math.max(width, Number.parseFloat(before.width) || 0);
        height = Math.max(height, Number.parseFloat(before.height) || 0);
      }

      if (width >= minPx && height >= minPx) continue;

      results.push({
        label: (control.getAttribute("aria-label") ?? control.textContent ?? "").trim().slice(0, 40),
        width: Math.round(width),
        height: Math.round(height),
        selector: describe(element),
      });
    }
    return { violations: results, inspected };
  }, args);
};

/**
 * Paragraph-like prose inside the route's own content, ignoring the app chrome. Only
 * runs of at least twelve characters count, so a one-word list item is not treated as
 * something the user sits and reads.
 */
const collectBodyTextViolations = (page: Page, floor: number): Promise<Swept<BodyTextViolation>> =>
  page
    .locator("main")
    .first()
    .evaluate((root, minPx) => {
      const offenders: Array<{ text: string; fontPx: number }> = [];
      let inspected = 0;
      for (const element of Array.from(root.querySelectorAll<HTMLElement>("p, li, dd, dt"))) {
        const own = Array.from(element.childNodes)
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent ?? "")
          .join("")
          .trim();
        if (own.length < 12) continue;
        const style = window.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const fontPx = Number.parseFloat(style.fontSize);
        if (!Number.isFinite(fontPx)) continue;
        inspected += 1;
        if (fontPx < minPx) offenders.push({ text: own.slice(0, 40), fontPx });
      }
      return { violations: offenders, inspected };
    }, floor);

const expectNoHorizontalOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    body: document.body.scrollWidth - document.body.clientWidth,
  }));
  expect(overflow.doc, "Document overflows horizontally").toBeLessThanOrEqual(1);
  expect(overflow.body, "Body overflows horizontally").toBeLessThanOrEqual(1);

  // The document measure alone is not enough. A `position: fixed` element sized to the
  // viewport does not extend the document's scrollWidth, so its contents can run off
  // the right edge and be clipped with both numbers above still reading zero. That is
  // exactly how the tab bar came to have "Docs" cut in half with every check passing.
  // This looks for any visible element whose own content is wider than the box drawn
  // for it, which catches the clipped case as well as the overflowing one.
  const clipped = await page.evaluate(() => {
    const offenders: Array<{ selector: string; scrollWidth: number; clientWidth: number }> = [];
    for (const element of Array.from(document.querySelectorAll<HTMLElement>("nav, header, footer, main"))) {
      const style = window.getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") continue;
      // Skip elements that scroll horizontally by design (HARD25-002's tab bar): their
      // scrollWidth > clientWidth is intended, not clipped. A fixed-px tolerance was
      // tried instead and proved environment-fragile (2px locally, 7px on CI's font
      // metrics for the same markup). Non-scrollable elements still use 1px.
      const scrollable = style.overflowX === "auto" || style.overflowX === "scroll";
      if (!scrollable && element.scrollWidth - element.clientWidth > 1) {
        const testId = element.getAttribute("data-testid");
        offenders.push({
          selector: `${element.tagName.toLowerCase()}${testId ? `[data-testid=${testId}]` : `.${element.className.split(/\s+/)[0]}`}`,
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        });
      }
    }
    return offenders;
  });
  expect(
    clipped,
    `App chrome is wider than the space it has, so its contents are clipped:\n` +
      clipped.map((c) => `  ${c.selector}: content ${c.scrollWidth}px in ${c.clientWidth}px`).join("\n"),
  ).toEqual([]);
};

/** Controls drawn past the side of an ancestor that clips them, so part or all of them cannot be reached. */
const collectClippedControls = (page: Page) =>
  page.evaluate(() => {
    const clipped: string[] = [];
    const controls = document.querySelectorAll<HTMLElement>('button, a[href], input, select, [role="button"]');
    for (const control of Array.from(controls)) {
      const rect = control.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || window.getComputedStyle(control).visibility === "hidden") continue;
      for (let ancestor = control.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const overflowX = window.getComputedStyle(ancestor).overflowX;
        if (overflowX === "visible" || overflowX === "auto" || overflowX === "scroll") continue;
        const box = ancestor.getBoundingClientRect();
        if (rect.right > box.right + 1 || rect.left < box.left - 1) {
          const name = control.getAttribute("data-testid") ?? control.getAttribute("aria-label") ?? control.textContent;
          clipped.push(
            `${(name ?? "").trim().slice(0, 40)} ends at ${Math.round(rect.right)}px, clipped at ${Math.round(box.right)}px`,
          );
        }
        break;
      }
    }
    return clipped;
  });

const settle = async (page: Page, profile = "compact") => {
  await page.waitForLoadState("domcontentloaded");
  await page.waitForFunction((expected) => document.documentElement.dataset.displayProfile === expected, profile);
  // Wait for the tab bar, which only exists once the launch sequence has handed over
  // to a real page. Without this the measurement can land on the startup screen and
  // report that everything is fine because almost nothing is on screen yet.
  await page.locator("nav.tab-bar").first().waitFor({ state: "visible", timeout: 30_000 });
  // The tab bar can precede a lazy page chunk. Measure the active content,
  // rather than a loading placeholder that happens to share its navigation.
  await page.locator('[data-slot-active="true"] [data-page-scroll-container]').waitFor({
    state: "visible",
    timeout: 30_000,
  });
  // Let the page paint before anything is measured.
  await page.waitForTimeout(600);
};

const SURFACE_MARKER = "data-ergonomics-surface";

/** Dialogs open with a 95% zoom-in, so a box measured mid-animation reads 42 px for a 44 px control. */
const waitForFiniteAnimations = (page: Page) =>
  page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished),
    ),
  );

/**
 * The route sweeps above never open anything, so a control that only exists inside a dialog or a
 * sheet was never measured. The dialog close control sat at 40x40 px in every surface that uses it
 * while every route passed. Returns one line per violation, so one run reports every surface.
 */
const measureOpenSurface = async (page: Page, name: string, surface: Locator): Promise<string[]> => {
  await expect(surface, `${name} did not open`).toBeVisible({ timeout: 15_000 });
  await waitForFiniteAnimations(page);
  await page.evaluate((marker) => {
    document.querySelectorAll(`[${marker}]`).forEach((element) => element.removeAttribute(marker));
  }, SURFACE_MARKER);
  await surface.evaluate((element, marker) => element.setAttribute(marker, ""), SURFACE_MARKER);
  const scope = `[${SURFACE_MARKER}]`;

  const problems: string[] = [];
  const text = (await collectTextViolations(page, MIN_TEXT_PX, scope)) as Swept<TextViolation>;
  if (text.inspected === 0) problems.push(`${name}: no text was measured`);
  for (const v of text.violations) problems.push(`${name}: text ${v.fontPx}px  ${v.selector}  "${v.text}"`);
  const targets = (await collectTargetViolations(page, MIN_TARGET_PX, scope)) as Swept<TargetViolation>;
  if (targets.inspected === 0) problems.push(`${name}: no controls were measured`);
  for (const v of targets.violations)
    problems.push(`${name}: target ${v.width}x${v.height}  ${v.selector}  "${v.label}"`);
  return problems;
};

const closeSurface = async (page: Page, surface: Locator) => {
  await page.keyboard.press("Escape");
  await expect(surface).toBeHidden({ timeout: 5_000 });
};

const activeMain = (page: Page) => page.locator('[data-slot-active="true"]');

const measurePlaySurfaces = async (page: Page): Promise<string[]> => {
  const problems: string[] = [];

  await activeMain(page).getByTestId("sid-radio-liked-tunes-open").click();
  const liked = page.getByTestId("liked-tunes-sheet");
  problems.push(...(await measureOpenSurface(page, "Liked tunes", liked)));
  await closeSurface(page, liked);

  await activeMain(page)
    .getByRole("button", { name: /Add items|Add more items/i })
    .first()
    .click();
  const sources = page.locator('[role="dialog"][data-state="open"]').last();
  problems.push(...(await measureOpenSurface(page, "Add items", sources)));

  await clickSourceSelectionButton(page, "C64U");
  await expect(page.getByTestId("c64u-file-picker")).toBeVisible({ timeout: 15_000 });
  const browser = page.locator('[data-app-surface="sheet"]').last();
  // The folder rows carry the "Open" buttons; measuring a browser with none of them proves nothing.
  await expect(browser.locator('[data-testid="source-entry-row"][data-entry-type="dir"]').first()).toBeVisible({
    timeout: 15_000,
  });
  problems.push(...(await measureOpenSurface(page, "File browser", browser)));
  return problems;
};

test.describe("Small screen ergonomics", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Layout-only coverage; trace assertions disabled.");
    server = await createMockC64Server();
    await seedUiMocks(page, server.baseUrl);
    await page.addInitScript(() => {
      localStorage.setItem("c64u_display_profile_override", "compact");
    });
    await page.setViewportSize(DISPLAY_PROFILE_VIEWPORTS.compact.viewport);
  });

  test.afterEach(async () => {
    await server.close();
  });

  test("ergonomics settlement waits for the active page behind an already visible tab bar", async ({ page }) => {
    let releaseChunk = () => {};
    const chunkReady = new Promise<void>((resolve) => {
      releaseChunk = resolve;
    });
    await page.route("**/PlayFilesPage-*.js", async (route) => {
      await chunkReady;
      await route.continue();
    });
    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await page.locator("nav.tab-bar").first().waitFor({ state: "visible" });
    let settled = false;
    const settlement = settle(page).then(() => {
      settled = true;
    });
    try {
      await page.waitForTimeout(1000);
      expect(settled).toBe(false);
    } finally {
      releaseChunk();
      await settlement;
    }
    await expect(page.locator('[data-slot-active="true"] [data-page-scroll-container]')).toBeVisible();
  });

  for (const route of TAB_ROUTES) {
    test(`${route.label} is legible and reachable at the smallest supported size @layout`, async ({ page }) => {
      await page.goto(route.path, { waitUntil: "domcontentloaded" });
      await settle(page);

      await expectNoHorizontalOverflow(page);

      const text = (await collectTextViolations(page, MIN_TEXT_PX)) as Swept<TextViolation>;
      expect(
        text.inspected,
        `${route.label} rendered ${text.inspected} text elements, so the type-size sweep measured almost nothing`,
      ).toBeGreaterThanOrEqual(MIN_TEXT_ELEMENTS);
      expect(
        text.violations,
        `Text below the ${MIN_TEXT_PX}px legibility floor on ${route.label}:\n` +
          text.violations.map((v) => `  ${v.fontPx}px  ${v.selector}  "${v.text}"`).join("\n"),
      ).toEqual([]);

      const targets = (await collectTargetViolations(page, MIN_TARGET_PX)) as Swept<TargetViolation>;
      expect(
        targets.inspected,
        `${route.label} rendered ${targets.inspected} reachable controls, so the target-size sweep measured almost nothing`,
      ).toBeGreaterThanOrEqual(MIN_TARGETS);
      expect(
        targets.violations,
        `Controls below the ${MIN_TARGET_PX}px target size on ${route.label}:\n` +
          targets.violations.map((v) => `  ${v.width}x${v.height}  ${v.selector}  "${v.label}"`).join("\n"),
      ).toEqual([]);
    });
  }

  test("diagnostics device line and overflow menu rows meet the target size @layout", async ({ page }) => {
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.getByRole("button", { name: "Open diagnostics", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Diagnostics" });
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("diagnostics-overflow-menu").click();
    const panel = page.getByTestId("diagnostics-overflow-panel");
    await expect(panel).toBeVisible();

    const measured = [
      { label: "diagnostics-device-line", box: await dialog.getByTestId("diagnostics-device-line").boundingBox() },
    ];
    for (const row of await panel.getByRole("button").all()) {
      measured.push({ label: (await row.textContent())?.trim() ?? "", box: await row.boundingBox() });
    }

    expect(measured.length).toBeGreaterThanOrEqual(10);
    const undersized = measured.filter(
      ({ box }) => !box || box.height < MIN_TARGET_PX - 0.5 || box.width < MIN_TARGET_PX - 0.5,
    );
    expect(
      undersized.map(
        ({ label, box }) => `${label}: ${box ? `${Math.round(box.width)}x${Math.round(box.height)}` : "?"}`,
      ),
      `Diagnostics controls below the ${MIN_TARGET_PX}px target size`,
    ).toEqual([]);
  });

  test("Home dialogs and sheets keep their text and targets above the floors @layout", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);
    const problems: string[] = [];

    await activeMain(page).getByTestId("home-power-actions").click();
    const power = page.getByTestId("home-power-sheet");
    problems.push(...(await measureOpenSurface(page, "Power sheet", power)));
    await closeSurface(page, power);

    await activeMain(page)
      .getByTestId("home-machine-controls")
      .getByRole("button", { name: "Reset", exact: true })
      .click();
    const reset = page.getByTestId("machine-action-confirmation");
    problems.push(...(await measureOpenSurface(page, "Reset confirmation", reset)));
    await closeSurface(page, reset);

    const badge = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
    // A plain click is intercepted by the app bar's own overlay at this width.
    await badge.evaluate((node) => (node as HTMLButtonElement).click());
    const diagnostics = page.getByTestId("diagnostics-sheet");
    problems.push(...(await measureOpenSurface(page, "Diagnostics", diagnostics)));
    await closeSurface(page, diagnostics);

    expect(problems, `Below the ${MIN_TEXT_PX}px text or ${MIN_TARGET_PX}px target floor`).toEqual([]);
  });

  test("Play dialogs, sheets and the file browser keep their text and targets above the floors @layout", async ({
    page,
  }) => {
    const problems: string[] = [];
    const ftp = await startFtpTestServers();
    try {
      await seedFtpConfig(page, {
        host: ftp.ftpServer.host,
        port: ftp.ftpServer.port,
        bridgeUrl: ftp.bridgeServer.baseUrl,
        password: "",
      });
      await page.goto("/play", { waitUntil: "domcontentloaded" });
      await settle(page);
      problems.push(...(await measurePlaySurfaces(page)));
    } finally {
      await ftp.close();
    }
    expect(problems, `Below the ${MIN_TEXT_PX}px text or ${MIN_TARGET_PX}px target floor`).toEqual([]);
  });

  for (const withDescriptions of [false, true]) {
    test(`the Spectrum card header keeps its title, the view group and the chevron on one row, ${
      withDescriptions ? "with" : "without"
    } section descriptions @layout`, async ({ page }) => {
      await installAudioFxMock(page);
      await installLiveViewAudioStub(page);
      await page.addInitScript(() => localStorage.setItem("c64u_playback_engine", "local"));
      if (withDescriptions) {
        await page.addInitScript(() => localStorage.setItem("c64u_show_section_descriptions", "1"));
      }
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await settle(page);
      await startPhoneSoundAndOpenPlay(page);

      const card = page.getByTestId("play-section-spectrum");
      await expect(card).toBeVisible();
      if ((await card.getAttribute("data-open")) !== "true") {
        await expect(page.getByTestId("spectrum-view-group")).toHaveCount(0);
        await page.getByTestId("play-section-toggle-spectrum").click();
      }
      const group = page.getByTestId("spectrum-view-group");
      await expect(group).toBeVisible();
      await card.scrollIntoViewIfNeeded();
      await page.waitForTimeout(700);

      const rects = await card.evaluate((element) => {
        const box = (selector: string) => {
          const found = element.querySelector<HTMLElement>(selector);
          if (!found) throw new Error(`${selector} is not in the Spectrum card`);
          const rect = found.getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, height: rect.height };
        };
        const title = element.querySelector<HTMLElement>("h2");
        return {
          card: element.getBoundingClientRect().toJSON(),
          title: box("h2"),
          titleLines: Math.round(
            title!.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(title!).lineHeight),
          ),
          group: box('[data-testid="spectrum-view-group"]'),
          bars: box('[data-testid="spectrum-view-bars"]'),
          wave: box('[data-testid="spectrum-view-wave"]'),
          chevron: box('[data-testid="play-section-chevron-spectrum"]'),
          barsFont: Number.parseFloat(
            getComputedStyle(element.querySelector('[data-testid="spectrum-view-bars"]')!).fontSize,
          ),
          waveFont: Number.parseFloat(
            getComputedStyle(element.querySelector('[data-testid="spectrum-view-wave"]')!).fontSize,
          ),
        };
      });
      expect(rects.titleLines, "The title wraps").toBe(1);
      expect(rects.title.right, "The title ends before the group").toBeLessThanOrEqual(rects.group.left + 1);
      expect(rects.group.right, "The group ends before the chevron").toBeLessThanOrEqual(rects.chevron.left + 1);
      expect(rects.chevron.right, "The chevron stays inside the card").toBeLessThanOrEqual(rects.card.right + 1);
      const headerBottom = Math.max(rects.title.bottom, rects.chevron.bottom);
      expect(rects.group.top, "The group sits on the title row").toBeLessThan(headerBottom);
      expect(rects.group.bottom, "The group sits on the title row").toBeGreaterThan(rects.title.top);
      for (const button of [rects.bars, rects.wave]) {
        expect(button.height, "View button height").toBeGreaterThanOrEqual(44);
        expect(button.right - button.left, "View button width").toBeGreaterThanOrEqual(44);
      }
      expect(rects.barsFont).toBeGreaterThanOrEqual(MIN_TEXT_PX);
      expect(rects.waveFont).toBeGreaterThanOrEqual(MIN_TEXT_PX);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, "The page scrolls horizontally").toBeLessThanOrEqual(1);
      const cardOverflow = await card.evaluate((element) => element.scrollWidth - element.clientWidth);
      expect(cardOverflow, "The card scrolls horizontally").toBeLessThanOrEqual(1);
    });
  }

  test("SID Player screens meet the target and text floors at the compact profile @layout", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("c64u_startup_mode", "sid-player");
    });
    const problems: string[] = [];
    await page.goto("/play", { waitUntil: "domcontentloaded" });
    await settle(page);
    for (const [name, tab] of [
      ["SID Player Play", null],
      ["SID Player Settings", "tab-settings"],
      ["SID Player Docs", "tab-docs"],
    ] as const) {
      if (tab) {
        await page.getByTestId(tab).click();
        await settle(page);
      }
      const surface = activeMain(page);
      problems.push(...(await measureOpenSurface(page, name, surface)));
    }
    await page.getByTestId("unified-health-badge").click();
    problems.push(...(await measureOpenSurface(page, "SID Player mode sheet", page.getByTestId("mode-sheet"))));
    expect(problems, `Below the ${MIN_TEXT_PX}px text or ${MIN_TARGET_PX}px target floor`).toEqual([]);
  });

  test("Remote Input's keypad menu meets the text and target floors @layout", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await settle(page);
    await activeMain(page).getByTestId("home-machine-inline-openRemoteInput").click();
    await expect(page.getByTestId("remote-input-sheet")).toBeVisible();
    await page.keyboard.press("F2");
    const menu = page.getByTestId("remote-input-controls-menu");
    const problems = await measureOpenSurface(page, "Remote Input keypad menu", menu);
    expect(problems, `Below the ${MIN_TEXT_PX}px text or ${MIN_TARGET_PX}px target floor`).toEqual([]);
  });

  test("body text is not stepped down to fit the smallest screen @layout", async ({ page }) => {
    // Every tab, not just Home. Home renders no paragraph-like prose at all - it is tiles
    // and controls - so when this test only visited Home it inspected zero elements and
    // had never once compared a font size against the floor.
    const violations: Array<{ route: string; text: string; fontPx: number }> = [];
    const perRoute: Array<{ route: string; inspected: number }> = [];

    for (const route of TAB_ROUTES) {
      await page.goto(route.path, { waitUntil: "domcontentloaded" });
      await settle(page);
      const swept = await collectBodyTextViolations(page, MIN_BODY_TEXT_PX);
      perRoute.push({ route: route.label, inspected: swept.inspected });
      for (const violation of swept.violations) violations.push({ route: route.label, ...violation });
    }

    const inspected = perRoute.reduce((sum, entry) => sum + entry.inspected, 0);
    expect(
      inspected,
      `No route rendered paragraph-like body text, so this floor measured nothing:\n` +
        perRoute.map((entry) => `  ${entry.route}: ${entry.inspected}`).join("\n"),
    ).toBeGreaterThanOrEqual(MIN_BODY_TEXT_ELEMENTS);
    expect(
      violations,
      `Body text below the ${MIN_BODY_TEXT_PX}px floor:\n` +
        violations.map((v) => `  ${v.route}  ${v.fontPx}px  "${v.text}"`).join("\n"),
    ).toEqual([]);
  });
});

/**
 * The sweep above runs on the smallest screen only, and both profiles a phone can be showing went
 * unmeasured: the phone's own, where `text-[11px]` rendered at 11px, and the tablet profile picked in
 * Settings on a phone, where Home's action grids clipped their right-hand columns off the card.
 */
const PHONE_PROFILES = [
  { name: "the phone profile", override: "medium", profile: "medium" },
  { name: "Large display on a phone", override: "expanded", profile: "expanded" },
] as const;

for (const phone of PHONE_PROFILES) {
  test.describe(`Ergonomics on ${phone.name}`, () => {
    let server: Awaited<ReturnType<typeof createMockC64Server>>;

    test.beforeEach(async ({ page }, testInfo) => {
      disableTraceAssertions(testInfo, "Layout-only coverage; trace assertions disabled.");
      server = await createMockC64Server();
      await seedUiMocks(page, server.baseUrl);
      await page.addInitScript((override) => {
        localStorage.setItem("c64u_display_profile_override", override);
      }, phone.override);
      await page.setViewportSize(DISPLAY_PROFILE_VIEWPORTS.medium.viewport);
    });

    test.afterEach(async () => {
      await server.close();
    });

    for (const route of TAB_ROUTES) {
      test(`${route.label} keeps its text, targets and controls within reach @layout`, async ({ page }) => {
        await page.goto(route.path, { waitUntil: "domcontentloaded" });
        await settle(page, phone.profile);

        const text = (await collectTextViolations(page, MIN_TEXT_PX)) as Swept<TextViolation>;
        expect(text.inspected).toBeGreaterThanOrEqual(MIN_TEXT_ELEMENTS);
        expect(
          text.violations,
          `Text below the ${MIN_TEXT_PX}px floor on ${route.label}:\n` +
            text.violations.map((v) => `  ${v.fontPx}px  ${v.selector}  "${v.text}"`).join("\n"),
        ).toEqual([]);

        const targets = (await collectTargetViolations(page, MIN_TARGET_PX)) as Swept<TargetViolation>;
        expect(targets.inspected).toBeGreaterThanOrEqual(MIN_TARGETS);
        expect(
          targets.violations,
          `Controls below the ${MIN_TARGET_PX}px target size on ${route.label}:\n` +
            targets.violations.map((v) => `  ${v.width}x${v.height}  ${v.selector}  "${v.label}"`).join("\n"),
        ).toEqual([]);

        expect(await collectClippedControls(page), `Controls clipped off the side on ${route.label}`).toEqual([]);
      });
    }
  });
}

/**
 * Prose inside one surface that connection help writes for the user to read: paragraphs and list items of
 * at least twelve characters. The route sweep above only looks inside `main`, which excludes sheets.
 */
const collectSurfaceBodyTextViolations = (
  page: Page,
  floor: number,
  scope: string,
): Promise<Swept<BodyTextViolation>> =>
  page.evaluate(
    ({ minPx, scope }) => {
      const offenders: Array<{ text: string; fontPx: number }> = [];
      let inspected = 0;
      for (const element of Array.from(document.querySelectorAll<HTMLElement>(`${scope} :is(p, li)`))) {
        const own = Array.from(element.childNodes)
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent ?? "")
          .join("")
          .trim();
        if (own.length < 12) continue;
        const style = window.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const fontPx = Number.parseFloat(style.fontSize);
        if (!Number.isFinite(fontPx)) continue;
        inspected += 1;
        if (fontPx < minPx) offenders.push({ text: own.slice(0, 40), fontPx });
      }
      return { violations: offenders, inspected };
    },
    { minPx: floor, scope },
  );

/** The text and target floors of any open surface, plus the body text floor for what connection help says. */
const measureConnectionHelpSurface = async (page: Page, name: string, surface: Locator): Promise<string[]> => {
  const problems = await measureOpenSurface(page, name, surface);
  const body = await collectSurfaceBodyTextViolations(page, MIN_BODY_TEXT_PX, `[${SURFACE_MARKER}]`);
  if (body.inspected === 0) problems.push(`${name}: no body text was measured`);
  for (const v of body.violations) problems.push(`${name}: body text ${v.fontPx}px  "${v.text}"`);
  return problems;
};

const OFFLINE_SITUATIONS: Array<{ mode: OfflineMode; knownGoodBefore: boolean; situation: string }> = [
  { mode: "timeout", knownGoodBefore: false, situation: "c64-not-answering" },
  { mode: "timeout", knownGoodBefore: true, situation: "c64-off-or-moved" },
  { mode: "not-ultimate-404", knownGoodBefore: false, situation: "address-not-a-c64" },
];

test.describe("Connection help ergonomics at the smallest supported size", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Layout-only coverage; trace assertions disabled.");
    allowWarnings(testInfo, "The C64 is deliberately unreachable.");
    server = await createMockC64Server();
    await page.addInitScript(() => {
      localStorage.setItem("c64u_display_profile_override", "compact");
    });
    await page.setViewportSize(DISPLAY_PROFILE_VIEWPORTS.compact.viewport);
  });

  test.afterEach(async () => {
    await server.close();
  });

  for (const offline of OFFLINE_SITUATIONS) {
    test(`the startup and Home cards for ${offline.situation} meet the floors @layout`, async ({ page }) => {
      await seedOfflineApp(page, server, { knownGoodBefore: offline.knownGoodBefore, startupDiscoveryWindowMs: 500 });
      await applyOfflineMode(server, offline.mode);
      await page.goto("/", { waitUntil: "domcontentloaded" });

      const problems: string[] = [];
      if (!offline.knownGoodBefore) {
        const startupCard = page.getByTestId("startup-connection-help-card");
        await expect(startupCard).toHaveAttribute("data-situation", offline.situation, { timeout: 30_000 });
        problems.push(
          ...(await measureConnectionHelpSurface(page, `Startup card (${offline.situation})`, startupCard)),
        );
        await dismissStartupDialog(page);
      }
      const homeCard = page.getByTestId("home-connection-help-card");
      await expect(homeCard).toHaveAttribute("data-situation", offline.situation, { timeout: 30_000 });
      await homeCard.scrollIntoViewIfNeeded();
      problems.push(...(await measureConnectionHelpSurface(page, `Home card (${offline.situation})`, homeCard)));

      expect(
        problems,
        `Below the ${MIN_TEXT_PX}px text, ${MIN_BODY_TEXT_PX}px body or ${MIN_TARGET_PX}px target floor`,
      ).toEqual([]);
    });
  }

  test("the setup hint and the connection help sheet it opens meet the floors @layout", async ({ page }) => {
    await seedOfflineApp(page, server, { startupDiscoveryWindowMs: 500 });
    await applyOfflineMode(server, "timeout");
    const releaseSearch = await holdDeviceSearch(page);
    await page.goto("/", { waitUntil: "domcontentloaded" });

    const hint = page.getByTestId("connection-help-setup-hint-panel");
    const problems = await measureConnectionHelpSurface(page, "Setup hint", hint);
    await page.getByTestId("connection-help-setup-hint").click();
    const sheet = page.getByTestId("connection-help-sheet");
    problems.push(...(await measureConnectionHelpSurface(page, "Connection help sheet (c64-not-answering)", sheet)));
    releaseSearch();

    expect(
      problems,
      `Below the ${MIN_TEXT_PX}px text, ${MIN_BODY_TEXT_PX}px body or ${MIN_TARGET_PX}px target floor`,
    ).toEqual([]);
  });

  test("the connection help sheet that offers setup after connecting meets the floors @layout", async ({ page }) => {
    await setDeviceConfigItem(server, "Network Settings", "FTP File Service", "Disabled");
    await seedConnectedApp(page, server, { setupDeclined: false });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expectConnected(page);

    const sheet = page.getByTestId("connection-help-sheet");
    await expect(sheet.getByTestId("connection-help-card")).toHaveAttribute("data-situation", "finish-setup");
    const problems = await measureConnectionHelpSurface(page, "Connection help sheet (finish-setup)", sheet);

    expect(
      problems,
      `Below the ${MIN_TEXT_PX}px text, ${MIN_BODY_TEXT_PX}px body or ${MIN_TARGET_PX}px target floor`,
    ).toEqual([]);
  });
});
