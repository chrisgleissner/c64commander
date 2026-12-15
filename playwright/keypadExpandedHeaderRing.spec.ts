/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { test, expect, type Page } from "@playwright/test";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { seedUiMocks } from "./uiMocks";
import { disableTraceAssertions } from "./traceUtils";
import { DISPLAY_PROFILE_VIEWPORTS, type DisplayProfileViewportId } from "./displayProfileViewports";
import { enableKeypad } from "./focusRing";

/** One side of a painted ring that an ancestor's overflow clip cuts off, in CSS px. */
type ClippedSide = { side: "top" | "right" | "bottom" | "left"; cutOffPx: number };
type RingReport = { header: string; open: boolean; clipped: ClippedSide[]; clippedBy: string[] };

/**
 * Walks the ring over Home with ArrowDown only. For each selected card header it measures the box
 * the ring paints (outline plus any hard-edged box-shadow, from computed style) and how much of it
 * lies outside an ancestor that clips its overflow. The walk stops at the page scroller, whose
 * vertical clip is the scrolling itself and is handled by scroll margins, not by the card.
 */
const walkCardHeaderRings = (page: Page, steps: number): Promise<RingReport[]> =>
  page.evaluate(async (stepCount) => {
    const hardShadowSpreads = (boxShadow: string): number[] => {
      if (boxShadow === "none") return [];
      const withoutColors = boxShadow.replace(/(rgba?|hsla?|color|oklab|oklch|lab|lch)\([^)]*\)/g, " ");
      return withoutColors.split(",").flatMap((layer) => {
        const [, , blur = 0, spread = 0] = layer.match(/-?\d*\.?\d+(?=px)/g)?.map(Number) ?? [];
        return blur === 0 ? [spread] : [];
      });
    };
    const paintedOutset = (element: HTMLElement): number => {
      const style = getComputedStyle(element);
      const outline =
        style.outlineStyle === "none" ? 0 : parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      return Math.max(outline, ...hardShadowSpreads(style.boxShadow));
    };
    const isScroller = (element: Element) => /auto|scroll/.test(getComputedStyle(element).overflowY);

    const reports = new Map<string, RingReport>();
    for (let step = 0; step < stepCount; step += 1) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 60));
      const selected = document.querySelector<HTMLElement>('[data-key-selected="true"]');
      if (!selected || !selected.matches("[data-section-id] button[aria-expanded]")) continue;
      const toggleId = selected.id;
      if (reports.has(toggleId)) continue;

      const ring = selected.getBoundingClientRect();
      const outset = paintedOutset(selected);
      const painted = {
        left: ring.left - outset,
        top: ring.top - outset,
        right: ring.right + outset,
        bottom: ring.bottom + outset,
      };
      const clipped: ClippedSide[] = [];
      const clippedBy: string[] = [];
      for (let ancestor = selected.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        const clip = ancestor.getBoundingClientRect();
        const border = (edge: "Left" | "Top" | "Right" | "Bottom") => parseFloat(style[`border${edge}Width`]);
        const visible = {
          left: clip.left + border("Left"),
          top: clip.top + border("Top"),
          right: clip.right - border("Right"),
          bottom: clip.bottom - border("Bottom"),
        };
        const clipsX = style.overflowX !== "visible";
        const clipsY = style.overflowY !== "visible" && !isScroller(ancestor);
        const label = `${ancestor.tagName.toLowerCase()}[${ancestor.getAttribute("data-testid") ?? ""}]`;
        const cuts: ClippedSide[] = [];
        if (clipsX && painted.left < visible.left) cuts.push({ side: "left", cutOffPx: visible.left - painted.left });
        if (clipsX && painted.right > visible.right)
          cuts.push({ side: "right", cutOffPx: painted.right - visible.right });
        if (clipsY && painted.top < visible.top) cuts.push({ side: "top", cutOffPx: visible.top - painted.top });
        if (clipsY && painted.bottom > visible.bottom)
          cuts.push({ side: "bottom", cutOffPx: painted.bottom - visible.bottom });
        for (const cut of cuts) {
          if (cut.cutOffPx > 0.5) {
            clipped.push(cut);
            clippedBy.push(label);
          }
        }
        if (isScroller(ancestor)) break;
      }
      reports.set(toggleId, {
        header: toggleId,
        open: selected.getAttribute("aria-expanded") === "true",
        clipped,
        clippedBy,
      });
    }
    return [...reports.values()];
  }, steps);

for (const profileId of ["compact", "medium"] as const satisfies readonly DisplayProfileViewportId[]) {
  test.describe(`Keypad ring around expanded card headers at ${profileId}`, () => {
    let server: Awaited<ReturnType<typeof createMockC64Server>>;

    test.beforeEach(async ({ page }, testInfo) => {
      disableTraceAssertions(testInfo, "Ring geometry only; trace assertions disabled.");
      server = await createMockC64Server({});
      await seedUiMocks(page, server.baseUrl);
      await enableKeypad(page);
      const { viewport, override } = DISPLAY_PROFILE_VIEWPORTS[profileId];
      await page.addInitScript((displayOverride) => {
        localStorage.setItem("c64u_display_profile_override", displayOverride);
      }, override);
      await page.setViewportSize(viewport);
    });

    test.afterEach(async () => {
      await server.close();
    });

    test("the ring on an expanded Home card header is painted whole, on all four sides, inside every clipping ancestor", async ({
      page,
    }) => {
      await page.goto("/");
      await expect(page.getByTestId("app-shell")).toHaveAttribute("data-launch-phase", "app-ready");
      await expect(page.getByTestId("home-cpu-summary")).toHaveAttribute("data-open", "true");
      await page.waitForTimeout(500);

      const reports = await walkCardHeaderRings(page, 60);

      const cpuHeader = reports.find((report) => report.header === "home-section-toggle-cpu-ram");
      expect(cpuHeader, "the walk reached the CPU & RAM header").toBeDefined();
      expect(reports.filter((report) => report.open).length).toBeGreaterThan(0);
      const cut = reports.flatMap((report) =>
        report.clipped.map(
          (clip, index) =>
            `${report.header}: ${clip.side} edge cut off by ${clip.cutOffPx.toFixed(1)} px (${report.clippedBy[index]})`,
        ),
      );
      expect(cut).toEqual([]);
    });
  });
}
