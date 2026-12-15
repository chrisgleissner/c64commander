/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { expect, type Locator, type Page } from "@playwright/test";
import { variant } from "../src/generated/variant";
import type { SituationId } from "../src/lib/connection/connectionHelp";
import { getConnectionHelpCopy, type ConnectionHelpCopy } from "../src/lib/connection/connectionHelpCopy";
import type { MockC64Server } from "../tests/mocks/mockC64Server";
import { seedUiMocks } from "./uiMocks";

/**
 * Shared setup for the connection help specs: an app that cannot reach its C64, in each of the
 * ways the mock server can fail, and the checks that apply to every card.
 */

/** How the mock C64 misbehaves. Each mode is one way a real network or device lets the app down. */
export type OfflineMode = "refused" | "timeout" | "not-ultimate-404" | "not-ultimate-html-200";

export const WEB_PROBE_TIMEOUT_MS = 500;

/** Longer than any request timeout the app uses, so a "timeout" C64 never answers within one. */
const TIMEOUT_LATENCY_MS = 30_000;

const ANY_PATH = /.*/;

export const applyOfflineMode = async (server: MockC64Server, mode: OfflineMode) => {
  switch (mode) {
    case "refused":
      await server.close();
      return;
    case "timeout":
      server.setFaultMode("timeout");
      server.setLatencyMs(TIMEOUT_LATENCY_MS);
      return;
    case "not-ultimate-404":
      server.setRouteOverrides([{ pathPattern: ANY_PATH, status: 404 }]);
      return;
    case "not-ultimate-html-200":
      server.setRouteOverrides([
        { pathPattern: ANY_PATH, status: 200, html: "<html><body>Router login</body></html>" },
      ]);
      return;
  }
};

type SeedOfflineOptions = {
  /** The saved device answered the app once before, which is what the "remote control on again" card needs. */
  knownGoodBefore?: boolean;
  /** Keeps the first automatic search running, so the setup hint stays on screen. */
  startupDiscoveryWindowMs?: number;
};

/** Seeds the app so that its selected C64 is the mock server, with the connection help inputs set as asked. */
export const seedOfflineApp = async (
  page: Page,
  server: MockC64Server,
  { knownGoodBefore = false, startupDiscoveryWindowMs }: SeedOfflineOptions = {},
) => {
  const { hostname, port } = new URL(server.baseUrl);
  await seedUiMocks(page, server.baseUrl);
  await page.addInitScript(
    (seed: {
      hostname: string;
      port: number;
      knownGoodBefore: boolean;
      probeTimeoutMs: number;
      windowMs: number | null;
    }) => {
      localStorage.setItem("c64u_demo_mode_enabled", "0");
      localStorage.removeItem("c64u_automatic_demo_mode_enabled");
      localStorage.setItem("c64u_discovery_probe_timeout_ms", String(seed.probeTimeoutMs));
      if (seed.windowMs !== null) localStorage.setItem("c64u_startup_discovery_window_ms", String(seed.windowMs));
      if (!seed.knownGoodBefore) return;
      localStorage.setItem(
        "c64u_saved_devices:v1",
        JSON.stringify({
          version: 1,
          selectedDeviceId: "device-a",
          devices: [
            {
              id: "device-a",
              name: "Workshop",
              nameSource: "USER",
              host: seed.hostname,
              httpPort: seed.port,
              ftpPort: 21,
              telnetPort: 23,
              lastSuccessfulConnectionAt: "2026-01-01T00:00:00.000Z",
              lastUsedAt: null,
              hasPassword: false,
            },
          ],
          summaries: {},
          summaryLru: [],
          hasEverHadMultipleDevices: false,
        }),
      );
    },
    {
      hostname,
      port: Number(port),
      knownGoodBefore,
      probeTimeoutMs: WEB_PROBE_TIMEOUT_MS,
      windowMs: startupDiscoveryWindowMs ?? null,
    },
  );
};

/** The words a card is written in: the same strings the app renders, for this build's variant. */
export const connectionHelpCopy = (situation: SituationId): ConnectionHelpCopy =>
  getConnectionHelpCopy(situation, { variant: variant.appId, platform: "web" });

export const FORBIDDEN_WORDS = /\b(HTTP|REST|FTP|Telnet|IP|host|socket|timeout|timed out|error|404|403|500|WebView)\b/i;
const DEVICE_MENU_ITEM_NAMES = ["FTP File Service", "Telnet Remote Menu Service", "Web Remote Control Service"];

/** Device menu item names are allowed because the user has to find them in the C64's own menu. */
export const forbiddenWordsIn = (text: string) =>
  DEVICE_MENU_ITEM_NAMES.reduce((rest, name) => rest.replaceAll(name, ""), text).match(FORBIDDEN_WORDS)?.[0] ?? null;

export const expectNoForbiddenWords = async (surface: Locator, label: string) => {
  const text = await surface.innerText();
  expect(text.trim().length, `${label} has no visible text`).toBeGreaterThan(0);
  expect(forbiddenWordsIn(text), `${label} shows a technical word:\n${text}`).toBeNull();
};

export const connectionHelpCard = (page: Page, prefix: string) =>
  page.getByTestId(prefix ? `${prefix}-connection-help-card` : "connection-help-card");

/** The card carries its own title, except inside the sheet, where the sheet header does; pass that as `title`. */
export const expectSituation = async (
  card: Locator,
  situation: SituationId,
  { timeout = 30_000, title = card.locator("h3") }: { timeout?: number; title?: Locator } = {},
) => {
  await expect(card).toHaveAttribute("data-situation", situation, { timeout });
  await expect(title).toHaveText(connectionHelpCopy(situation).title);
};

/** Closes the startup dialog the way a user does, so the card on Home underneath can be read. */
export const dismissStartupDialog = async (page: Page) => {
  const dismiss = page.getByTestId("startup-device-discovery-dismiss");
  await expect(dismiss).toBeVisible({ timeout: 30_000 });
  await dismiss.click();
  await expect(dismiss).toBeHidden();
};

const DECLINED_SETUP_OFFER = JSON.stringify({ "TEST-123": "declined" });

/** Seeds a reachable mock C64. Setup is declined, so the app does not open the connection help sheet by itself. */
export const seedConnectedApp = async (page: Page, server: MockC64Server, { setupDeclined = true } = {}) => {
  await seedUiMocks(page, server.baseUrl);
  await page.addInitScript(
    (seed: { consent: string | null }) => {
      localStorage.setItem("c64u_demo_mode_enabled", "0");
      localStorage.removeItem("c64u_automatic_demo_mode_enabled");
      if (seed.consent) localStorage.setItem("c64u_repair_consent", seed.consent);
      else localStorage.removeItem("c64u_repair_consent");
    },
    { consent: setupDeclined ? DECLINED_SETUP_OFFER : null },
  );
};

export const expectConnected = async (page: Page) => {
  const badge = page.locator('[data-panel-position="1"]').getByTestId("unified-health-badge");
  await expect(badge).toHaveAttribute("data-connection-state", "REAL_CONNECTED", { timeout: 30_000 });
};

/** Sets one device setting the way the C64's own menu would, before the app connects. */
export const setDeviceConfigItem = async (server: MockC64Server, category: string, item: string, value: string) => {
  const url = `${server.baseUrl}/v1/configs/${encodeURIComponent(category)}/${encodeURIComponent(item)}?value=${encodeURIComponent(value)}`;
  const response = await fetch(url, { method: "PUT" });
  if (!response.ok) throw new Error(`Could not set ${category} / ${item} to ${value}: HTTP ${response.status}`);
};

/**
 * Keeps the first automatic search running, which is what the setup hint is shown during. A browser has
 * nothing to scan, so the search otherwise ends at once; its web plugin loads lazily, so holding that
 * chunk back holds the search. Call the returned function to let it finish.
 */
export const holdDeviceSearch = async (page: Page): Promise<() => void> => {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/deviceDiscovery.web-*.js", async (route) => {
    await released;
    await route.continue();
  });
  return release;
};
