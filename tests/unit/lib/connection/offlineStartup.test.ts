/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const isNativePlatform = vi.fn(() => true);
vi.mock("../../../../src/lib/native/platform", () => ({
  isNativePlatform: () => isNativePlatform(),
  getPlatform: () => "android",
}));

const getNetworkStatus = vi.fn();
vi.mock("../../../../src/lib/native/deviceDiscovery", () => ({
  DeviceDiscovery: { getNetworkStatus: () => getNetworkStatus() },
}));

const addLog = vi.fn();
vi.mock("../../../../src/lib/logging", () => ({
  addLog: (...args: unknown[]) => addLog(...args),
}));

import {
  isDeviceConfirmedOffline,
  readNativeNetworkStatus,
  shouldStartDemoModeForOfflineDevice,
} from "../../../../src/lib/connection/offlineStartup";
import {
  getPhoneNetworkTransport,
  getWifiSettingsAvailable,
  resetNetworkStatusWatchForTests,
} from "../../../../src/lib/connection/networkStatusWatch";
import { resetPluginAvailabilityForTests } from "../../../../src/lib/native/pluginAvailability";

describe("shouldStartDemoModeForOfflineDevice", () => {
  const offlineAndroid = {
    networkStatus: { online: false, supported: true },
    nativePlatform: true,
    realDeviceSessionActive: false,
  };

  it("starts the simulated device when the platform reports no network", () => {
    expect(shouldStartDemoModeForOfflineDevice(offlineAndroid)).toBe(true);
  });

  it("does not start it while the platform reports a network", () => {
    expect(
      shouldStartDemoModeForOfflineDevice({ ...offlineAndroid, networkStatus: { online: true, supported: true } }),
    ).toBe(false);
  });

  it("does not start it when the platform cannot report connectivity", () => {
    expect(
      shouldStartDemoModeForOfflineDevice({ ...offlineAndroid, networkStatus: { online: false, supported: false } }),
    ).toBe(false);
  });

  it("does not start it on a non-native platform", () => {
    expect(shouldStartDemoModeForOfflineDevice({ ...offlineAndroid, nativePlatform: false })).toBe(false);
  });

  it("never replaces a session that has already reached real hardware", () => {
    expect(shouldStartDemoModeForOfflineDevice({ ...offlineAndroid, realDeviceSessionActive: true })).toBe(false);
  });
});

describe("readNativeNetworkStatus", () => {
  beforeEach(() => {
    vi.useRealTimers();
    isNativePlatform.mockReturnValue(true);
    getNetworkStatus.mockReset();
    addLog.mockClear();
    // The unavailable-method latch is a module singleton shared by every test in this file.
    resetPluginAvailabilityForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports connectivity as unknown on a non-native platform without calling the bridge", async () => {
    isNativePlatform.mockReturnValue(false);
    await expect(readNativeNetworkStatus()).resolves.toEqual({ online: true, supported: false });
    expect(getNetworkStatus).not.toHaveBeenCalled();
  });

  it("passes the native answer through", async () => {
    getNetworkStatus.mockResolvedValue({ online: false, supported: true });
    await expect(readNativeNetworkStatus()).resolves.toEqual({ online: false, supported: true });
    await expect(isDeviceConfirmedOffline()).resolves.toBe(true);
  });

  it("keeps the transport of the native answer for the phone network watch", async () => {
    resetNetworkStatusWatchForTests();
    getNetworkStatus.mockResolvedValue({ online: true, supported: true, transport: "vpn" });

    await expect(readNativeNetworkStatus()).resolves.toEqual({ online: true, supported: true });

    expect(getPhoneNetworkTransport()).toBe("vpn");
  });

  it("keeps a restriction on the Wi-Fi settings that the status poll reports, as the status event does", async () => {
    resetNetworkStatusWatchForTests();
    getNetworkStatus.mockResolvedValue({
      online: true,
      supported: true,
      transport: "wifi",
      wifiSettingsAllowed: false,
    });

    await readNativeNetworkStatus();

    expect(getWifiSettingsAvailable()).toBe(false);
    getNetworkStatus.mockResolvedValue({ online: true, supported: true, transport: "wifi", wifiSettingsAllowed: true });
    await readNativeNetworkStatus();
    expect(getWifiSettingsAvailable()).toBe(true);
  });

  it("reports connectivity as unknown when the bridge is missing the method", async () => {
    getNetworkStatus.mockRejectedValue(new Error('Plugin method "getNetworkStatus" is not implemented'));
    await expect(readNativeNetworkStatus()).resolves.toEqual({ online: true, supported: false });
    await expect(isDeviceConfirmedOffline()).resolves.toBe(false);
    expect(addLog).toHaveBeenCalledWith(
      "info",
      "Native network status is unavailable on this platform; connectivity stays unknown",
      expect.objectContaining({ method: "DeviceDiscovery.getNetworkStatus" }),
    );
  });

  it("reports a missing method once, not on every probe (HARD27-003)", async () => {
    /*
     * iOS lists no getNetworkStatus in its pluginMethods. This runs on every foreground
     * discovery and on every background probe - a 5 s cadence - so the previous per-rejection
     * log filled the 500-entry diagnostics buffer during any offline or Demo Mode session.
     */
    getNetworkStatus.mockRejectedValue(Object.assign(new Error("not implemented on ios"), { code: "UNIMPLEMENTED" }));

    for (let probe = 0; probe < 20; probe += 1) {
      await expect(readNativeNetworkStatus()).resolves.toEqual({ online: true, supported: false });
    }

    expect(addLog.mock.calls.filter((call) => call[0] === "info")).toHaveLength(1);
    // Latched, so the bridge is not called again either.
    expect(getNetworkStatus).toHaveBeenCalledTimes(1);
  });

  it("still logs a real bridge failure every time, because it may stop happening", async () => {
    getNetworkStatus.mockRejectedValue(new Error("network is unreachable"));

    await readNativeNetworkStatus();
    await readNativeNetworkStatus();

    expect(addLog.mock.calls.filter((call) => call[0] === "info")).toHaveLength(2);
    expect(getNetworkStatus).toHaveBeenCalledTimes(2);
  });

  it("reports connectivity as unknown rather than waiting forever on a bridge that never answers", async () => {
    vi.useFakeTimers();
    getNetworkStatus.mockReturnValue(new Promise(() => {}));
    const pending = readNativeNetworkStatus();
    await vi.advanceTimersByTimeAsync(1600);
    await expect(pending).resolves.toEqual({ online: true, supported: false });
    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "Native network status timed out; treating connectivity as unknown",
      expect.objectContaining({ timeoutMs: 1500 }),
    );
  });
});

describe("the native network-status test seam", () => {
  type SeamWindow = Window & {
    __c64uTestProbeEnabled?: boolean;
    __c64uMockNetworkStatus?: { online?: boolean; supported?: boolean; transport?: "cellular" };
  };

  const seamWindow = () => globalThis.window as SeamWindow;

  beforeEach(() => {
    getNetworkStatus.mockReset();
  });

  afterEach(() => {
    delete seamWindow().__c64uTestProbeEnabled;
    delete seamWindow().__c64uMockNetworkStatus;
  });

  it("is ignored unless the probe opt-in is set, so a stray global cannot change a shipped build", async () => {
    seamWindow().__c64uMockNetworkStatus = { online: false, supported: true };
    getNetworkStatus.mockResolvedValue({ online: true, supported: true });

    await expect(readNativeNetworkStatus()).resolves.toEqual({ online: true, supported: true });
    expect(getNetworkStatus).toHaveBeenCalled();
  });

  it("answers from the injected value and never asks the platform", async () => {
    seamWindow().__c64uTestProbeEnabled = true;
    seamWindow().__c64uMockNetworkStatus = { online: true, supported: true };
    getNetworkStatus.mockResolvedValue({ online: false, supported: true });

    // "A network is up but no C64U answers" cannot be staged on the bench handset without putting
    // probe traffic on the Wi-Fi the real devices are on. This is what lets a hardware run take
    // the network-enabled route with the radios off.
    await expect(readNativeNetworkStatus()).resolves.toEqual({ online: true, supported: true });
    expect(getNetworkStatus).not.toHaveBeenCalled();
    await expect(isDeviceConfirmedOffline()).resolves.toBe(false);
  });

  it("passes the injected network type on, so a browser can stage a phone on mobile data", async () => {
    seamWindow().__c64uTestProbeEnabled = true;
    seamWindow().__c64uMockNetworkStatus = { online: true, supported: true, transport: "cellular" };

    await readNativeNetworkStatus();
    expect(getPhoneNetworkTransport()).toBe("cellular");
  });

  it("can also assert no network, which is the offline auto-offer case", async () => {
    seamWindow().__c64uTestProbeEnabled = true;
    seamWindow().__c64uMockNetworkStatus = { online: false, supported: true };

    await expect(isDeviceConfirmedOffline()).resolves.toBe(true);
  });
});
