/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { test, expect } from "@playwright/test";
import type { Page, TestInfo } from "@playwright/test";
import { saveCoverageFromPage } from "./withCoverage";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { seedUiMocks } from "./uiMocks";
import { assertNoUiIssues, finalizeEvidence, startStrictUiMonitoring } from "./testArtifacts";

const CPU_SLOWDOWN = 4;

test.describe("Default duration on a slow device", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  test.beforeEach(async ({ page }: { page: Page }, testInfo: TestInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    server = await createMockC64Server({});
    await seedUiMocks(page, server.baseUrl);
  });

  test.afterEach(async ({ page }: { page: Page }, testInfo: TestInfo) => {
    try {
      await saveCoverageFromPage(page, testInfo.title);
      await assertNoUiIssues(page, testInfo);
    } finally {
      await finalizeEvidence(page, testInfo);
      await server.close();
    }
  });

  test("keeps the time typed right after slider keys when the slider's delayed commit arrives", async ({
    page,
  }: {
    page: Page;
  }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
    await page.goto("/play");
    await page.getByTestId("play-section-toggle-playback-settings").click();

    const slider = page.getByTestId("duration-slider").getByRole("slider");
    const input = page.getByTestId("duration-input");
    await expect(slider).toBeVisible();
    await expect(input).toHaveValue("3:00");

    await slider.focus();
    await slider.press("ArrowRight");
    await slider.press("ArrowRight");
    await input.fill("3:45");
    await expect(input).toHaveValue("3:45");
    await input.blur();
    await expect(input).toHaveValue("3:45");
  });
});
