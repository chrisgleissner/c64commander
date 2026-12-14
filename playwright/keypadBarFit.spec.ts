/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/*
 * The keypad edition's key bar names each soft key's action beside a picture of the key. These
 * tests need that edition's build, so the default build skips them:
 *   APP_VARIANT=c64u-remote VITE_ENABLE_TEST_PROBES=1 npm run build
 *   PLAYWRIGHT_SKIP_BUILD=1 npx playwright test playwright/keypadBarFit.spec.ts
 */

import { test, expect, type Page } from "@playwright/test";
import { DISPLAY_PROFILE_VIEWPORTS, type DisplayProfileViewportId } from "./displayProfileViewports";
import { TEXT_SCALE_OPTIONS } from "../src/lib/textScale";
import { OK_KEY_WORDS } from "../src/lib/input/guidance";
import { GENERIC_KEY_LABELS } from "../src/lib/variant/keyLabels";

const MIN_TEXT_PX = 14;
/** Below one 1/64 px layout unit: floating-point noise, drawn without an ellipsis. */
const LAYOUT_NOISE_PX = 0.01;
const longest = (words: readonly string[]) => words.reduce((a, b) => (b.length > a.length ? b : a));
const WIDEST = {
  left: longest([GENERIC_KEY_LABELS.backWord, GENERIC_KEY_LABELS.closeWord, "Done", "Leave app"]),
  center: longest([...OK_KEY_WORDS, "Select", "Done"]),
  right: longest([GENERIC_KEY_LABELS.menuWord, GENERIC_KEY_LABELS.deleteWord]),
};

const openBar = async (page: Page, profile: DisplayProfileViewportId, textScale: string) => {
  const { viewport, override } = DISPLAY_PROFILE_VIEWPORTS[profile];
  await page.addInitScript(
    ([displayOverride, scale]) => {
      localStorage.setItem("c64u_feature_flag:keypad_input_enabled", "1");
      localStorage.setItem("c64u_display_profile_override", displayOverride);
      localStorage.setItem("c64u_text_scale", scale);
    },
    [override, textScale],
  );
  await page.setViewportSize(viewport);
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toHaveAttribute("data-launch-phase", "app-ready");
  await page.keyboard.press("ArrowDown");
  const bar = page.getByTestId("keypad-guidance-bar");
  await expect(bar).toHaveAttribute("data-visible", "true");
  const layout = await bar.getAttribute("data-layout");
  test.skip(layout !== "soft-keys", "needs the keypad edition's build");
  await expect(bar.locator('svg[data-part="key"]')).toHaveCount(3);
  return bar;
};

/** Exact text widths: the browser adds an ellipsis for any fraction of a pixel of overflow. */
const cutOrSmallWords = (page: Page) =>
  page.evaluate(
    ({ minPx, noisePx }) => {
      const textWidth = (element: HTMLElement) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect().width;
      };
      return Array.from(
        document.querySelectorAll<HTMLElement>(".keypad-guidance-key:not([hidden]) .keypad-guidance-action"),
      )
        .filter(
          (action) =>
            textWidth(action) - action.getBoundingClientRect().width >= noisePx ||
            Number.parseFloat(getComputedStyle(action).fontSize) < minPx,
        )
        .map((action) => `${action.textContent} (${textWidth(action)}/${action.getBoundingClientRect().width} px)`);
    },
    { minPx: MIN_TEXT_PX, noisePx: LAYOUT_NOISE_PX },
  );

for (const profile of Object.keys(DISPLAY_PROFILE_VIEWPORTS) as DisplayProfileViewportId[]) {
  for (const { id: textScale } of TEXT_SCALE_OPTIONS) {
    test.describe(`key bar at ${profile}, ${textScale} text`, () => {
      test("the widest words fit whole without a picture, so no word ever needs an ellipsis", async ({ page }) => {
        await openBar(page, profile, textScale);
        await page.evaluate((widest) => {
          for (const side of ["left", "center", "right"] as const) {
            const key = document.querySelector<HTMLElement>(`.keypad-guidance-key[data-soft="${side}"]`)!;
            key.hidden = false;
            key.querySelector<HTMLElement>(".keypad-guidance-action")!.textContent = widest[side];
          }
          document.querySelector('[data-testid="keypad-guidance-bar"]')!.setAttribute("data-picture", "none");
        }, WIDEST);

        expect(await cutOrSmallWords(page)).toEqual([]);
      });
    });
  }
}
