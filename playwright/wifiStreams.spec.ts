/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import fs from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { createMockC64Server, type MockC64ServerOptions } from "../tests/mocks/mockC64Server";
import { seedUiMocks } from "./uiMocks";
import { disableTraceAssertions } from "./traceUtils";
import { STUB_RECEIVER, installLiveViewStreamStub, setStubLink } from "./liveViewStreamStub";

test.describe("Live View over Wi-Fi", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  const openHome = async (page: Page, options: MockC64ServerOptions, link: "ethernet" | "wifi" = "wifi") => {
    server = await createMockC64Server({}, {}, options);
    await seedUiMocks(page, server.baseUrl);
    await installLiveViewStreamStub(page, { link });
    await page.goto("/");
  };
  const activeSlot = (page: Page) => page.locator('[data-slot-active="true"]');
  const card = (page: Page) => activeSlot(page).getByTestId("live-view-card");
  const watch = async (page: Page) => {
    const toggle = activeSlot(page).getByTestId("home-section-toggle-live-view");
    await expect(toggle).toBeVisible({ timeout: 30_000 });
    await toggle.scrollIntoViewIfNeeded();
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await card(page).getByTestId("av-video-toggle").click();
  };
  const starts = () =>
    server.requests
      .filter(({ url }) => /streams\/\w+:start/.test(url))
      .map(({ url }) => new URL(url, "http://c64").pathname + new URL(url, "http://c64").search);

  test.beforeEach(async ({ page }, testInfo) => {
    disableTraceAssertions(testInfo, "Live View over Wi-Fi; the stream calls depend on timing.");
    await page.setViewportSize({ width: 393, height: 851 });
  });

  test.afterEach(async () => {
    await server.close();
  });

  test("Automatic uses Ethernet when the C64 has a cable", async ({ page }) => {
    await openHome(page, {}, "ethernet");
    await watch(page);
    await expect(card(page).getByTestId("av-mirror-link")).toHaveText("Ethernet");
    expect(starts().every((url) => url.startsWith("/v1/streams/video:start?"))).toBe(true);
  });

  test("Automatic turns to Wi-Fi without a cable and shows the picture", async ({ page }) => {
    await openHome(page, { ethernetLink: false });
    await watch(page);
    await expect(card(page).getByTestId("av-mirror-link")).toHaveText("Wi-Fi");
    await expect(card(page).getByTestId("av-video-toggle")).toHaveText(/Watching/);
    expect(starts().at(-1)).toBe(
      `/v1/streams/video:start_wifi?ip=${encodeURIComponent(`${STUB_RECEIVER}:11010`)}&frame_interval=1&palette=0`,
    );
    // The picture of the shared vectors has text on it, so its canvas cannot be one color.
    await expect
      .poll(() =>
        card(page)
          .locator("canvas")
          .first()
          .evaluate((canvas: HTMLCanvasElement) => {
            const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
            return new Set(new Uint32Array(data.buffer)).size;
          }),
      )
      .toBeGreaterThan(1);
  });

  test("a cable that is pulled while Live View runs moves it to Wi-Fi", async ({ page }) => {
    await openHome(page, {}, "ethernet");
    await watch(page);
    await expect(card(page).getByTestId("av-mirror-link")).toHaveText("Ethernet");
    server.setEthernetLink(false);
    await setStubLink(page, "none");
    await expect.poll(() => starts().some((url) => url.includes("start_wifi")), { timeout: 40_000 }).toBe(true);
    await setStubLink(page, "wifi");
    await expect(card(page).getByTestId("av-mirror-link")).toHaveText("Wi-Fi", { timeout: 20_000 });
    await expect(card(page).getByTestId("av-video-toggle")).toHaveText(/Watching/);
  });

  test("a stream that another receiver has is taken over only when the user says so", async ({ page }) => {
    await openHome(page, { ethernetLink: false, wifiStreamsHeldBy: "192.0.2.77" });
    await watch(page);
    await expect(card(page).getByTestId("av-mirror-error")).toContainText("192.0.2.77");
    expect(starts().some((url) => url.includes("start_wifi"))).toBe(false);
    await card(page).getByTestId("av-mirror-take-over").click();
    await expect(card(page).getByTestId("av-mirror-link")).toHaveText("Wi-Fi");
  });

  test("a takeover that fails says that the other stream has ended", async ({ page }) => {
    await openHome(page, { ethernetLink: false, wifiStreamsHeldBy: "192.0.2.77", wifiStartFails: true });
    await watch(page);
    await card(page).getByTestId("av-mirror-take-over").click();
    await expect(card(page).getByTestId("av-mirror-error")).toContainText("ended the stream to 192.0.2.77");
    await expect(card(page).getByTestId("av-mirror-take-over")).toHaveCount(0);
  });

  for (const wifiStreams of ["unsupported", "missing"] as const) {
    test(`one message and no further attempts when Wi-Fi streams are ${wifiStreams}`, async ({ page }) => {
      await openHome(page, { ethernetLink: false, wifiStreams });
      await watch(page);
      await expect(card(page).getByTestId("av-mirror-error")).toHaveCount(1);
      const count = starts().length;
      await page.waitForTimeout(3_000);
      expect(starts()).toHaveLength(count);
    });
  }

  test("the settings choose the connection and the options over Wi-Fi", async ({ page }) => {
    await openHome(page, {});
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    const link = activeSlot(page).getByTestId("settings-stream-link");
    const section = page.getByRole("button", { name: /Launching, Live View streaming/ });
    await expect(section).toBeVisible({ timeout: 30_000 });
    if ((await section.getAttribute("aria-expanded")) !== "true") await section.click();
    await expect(link).toHaveText("Automatic");
    await link.click();
    await page.getByRole("option", { name: "Ethernet" }).click();
    await expect(activeSlot(page).getByTestId("settings-stream-wifi-frame-interval")).toHaveCount(0);
    await link.click();
    await page.getByRole("option", { name: "Wi-Fi" }).click();
    await activeSlot(page).getByTestId("settings-stream-wifi-frame-interval").click();
    await page.getByRole("option", { name: "Every 2nd picture" }).click();
    await activeSlot(page).getByTestId("settings-stream-wifi-palette").click();
    await page.goto("/");
    await watch(page);
    await expect(card(page).getByTestId("av-mirror-link")).toHaveText("Wi-Fi");
    expect(starts().at(-1)).toContain("frame_interval=2&palette=1");
  });

  test("Photo on Home takes a screenshot without a stream and saves it", async ({ page }) => {
    await openHome(page, {});
    const download = page.waitForEvent("download");
    await activeSlot(page).getByRole("button", { name: "Photo of the C64 screen" }).click();
    const file = await download;
    expect(starts()).toHaveLength(0);
    expect(file.suggestedFilename()).toMatch(/^c64-screen-\d{8}-\d{6}\.png$/);
    const bytes = fs.readFileSync((await file.path())!);
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1536, 1088]); // enlarged four times
    await page.getByTestId("screenshot-thumbnail").getByRole("button", { name: "Open the screenshot" }).click();
    const dialog = page.getByTestId("screenshot-dialog");
    await expect(dialog.getByTestId("screenshot-preview")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("Photo starts the stream for one picture on firmware without screenshots", async ({ page }) => {
    await openHome(page, { screenshot: false, ethernetLink: false });
    await activeSlot(page).getByRole("button", { name: "Photo of the C64 screen" }).click();
    await expect(page.getByTestId("screenshot-thumbnail")).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => server.requests.some(({ url }) => url.includes("video:stop_wifi"))).toBe(true);
  });
});
