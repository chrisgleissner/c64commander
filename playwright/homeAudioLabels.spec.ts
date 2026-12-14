/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { test, expect } from "@playwright/test";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { seedUiMocks } from "./uiMocks";
import { disableTraceAssertions } from "./traceUtils";
import { DISPLAY_PROFILE_VIEWPORTS, DISPLAY_PROFILE_VIEWPORT_SEQUENCE } from "./displayProfileViewports";

/*
 * The Audio card's SID shaping rows read "Reson", "Digis" and "Cap", and the keypad guidance bar
 * repeated them. They now carry the device's own item names, each whole on the 320 px screen.
 */
test("the Audio card names each SID shaping setting in full on the compact screen @layout", async ({
  page,
}, testInfo) => {
  disableTraceAssertions(testInfo, "Audio card labels only.");
  const server = await createMockC64Server({});
  await seedUiMocks(page, server.baseUrl);
  await page.addInitScript(() => localStorage.setItem("c64u_display_profile_override", "compact"));
  await page.setViewportSize(DISPLAY_PROFILE_VIEWPORTS.compact.viewport);
  try {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const main = page.locator('[data-slot-active="true"]');
    const toggle = main.locator("#home-section-toggle-audio");
    await toggle.waitFor({ timeout: 20_000 });
    await toggle.scrollIntoViewIfNeeded();
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    const triggers = main.locator('[data-testid^="home-sid-shaping-"][role="combobox"]');
    await expect(triggers.first()).toBeVisible({ timeout: 20_000 });

    const labels = await triggers.evaluateAll((elements) =>
      elements.map((trigger) => {
        const label = document.getElementById(trigger.getAttribute("aria-labelledby") ?? "") as HTMLElement;
        const card = trigger.closest("section, [data-section-label]") as HTMLElement | null;
        const labelBox = label.getBoundingClientRect();
        const cardBox = card?.getBoundingClientRect();
        return {
          text: label.textContent ?? "",
          whole: label.scrollWidth <= label.clientWidth + 0.5,
          insideCard: cardBox ? labelBox.right <= cardBox.right + 0.5 && labelBox.left >= cardBox.left - 0.5 : true,
        };
      }),
    );
    const texts = labels.map((label) => label.text);
    for (const abbreviation of ["Reson", "Digis", "Cap", "Wave", "Resistor"]) expect(texts).not.toContain(abbreviation);
    expect(texts).toEqual(expect.arrayContaining(["Filter Resonance", "Digis Level", "Capacitors"]));
    for (const label of labels) expect(label, label.text).toMatchObject({ whole: true, insideCard: true });
  } finally {
    await server.close();
  }
});

const SYSTEM_INFO_VALUE_TEST_IDS = [
  "home-system-device",
  "home-system-firmware",
  "home-system-git",
  "home-system-build-time",
  "home-system-fpga",
  "home-system-core",
  "home-system-core-id",
] as const;

for (const profileId of DISPLAY_PROFILE_VIEWPORT_SEQUENCE) {
  const { viewport, override } = DISPLAY_PROFILE_VIEWPORTS[profileId];

  test(`shows every System info value whole, including the full build time, at the ${profileId} display profile (${viewport.width}x${viewport.height}) @layout`, async ({
    page,
  }, testInfo) => {
    disableTraceAssertions(testInfo, "System info layout only.");
    const server = await createMockC64Server({});
    await seedUiMocks(page, server.baseUrl);
    await page.addInitScript((profileOverride) => {
      localStorage.setItem("c64u_display_profile_override", profileOverride);
    }, override);
    await page.setViewportSize(viewport);
    try {
      await page.goto("/", { waitUntil: "domcontentloaded" });
      const toggle = page.getByTestId("home-system-info-toggle");
      await toggle.waitFor({ timeout: 20_000 });
      await toggle.scrollIntoViewIfNeeded();
      if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();

      const section = page.getByTestId("home-system-info");
      for (const testId of SYSTEM_INFO_VALUE_TEST_IDS) {
        const value = section.getByTestId(testId);
        await expect(value, testId).toBeVisible({ timeout: 20_000 });
        const metrics = await value.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const sectionBox = (
            element.closest('[data-testid="home-system-info"]') as HTMLElement
          ).getBoundingClientRect();
          return {
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
            textOverflow: getComputedStyle(element).textOverflow,
            right: box.right,
            left: box.left,
            sectionRight: sectionBox.right,
            sectionLeft: sectionBox.left,
          };
        });
        expect(metrics.scrollWidth, `${testId} scrollWidth exceeds clientWidth`).toBeLessThanOrEqual(
          metrics.clientWidth + 1,
        );
        expect(metrics.textOverflow, `${testId} truncates with an ellipsis`).not.toBe("ellipsis");
        expect(metrics.right, `${testId} extends past the right edge of the section`).toBeLessThanOrEqual(
          metrics.sectionRight + 1,
        );
        expect(metrics.left, `${testId} starts before the left edge of the section`).toBeGreaterThanOrEqual(
          metrics.sectionLeft - 1,
        );
      }
      await expect(section.getByTestId("home-system-build-time")).toHaveText(
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC$/,
      );
    } finally {
      await server.close();
    }
  });
}
