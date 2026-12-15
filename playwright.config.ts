/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { defineConfig, devices as playwrightDevices } from "@playwright/test";
import os from "os";

const coverageEnv = process.env.VITE_COVERAGE ? "VITE_COVERAGE=true " : "";
const probeEnv = "VITE_ENABLE_TEST_PROBES=1 ";
const skipBuild = process.env.PLAYWRIGHT_SKIP_BUILD === "1";
const explicitWorkers = process.env.PLAYWRIGHT_WORKERS?.trim();
const parsedWorkers = explicitWorkers && /^[0-9]+$/.test(explicitWorkers) ? Number(explicitWorkers) : undefined;
import { TOUR_STATE_KEY, TOUR_TAKEN_STATE, WELCOME_DONE_STATE, WELCOME_STATE_KEY } from "./playwright/tourState";

const serverPort = Number(process.env.PLAYWRIGHT_PORT ?? "4173");
const cpuCount = os.cpus().length;
const defaultWorkers = process.env.CI === "true" ? Math.min(4, Math.max(1, cpuCount)) : 1;
const resolvedWorkers = parsedWorkers ?? defaultWorkers;
const previewCommand = `${coverageEnv}${probeEnv}npm run preview -- --host 127.0.0.1 --port ${serverPort}`;
const buildAndPreviewCommand = `${coverageEnv}${probeEnv}npm run build && ${previewCommand}`;
const webServerCommand = skipBuild
  ? `[ -f dist/index.html ] && ${previewCommand} || (${buildAndPreviewCommand})`
  : buildAndPreviewCommand;
const deterministicChromiumArgs = [
  "--disable-font-subpixel-positioning",
  "--disable-lcd-text",
  "--disable-skia-runtime-opts",
  "--font-render-hinting=none",
  "--force-color-profile=srgb",
];

// Device selection logic
const devicesEnv = process.env.PLAYWRIGHT_DEVICES?.toLowerCase().trim();
const phoneProject = {
  name: "android-phone",
  use: {
    ...playwrightDevices["Pixel 5"],
    launchOptions: {
      args: deterministicChromiumArgs,
    },
  },
};
const webProject = {
  name: "web",
  use: {
    ...playwrightDevices["Desktop Chrome"],
    launchOptions: {
      args: deterministicChromiumArgs,
    },
  },
};
const tabletProject = {
  name: "android-tablet",
  use: {
    viewport: { width: 800, height: 1280 },
    deviceScaleFactor: 2,
    isMobile: true,
    launchOptions: {
      args: deterministicChromiumArgs,
    },
  },
  // Tablet only runs layout-annotated tests by default
  grep: devicesEnv ? undefined : /@layout/,
};

// Determine active projects based on environment variable
const getActiveProjects = () => {
  if (!devicesEnv) {
    // Default: phone for all tests, tablet only for layout tests
    return [phoneProject, tabletProject];
  }

  const normalized = devicesEnv === "all" ? "phone,tablet,web" : devicesEnv;
  const requested = normalized.split(",").map((d) => d.trim());

  const projects = [];
  if (requested.includes("phone")) projects.push(phoneProject);
  if (requested.includes("tablet")) projects.push(tabletProject);
  if (requested.includes("web")) projects.push(webProject);

  return projects.length > 0 ? projects : [phoneProject];
};

const outputDir = process.env.PLAYWRIGHT_OUTPUT_DIR || "test-results/playwright";
const reportDir = process.env.PLAYWRIGHT_REPORT_DIR || "playwright-report";
const traceMode = process.env.PLAYWRIGHT_TRACE_MODE || "on";
const videoMode = process.env.PLAYWRIGHT_VIDEO_MODE || "on";
const screenshotMode = process.env.PLAYWRIGHT_SCREENSHOT_MODE || "on";

export default defineConfig({
  testDir: "./playwright",
  testMatch: ["**/*.spec.ts", "**/*.test.ts", "**/*.fuzz.ts"],
  outputDir,
  preserveOutput: "always",
  workers: resolvedWorkers,
  // STOP-GAP: rerun failing tests up to twice (3 attempts) so transient flakiness
  // does not break the build. This is NOT a license to let tests rot — every test
  // that passes only on retry is surfaced loudly by flakyVisibilityReporter
  // (GitHub annotations + job summary + console banner). See docs/flaky-tests.md.
  retries: process.env.CI === "true" ? 2 : 0,
  timeout: 90000,
  expect: { timeout: 10000 },
  globalTeardown: "./playwright/global-teardown-coverage.ts",
  reporter: [
    ["list"],
    ["html", { outputFolder: reportDir, open: "never" }],
    ["./playwright/reporters/flakyVisibilityReporter.ts"],
  ],
  projects: getActiveProjects(),
  use: {
    baseURL: `http://127.0.0.1:${serverPort}`,
    ...(process.env.HANDSET_BROWSER_WS ? { connectOptions: { wsEndpoint: process.env.HANDSET_BROWSER_WS } } : {}),
    /*
     * Every context starts with the first-run tour already taken.
     *
     * The tour is a full-screen dialog that opens on a launch where nothing has been recorded, which
     * is every test, and it intercepts the clicks the test is there to make. seedUiMocks writes the
     * same key, but the specs that build their own state — an offline device, a particular dialog —
     * do not call it, and each of those had to remember on its own. Setting it on the context is one
     * place instead of one per spec. tour.spec.ts and welcomeFlow.spec.ts clear it again for the first load.
     */
    storageState: {
      cookies: [],
      origins: [
        {
          origin: `http://127.0.0.1:${serverPort}`,
          localStorage: [
            { name: TOUR_STATE_KEY, value: TOUR_TAKEN_STATE },
            { name: WELCOME_STATE_KEY, value: WELCOME_DONE_STATE },
          ],
        },
      ],
    },
    trace: traceMode,
    screenshot: screenshotMode,
    video: videoMode,
    actionTimeout: 20000,
    navigationTimeout: 40000,
  },
  webServer: {
    command: webServerCommand,
    url: `http://127.0.0.1:${serverPort}`,
    reuseExistingServer: process.env.PLAYWRIGHT_REUSE_SERVER === "1" && process.env.CI === "true",
    timeout: 120000,
  },
});
