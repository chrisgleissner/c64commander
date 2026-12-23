/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { test, expect } from "@playwright/test";
import type { Page, Request } from "@playwright/test";
import { createMockC64Server } from "../tests/mocks/mockC64Server";
import { seedUiMocks } from "./uiMocks";
import { saveCoverageFromPage } from "./withCoverage";
import { pageCausedDelaysMs, recordMainThread } from "./mainThreadDelay";
import { assertNoUiIssues, finalizeEvidence, startStrictUiMonitoring } from "./testArtifacts";

/**
 * Real-browser wire-level verification of the Remote Input key-hold
 * architecture (see useKeyboardHoldDispatch/useRemoteInputSession):
 *
 *  - rapid taps of the same key, rapid taps of different keys, holding one
 *    or more keys while tapping/releasing others - each must reach the mock
 *    device as the correct press/release `machine:input` calls, in order,
 *    through a REAL Chromium event loop and REAL fetch (jsdom-based unit
 *    tests can prove the state machine but not the actual browser dispatch
 *    path).
 *  - press-to-REST-dispatch latency stays under budget, read from the
 *    in-page `window.__c64uRemoteInputLatency` instrumentation (real
 *    `performance.now()` timestamps taken inside the browser's own JS, so
 *    the number is not polluted by Playwright/CDP round-trip overhead).
 *
 * This does not (and cannot, from a desktop browser against a mock server)
 * prove real network/device round-trip latency - that is the real-hardware
 * HIL verification (Pixel 4 + real U64/C64U over Wi-Fi) layered on top of
 * this.
 *
 * The latency budget applies to the part of the delay that the page causes
 * (see mainThreadDelay.ts): idle waits plus the CPU time of the main thread,
 * including the React render of all ~60 keys that each press triggers. It
 * leaves out the time the main thread waits for a processor or for another
 * thread. Per-key memoization would lower the render share.
 */

const SOFTWARE_LATENCY_BUDGET_MS = 20;

const waitForConnected = async (page: Page) => {
  await expect(page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge")).toHaveAttribute(
    "data-connection-state",
    "REAL_CONNECTED",
    { timeout: 10000 },
  );
};

type MachineInputCall = {
  atMs: number;
  events: Array<{ kind: string; inputs?: string[]; transition?: string }>;
};

const isMachineInputRequest = (request: Request) =>
  request.method() === "POST" && new URL(request.url()).pathname === "/v1/machine:input";

test.describe("Remote Input key-press latency and combinatorial wire coverage", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;
  let machineInputCalls: MachineInputCall[];

  test.beforeEach(async ({ page }, testInfo) => {
    await startStrictUiMonitoring(page, testInfo);
    server = await createMockC64Server();
    await seedUiMocks(page, server.baseUrl);

    machineInputCalls = [];
    page.on("request", (request) => {
      if (!isMachineInputRequest(request)) return;
      const body = request.postDataJSON() as { events?: MachineInputCall["events"] } | undefined;
      machineInputCalls.push({ atMs: Date.now(), events: body?.events ?? [] });
    });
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

  const openKeysTab = async (page: Page) => {
    await page.goto("/");
    await waitForConnected(page);
    await page.getByTestId("home-machine-inline-openRemoteInput").click();
    await expect(page.getByTestId("remote-input-sheet")).toBeVisible();
    await page.getByTestId("remote-input-mode-type").click();
    await expect(page.getByTestId("remote-input-type-keyboard")).toBeVisible();
    // Switching to the Keys tab itself issues its own release_all (any
    // held joystick input must be released when leaving joystick mode) -
    // drop that noise so tests only see the machine:input calls THEY cause.
    machineInputCalls.length = 0;
  };

  const getLatencySamples = (page: Page) =>
    page.evaluate(() => window.__c64uRemoteInputLatency?.getSamples().slice() ?? []);

  const medianMs = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

  const clearLatencySamples = (page: Page) => page.evaluate(() => window.__c64uRemoteInputLatency?.clear());

  const allEvents = () => machineInputCalls.flatMap((call) => call.events);

  // The app sends a click as one `tap` when the release arrives before the leading-edge flush, and as a `press`
  // and a `release` when it arrives later. Playwright sends the two halves separately, so a busy host decides which.
  const completedTaps = () => {
    const taps: MachineInputCall["events"] = [];
    for (const event of allEvents()) {
      const held = taps.at(-1);
      if (event.transition === "release" && held?.transition === "press" && `${held.inputs}` === `${event.inputs}`) {
        taps[taps.length - 1] = { ...held, transition: "tap" };
      } else {
        taps.push(event);
      }
    }
    return taps;
  };
  const describeEvent = (event: MachineInputCall["events"][number]) => `${event.transition}:${event.inputs?.join("+")}`;

  test("rapidly taps the same key many times without dropping or duplicating taps", async ({ page }) => {
    await openKeysTab(page);
    await clearLatencySamples(page);

    for (let i = 0; i < 15; i += 1) {
      await page.getByTestId("remote-input-key-a").click();
    }

    await expect.poll(() => completedTaps().map(describeEvent), { timeout: 5000 }).toEqual(Array(15).fill("tap:a"));
  });

  test("rapidly taps many different keys without cross-contaminating each other's taps", async ({ page }) => {
    await openKeysTab(page);
    await clearLatencySamples(page);

    const keys = ["a", "b", "c", "d", "e"];
    for (const key of keys) {
      await page.getByTestId(`remote-input-key-${key}`).click();
    }

    await expect
      .poll(() => completedTaps().map(describeEvent), { timeout: 5000 })
      .toEqual(keys.map((key) => `tap:${key}`));
  });

  test("holds SHIFT down with one finger while tapping another key with a second finger, producing a real simultaneous chord", async ({
    page,
  }) => {
    await openKeysTab(page);
    await clearLatencySamples(page);

    // Two independent pointerIds, exactly like two real fingers: a single
    // shared mouse pointer can't represent "hold X, tap Y" at all (pointer
    // capture on X would redirect Y's events back to X), so this uses
    // dispatchEvent with distinct pointerIds rather than page.mouse.
    const shiftKey = page.getByTestId("remote-input-key-shift");
    const aKey = page.getByTestId("remote-input-key-a");
    const pointerInit = (pointerId: number) => ({
      pointerId,
      bubbles: true,
      cancelable: true,
      isPrimary: true,
      pointerType: "touch",
    });

    await shiftKey.dispatchEvent("pointerdown", pointerInit(1));
    await expect.poll(() => allEvents().length, { timeout: 5000 }).toBeGreaterThanOrEqual(1);
    expect(allEvents()).toEqual([{ kind: "keyboard", inputs: ["left_shift"], transition: "press" }]);

    // While SHIFT is still physically held (finger 1), tap "a" with a second
    // finger. A fast tap's press+release collapses into a single `tap` event
    // (see collapseTransientKeyboardTaps) - a literal press+release pair
    // applies with no real delay on the firmware and is not reliably visible
    // to the C64 (see the machine:input HIL research). Fire both dispatches
    // without awaiting in between - each dispatchEvent() call is its own
    // Playwright/CDP round trip, and awaiting sequentially reintroduces a
    // real gap a genuine fast tap would not have.
    await Promise.all([
      aKey.dispatchEvent("pointerdown", pointerInit(2)),
      aKey.dispatchEvent("pointerup", pointerInit(2)),
    ]);
    await expect
      .poll(() => completedTaps().map(describeEvent), { timeout: 5000 })
      .toEqual(["press:left_shift", "tap:a"]);

    await shiftKey.dispatchEvent("pointerup", pointerInit(1));
    await expect
      .poll(() => completedTaps().map(describeEvent), { timeout: 5000 })
      .toEqual(["press:left_shift", "tap:a", "release:left_shift"]);
  });

  test(`keeps median press-to-dispatch latency under ${SOFTWARE_LATENCY_BUDGET_MS}ms in a real browser across 50 discrete presses`, async ({
    page,
  }, testInfo) => {
    // 50 samples (not 20) and gating on the MEDIAN, not p95: a shared,
    // resource-contended CI/dev machine routinely produces a handful of
    // single-sample outliers (one slow GC pause, one delayed paint) that
    // swing a 20-sample p95 by 2-3x run to run without reflecting a real
    // regression - the median is far more resistant to exactly that noise
    // while still catching a genuine systemic slowdown.
    await openKeysTab(page);
    await clearLatencySamples(page);

    const keys = ["a", "b", "c", "d", "e"];
    const events = await recordMainThread(page, async () => {
      for (let i = 0; i < 50; i += 1) {
        await page.getByTestId(`remote-input-key-${keys[i % keys.length]}`).click();
      }
      await expect.poll(() => allEvents().length, { timeout: 10000 }).toBeGreaterThanOrEqual(50);
    });

    const samples = await getLatencySamples(page);
    expect(samples.length, "latency samples recorded by the app").toBeGreaterThanOrEqual(50);
    const delaysMs = pageCausedDelaysMs(
      events,
      samples.map(({ atMs, latencyMs }) => ({ startMs: atMs - latencyMs, endMs: atMs })),
    );
    const medianDelayMs = medianMs(delaysMs);
    const medianElapsedMs = medianMs(samples.map((sample) => sample.latencyMs));
    const summary = `median of ${samples.length} presses: ${medianDelayMs.toFixed(1)}ms caused by the page, ${medianElapsedMs.toFixed(1)}ms elapsed`;
    console.log(`Remote Input press-to-dispatch, ${summary}`);
    await testInfo.attach("press-to-dispatch.json", {
      body: JSON.stringify({ medianDelayMs, medianElapsedMs, delaysMs, samples }, null, 2),
      contentType: "application/json",
    });
    expect(medianDelayMs, summary).toBeLessThan(SOFTWARE_LATENCY_BUDGET_MS);
  });
});
