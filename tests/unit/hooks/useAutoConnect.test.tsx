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
  connectCandidate: vi.fn(),
  connectOptions: undefined as { announceSelection?: boolean } | undefined,
  switchSavedDevice: vi.fn(async (deviceId: string) => {
    selectSavedDevice(deviceId);
    return { ok: true };
  }),
  clearPassword: vi.fn(async (_deviceId: string) => undefined),
  acknowledge: vi.fn(),
}));

vi.mock("@/hooks/useConnectDiscoveredDevice", () => ({
  useConnectDiscoveredDevice: (_onConnected: () => void, options?: { announceSelection?: boolean }) => {
    mocks.connectOptions = options;
    return { busyCandidateId: null, connectCandidate: mocks.connectCandidate };
  },
}));
vi.mock("@/hooks/useSavedDeviceSwitching", () => ({
  useSavedDeviceSwitching: () => mocks.switchSavedDevice,
}));
vi.mock("@/lib/secureStorage", () => ({
  clearPasswordForDevice: (deviceId: string) => mocks.clearPassword(deviceId),
}));
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  acknowledgeDeviceDiscoveryResults: () => mocks.acknowledge(),
}));

import { useAutoConnect } from "@/hooks/useAutoConnect";
import {
  getAutoConnect,
  resetAutoConnectForTests,
  soleCandidateToAutoConnect,
} from "@/lib/connection/autoConnectSingle";
import {
  addSavedDevice,
  getSavedDevicesSnapshot,
  removeSavedDevice,
  selectSavedDevice,
} from "@/lib/savedDevices/store";

const found = {
  id: "id:AAAAAA",
  address: "192.0.2.10",
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  uniqueId: "AAAAAA",
  requiresPassword: false,
} as unknown as DeviceDiscoveryCandidate;

const connectAndWait = async (outcome: () => Promise<"connected" | "failed" | "canceled">, created = true) => {
  mocks.connectCandidate.mockImplementation(
    async (
      _candidate: unknown,
      _password: unknown,
      attempt?: { onPersisted?: (device: { deviceId: string; created: boolean }) => void },
    ) => {
      addSavedDevice({
        id: "found",
        name: "Found",
        host: found.address,
        httpPort: 80,
        ftpPort: 21,
        telnetPort: 23,
        hasPassword: false,
      });
      attempt?.onPersisted?.({ deviceId: "found", created });
      selectSavedDevice("found");
      return outcome();
    },
  );
  const { result } = renderHook(() => useAutoConnect());
  await act(async () => {
    result.current(found);
  });
};

describe("useAutoConnect", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAutoConnectForTests();
    getSavedDevicesSnapshot()
      .devices.filter((device) => device.id === "found")
      .forEach((device) => removeSavedDevice(device.id));
    mocks.connectCandidate.mockReset();
    mocks.switchSavedDevice.mockClear();
    mocks.clearPassword.mockClear();
  });

  it("connects without the generic device-selected notice, because its own dialog confirms the C64", () => {
    renderHook(() => useAutoConnect());

    expect(mocks.connectOptions).toEqual({ announceSelection: false });
  });

  it("waits for the user's answer once the connection worked, and switches nowhere", async () => {
    await connectAndWait(async () => "connected");

    expect(getAutoConnect().phase).toBe("confirming");
    expect(mocks.switchSavedDevice).not.toHaveBeenCalled();
  });

  it("switches back to the earlier saved device and does not try the C64 again when the connection did not work", async () => {
    const earlierDeviceId = getSavedDevicesSnapshot().selectedDeviceId;

    await connectAndWait(async () => "failed");

    expect(getAutoConnect().phase).toBe("idle");
    expect(mocks.switchSavedDevice).toHaveBeenCalledWith(earlierDeviceId);
    expect(soleCandidateToAutoConnect([found], "complete")).toBeNull();
  });

  it("removes the entry the connection added after switching back to the earlier device", async () => {
    const earlierDeviceId = getSavedDevicesSnapshot().selectedDeviceId;

    await connectAndWait(async () => "failed");

    expect(getSavedDevicesSnapshot().selectedDeviceId).toBe(earlierDeviceId);
    expect(getSavedDevicesSnapshot().devices.some((device) => device.id === "found")).toBe(false);
    expect(mocks.clearPassword).toHaveBeenCalledWith("found");
  });

  it("keeps an entry that existed before the connection when it is taken back", async () => {
    await connectAndWait(async () => "failed", false);

    expect(getSavedDevicesSnapshot().devices.some((device) => device.id === "found")).toBe(true);
    expect(mocks.clearPassword).not.toHaveBeenCalled();
  });

  it("keeps the entry the connection added while it is still the selected one", async () => {
    mocks.switchSavedDevice.mockImplementationOnce(async () => ({ ok: false }));
    await connectAndWait(async () => "failed");

    expect(getSavedDevicesSnapshot().selectedDeviceId).toBe("found");
    expect(getSavedDevicesSnapshot().devices.some((device) => device.id === "found")).toBe(true);
  });

  it("asks for no error report when the connection fails, because its own dialog is showing", async () => {
    await connectAndWait(async () => "failed");

    const attempt = mocks.connectCandidate.mock.calls[0][2] as { failureIsNotShown?: boolean };
    expect(attempt.failureIsNotShown).toBe(true);
  });

  it("switches back when connecting throws", async () => {
    const earlierDeviceId = getSavedDevicesSnapshot().selectedDeviceId;

    await connectAndWait(async () => {
      throw new Error("device vanished");
    });

    expect(getAutoConnect().phase).toBe("idle");
    expect(mocks.switchSavedDevice).toHaveBeenCalledWith(earlierDeviceId);
  });

  it("starts one connection at a time", async () => {
    mocks.connectCandidate.mockImplementation(() => new Promise<"connected">(() => undefined));
    const { result } = renderHook(() => useAutoConnect());

    await act(async () => {
      result.current(found);
      result.current(found);
    });

    expect(mocks.connectCandidate).toHaveBeenCalledTimes(1);
  });
});
