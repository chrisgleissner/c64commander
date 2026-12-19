/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const mocks = vi.hoisted(() => ({
  switchSavedDevice: vi.fn(),
  resolveIdentity: vi.fn(),
  probeDeviceReachability: vi.fn(async () => ({ ok: true, deviceInfo: null, error: null })),
  reportUserError: vi.fn(),
}));

vi.mock("@/hooks/useSavedDeviceSwitching", () => ({ useSavedDeviceSwitching: () => mocks.switchSavedDevice }));
vi.mock("@/lib/connection/connectionManager", () => ({
  probeDeviceReachability: (...args: unknown[]) =>
    (mocks.probeDeviceReachability as (...a: unknown[]) => unknown)(...args),
  isDemoModePinnedByUser: () => false,
}));
vi.mock("@/lib/deviceDiscovery/discoveryManager", async () => {
  const store = await import("@/lib/savedDevices/store");
  return {
    acknowledgeDeviceDiscoveryResults: vi.fn(),
    candidateAsAnswered: (candidate: unknown) => candidate,
    resolveDiscoveredCandidateIdentity: (candidate: unknown) => mocks.resolveIdentity(candidate),
    persistDiscoveredDevice: () => {
      persistedHosts.push("192.0.2.10");
      store.addSavedDevice({
        id: "found",
        name: "Found",
        host: "192.0.2.10",
        httpPort: 80,
        ftpPort: 21,
        telnetPort: 23,
        hasPassword: false,
      });
      return { deviceId: "found", host: "192.0.2.10" };
    },
  };
});
vi.mock("@/lib/uiErrors", () => ({ reportUserError: (...args: unknown[]) => mocks.reportUserError(...args) }));

import { useAutoConnect } from "@/hooks/useAutoConnect";
import { getAutoConnect, resetAutoConnectForTests, takeBackAutoConnected } from "@/lib/connection/autoConnectSingle";
import { getSavedDevicesSnapshot, removeSavedDevice, selectSavedDevice } from "@/lib/savedDevices/store";

const found = {
  id: "id:AAAAAA",
  address: "192.0.2.10",
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  uniqueId: "AAAAAA",
  requiresPassword: false,
} as unknown as DeviceDiscoveryCandidate;

const persistedHosts: string[] = [];

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const startAttempt = async () => {
  const { result } = renderHook(() => useAutoConnect());
  await act(async () => {
    result.current(found);
  });
};

describe("useAutoConnect with the real connection hook, when the answer arrives after the dialog was closed", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAutoConnectForTests();
    getSavedDevicesSnapshot()
      .devices.filter((device) => device.id === "found")
      .forEach((device) => removeSavedDevice(device.id));
    mocks.switchSavedDevice.mockReset();
    mocks.resolveIdentity.mockReset();
    mocks.resolveIdentity.mockImplementation(async (candidate: unknown) => candidate);
    mocks.probeDeviceReachability.mockClear();
    mocks.reportUserError.mockReset();
    persistedHosts.length = 0;
  });

  it("raises no error when the switch fails after Close", async () => {
    const switching = deferred<unknown>();
    mocks.switchSavedDevice.mockReturnValue(switching.promise);
    await startAttempt();
    takeBackAutoConnected();

    await act(async () => {
      switching.reject(new Error("Unknown saved device"));
    });

    expect(mocks.reportUserError).not.toHaveBeenCalled();
    expect(mocks.switchSavedDevice).toHaveBeenCalledTimes(1);
  });

  it("raises no error toast when the connection fails while the dialog is still waiting, and switches back", async () => {
    const earlierDeviceId = getSavedDevicesSnapshot().selectedDeviceId;
    mocks.switchSavedDevice.mockImplementation(async (deviceId: string) => {
      if (deviceId === earlierDeviceId) return { ok: true };
      selectSavedDevice(deviceId);
      throw new Error("Unable to connect to 192.0.2.10.");
    });
    await startAttempt();

    await act(async () => undefined);

    expect(mocks.reportUserError).not.toHaveBeenCalled();
    expect(getAutoConnect().phase).toBe("idle");
    expect(mocks.switchSavedDevice).toHaveBeenLastCalledWith(earlierDeviceId);
  });

  it("asks the C64 before saving anything, and saves nothing when it does not answer", async () => {
    mocks.probeDeviceReachability.mockResolvedValueOnce({ ok: false, deviceInfo: null, error: "No answer" });
    await startAttempt();

    await act(async () => undefined);

    expect(mocks.probeDeviceReachability).toHaveBeenCalledWith(expect.objectContaining({ deviceHost: "192.0.2.10" }));
    expect(persistedHosts).toEqual([]);
    expect(mocks.reportUserError).not.toHaveBeenCalled();
  });

  it("saves and switches nothing when Close came before the identity of the C64 was read", async () => {
    const identity = deferred<unknown>();
    mocks.resolveIdentity.mockReturnValue(identity.promise);
    await startAttempt();
    takeBackAutoConnected();

    await act(async () => {
      identity.resolve(found);
    });

    expect(persistedHosts).toEqual([]);
    expect(mocks.switchSavedDevice).not.toHaveBeenCalled();
    expect(mocks.reportUserError).not.toHaveBeenCalled();
  });

  it("does not switch again when the connection works late after Close", async () => {
    const switching = deferred<unknown>();
    mocks.switchSavedDevice.mockReturnValue(switching.promise);
    await startAttempt();
    takeBackAutoConnected();

    await act(async () => {
      switching.resolve({ ok: true });
    });

    expect(getAutoConnect().phase).toBe("idle");
    expect(mocks.switchSavedDevice).toHaveBeenCalledTimes(1);
  });
});
