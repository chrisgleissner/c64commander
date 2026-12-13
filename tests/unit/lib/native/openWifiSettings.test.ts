/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  plugin: { openWifiSettings: vi.fn() },
  platform: "web",
  addLog: vi.fn(),
}));

vi.mock("@capacitor/core", () => ({ registerPlugin: () => mocks.plugin }));
vi.mock("@/lib/native/platform", () => ({ getPlatform: () => mocks.platform }));
vi.mock("@/lib/logging", () => ({ addLog: mocks.addLog }));

import { openWifiSettings } from "@/lib/native/deviceDiscovery";

describe("openWifiSettings", () => {
  beforeEach(() => {
    mocks.plugin.openWifiSettings.mockReset();
    mocks.addLog.mockReset();
  });

  it.each(["web", "ios"])("does nothing and returns false on %s", async (platform) => {
    mocks.platform = platform;

    await expect(openWifiSettings()).resolves.toBe(false);
    expect(mocks.plugin.openWifiSettings).not.toHaveBeenCalled();
  });

  it("returns true on Android when the settings screen started", async () => {
    mocks.platform = "android";
    mocks.plugin.openWifiSettings.mockResolvedValue(undefined);

    await expect(openWifiSettings()).resolves.toBe(true);
    expect(mocks.plugin.openWifiSettings).toHaveBeenCalledTimes(1);
  });

  it("returns false and logs a warning on Android when the settings screen failed to open", async () => {
    mocks.platform = "android";
    const failure = new Error("no activity");
    mocks.plugin.openWifiSettings.mockRejectedValue(failure);

    await expect(openWifiSettings()).resolves.toBe(false);
    expect(mocks.addLog).toHaveBeenCalledWith("warn", "Failed to open the Wi-Fi settings screen", {
      error: "no activity",
      stack: failure.stack,
    });
  });
});
