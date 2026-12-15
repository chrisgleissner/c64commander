/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { test, expect, type Locator, type Page } from "@playwright/test";
import { APP_STYLES } from "../src/generated/appStyles";
import { TEXT_SCALE_OPTIONS } from "../src/lib/textScale";
import { createMockC64Server, type MockC64Server } from "../tests/mocks/mockC64Server";
import {
  applyOfflineMode,
  expectConnected,
  holdDeviceSearch,
  seedConnectedApp,
  seedOfflineApp,
  setDeviceConfigItem,
} from "./connectionHelpHarness";
import { DISPLAY_PROFILE_VIEWPORTS, type DisplayProfileViewportId } from "./displayProfileViewports";
import { allowWarnings } from "./testArtifacts";
import { disableTraceAssertions } from "./traceUtils";
import { saveCoverageFromPage } from "./withCoverage";

/**
 * The connection help sheet at every supported screen size, in every app style and mode, at every text
 * size. Each combination must show its whole text inside the screen, keep the text and target floors,
 * keep body text readable against its background (WCAG 2.2 AA contrast), and bring every button into
 * view when scrolled to.
 */

const MIN_TEXT_PX = 14;
const MIN_BODY_TEXT_PX = 16;
const MIN_TARGET_PX = 44;

type Appearance = { style: string; mode: "light" | "dark"; textScale: string };

const PROFILES = Object.keys(DISPLAY_PROFILE_VIEWPORTS) as DisplayProfileViewportId[];
const STYLE_MODES = APP_STYLES.flatMap((style) => style.modes.map((mode) => ({ style: style.id, mode })));

const applyAppearance = async (page: Page, profile: DisplayProfileViewportId, appearance: Appearance) => {
  const { viewport, override } = DISPLAY_PROFILE_VIEWPORTS[profile];
  await page.addInitScript(
    (seed: { override: string } & Appearance) => {
      localStorage.setItem("c64u_display_profile_override", seed.override);
      localStorage.setItem("c64u_app_style", seed.style);
      localStorage.setItem("c64u_theme", seed.mode);
      localStorage.setItem("c64u_text_scale", seed.textScale);
    },
    { override, ...appearance },
  );
  await page.setViewportSize(viewport);
};

/** Dialogs open with a short zoom, so a box measured mid-animation is a few pixels short. */
const settleAnimations = (page: Page) =>
  page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished),
    ),
  );

const measureSheet = (sheet: Locator) =>
  sheet.evaluate(
    (root, floors) => {
      const problems: string[] = [];
      const parseColor = (value: string): [number, number, number, number] | null => {
        const match = value.match(/rgba?\(([^)]+)\)/);
        if (!match) return null;
        const parts = match[1]
          .split(/[\s,/]+/)
          .filter(Boolean)
          .map(Number);
        return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
      };
      const backgroundOf = (element: Element): [number, number, number] => {
        const layers: Array<[number, number, number, number]> = [];
        for (let node: Element | null = element; node; node = node.parentElement) {
          const color = parseColor(window.getComputedStyle(node).backgroundColor);
          if (color && color[3] > 0) {
            layers.push(color);
            if (color[3] >= 1) break;
          }
        }
        let result: [number, number, number] = [255, 255, 255];
        for (const [r, g, b, a] of layers.reverse()) {
          result = [r * a + result[0] * (1 - a), g * a + result[1] * (1 - a), b * a + result[2] * (1 - a)];
        }
        return result;
      };
      const luminance = ([r, g, b]: [number, number, number]) => {
        const channel = (value: number) => {
          const c = value / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const contrast = (a: [number, number, number], b: [number, number, number]) => {
        const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
      };

      const sheetBox = root.getBoundingClientRect();
      if (sheetBox.left < -1 || sheetBox.right > window.innerWidth + 1) {
        problems.push(
          `sheet spans ${Math.round(sheetBox.left)}-${Math.round(sheetBox.right)} on a ${window.innerWidth}px screen`,
        );
      }
      if (document.documentElement.scrollWidth > window.innerWidth + 1) {
        problems.push(`page scrolls sideways: ${document.documentElement.scrollWidth}px on ${window.innerWidth}px`);
      }

      let textCount = 0;
      for (const element of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
        const ownText = Array.from(element.childNodes)
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent ?? "")
          .join("")
          .trim();
        if (!ownText) continue;
        const style = window.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        if (element.closest("[aria-hidden='true'], .sr-only")) continue;
        textCount += 1;
        const label = ownText.slice(0, 40);
        const fontPx = Number.parseFloat(style.fontSize);
        if (fontPx < floors.text) problems.push(`text ${fontPx}px "${label}"`);
        if (/^(P|LI)$/.test(element.tagName) && ownText.length >= 12 && fontPx < floors.body) {
          problems.push(`body text ${fontPx}px "${label}"`);
        }
        if (box.left < sheetBox.left - 1 || box.right > sheetBox.right + 1) problems.push(`text sticks out "${label}"`);
        if (element.scrollWidth > element.clientWidth + 1 && style.overflowX !== "visible") {
          problems.push(`text cut off "${label}"`);
        }
        const color = parseColor(style.color);
        if (color) {
          const ratio = contrast([color[0], color[1], color[2]], backgroundOf(element));
          const weight = Number.parseInt(style.fontWeight, 10) || 400;
          const large = fontPx >= 24 || (fontPx >= 18.66 && weight >= 700);
          const needed = large ? 3 : 4.5;
          if (ratio < needed) problems.push(`contrast ${ratio.toFixed(2)}:1 < ${needed}:1 "${label}"`);
        }
      }
      if (textCount === 0) problems.push("no text was measured");

      const controls = Array.from(root.querySelectorAll<HTMLElement>("button, a[href], [role='button']"));
      if (controls.length === 0) problems.push("no controls were measured");
      for (const control of controls) {
        const box = control.getBoundingClientRect();
        if (box.width === 0 && box.height === 0) continue;
        const label = (control.getAttribute("aria-label") ?? control.textContent ?? "").trim().slice(0, 30);
        if (box.width < floors.target - 0.5 || box.height < floors.target - 0.5) {
          problems.push(`target ${Math.round(box.width)}x${Math.round(box.height)} "${label}"`);
        }
        control.scrollIntoView({ block: "nearest" });
        const seen = control.getBoundingClientRect();
        const hit = document.elementFromPoint(seen.left + seen.width / 2, seen.top + seen.height / 2);
        if (!hit || !(control === hit || control.contains(hit)))
          problems.push(`cannot be reached on screen "${label}"`);
      }
      return problems;
    },
    { text: MIN_TEXT_PX, body: MIN_BODY_TEXT_PX, target: MIN_TARGET_PX },
  );

const expectAppearanceApplied = async (page: Page, appearance: Appearance) => {
  const html = page.locator("html");
  await expect(html, "the seeded app style did not take effect").toHaveAttribute("data-app-style", appearance.style);
  if (appearance.mode === "dark") await expect(html).toHaveClass(/\bdark\b/);
  else await expect(html).not.toHaveClass(/\bdark\b/);
  const scale = TEXT_SCALE_OPTIONS.find((option) => option.id === appearance.textScale)!.scale;
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--text-scale").trim()),
    "the seeded text size did not take effect",
  ).toBe(String(scale));
};

const checkSheet = async (page: Page, name: string) => {
  const sheet = page.getByTestId("connection-help-sheet");
  await expect(sheet, `${name}: the sheet did not open`).toBeVisible({ timeout: 15_000 });
  await settleAnimations(page);
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
  expect(await measureSheet(sheet), `${name}: problems`).toEqual([]);
};

test.describe("Connection help sheet in every screen size, style and text size", () => {
  let server: MockC64Server;

  test.beforeEach(async () => {
    const testInfo = test.info();
    disableTraceAssertions(testInfo, "Appearance coverage; trace assertions disabled.");
    allowWarnings(testInfo, "The C64 is deliberately unreachable.");
    server = await createMockC64Server({});
  });

  test.afterEach(async () => {
    await server.close();
  });

  for (const profile of PROFILES) {
    for (const { id: textScale } of TEXT_SCALE_OPTIONS) {
      for (const { style, mode } of STYLE_MODES) {
        const name = `first-setup-${profile}-${style}-${mode}-${textScale}`;
        test(`${profile}, ${style} ${mode}, ${textScale} text: the setup steps sheet reads well @layout`, async ({
          page,
        }) => {
          await applyAppearance(page, profile, { style, mode, textScale });
          await seedOfflineApp(page, server, { startupDiscoveryWindowMs: 500 });
          await applyOfflineMode(server, "timeout");
          const releaseSearch = await holdDeviceSearch(page);
          await page.goto("/", { waitUntil: "domcontentloaded" });

          await expectAppearanceApplied(page, { style, mode, textScale });
          await page.getByTestId("connection-help-setup-hint").click();
          await checkSheet(page, name);
          releaseSearch();
        });
      }
    }

    for (const { id: textScale } of TEXT_SCALE_OPTIONS) {
      const name = `finish-setup-${profile}-${textScale}`;
      test(`${profile}, ${textScale} text: the setup offer sheet reads well @layout`, async ({ page }) => {
        await applyAppearance(page, profile, { style: "cool-grey", mode: "dark", textScale });
        await setDeviceConfigItem(server, "Network Settings", "FTP File Service", "Disabled");
        await seedConnectedApp(page, server, { setupDeclined: false });
        await page.goto("/", { waitUntil: "domcontentloaded" });
        await expectConnected(page);

        await expect(page.getByTestId("connection-help-card")).toHaveAttribute("data-situation", "finish-setup");
        await expectAppearanceApplied(page, { style: "cool-grey", mode: "dark", textScale });
        await checkSheet(page, name);
        await saveCoverageFromPage(page, name);
      });
    }
  }
});
