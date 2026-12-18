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
  transitionToOfflineNoDemo: vi.fn(async () => undefined),
  acknowledge: vi.fn(),
}));

vi.mock("@/hooks/useConnectDiscoveredDevice", () => ({
  useConnectDiscoveredDevice: (_onConnected: () => void, options?: { announceSelection?: boolean }) => {
    mocks.connectOptions = options;
    return { busyCandidateId: null, connectCandidate: mocks.connectCandidate };
  },
}));
vi.mock("@/lib/connection/connectionManager", () => ({
  transitionToOfflineNoDemo: (...args: unknown[]) =>
    (mocks.transitionToOfflineNoDemo as (...a: unknown[]) => unknown)(...args),
  isDemoModePinnedByUser: () => false,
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

const connectAndWait = async (outcome: () => Promise<"connected" | "failed" | "canceled">) => {
  mocks.connectCandidate.mockImplementation(
    async (_candidate: unknown, _password: unknown, attempt?: { onPersisted?: (deviceId: string) => void }) => {
      addSavedDevice({
        id: "found",
        name: "Found",
        host: found.address,
        httpPort: 80,
        ftpPort: 21,
        telnetPort: 23,
        hasPassword: false,
      });
      attempt?.onPersisted?.("found");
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
    mocks.transitionToOfflineNoDemo.mockClear();
  });

  it("connects without the generic device-selected notice, because its own dialog confirms the C64", () => {
    renderHook(() => useAutoConnect());

    expect(mocks.connectOptions).toEqual({ announceSelection: false });
  });

  it("waits for the user's answer once the connection worked, and leaves the saved device in place", async () => {
    await connectAndWait(async () => "connected");

    expect(getAutoConnect().phase).toBe("confirming");
    expect(getSavedDevicesSnapshot().selectedDeviceId).toBe("found");
    expect(mocks.transitionToOfflineNoDemo).not.toHaveBeenCalled();
  });

  it("takes the C64 back, goes offline and does not try it again when the connection did not work", async () => {
    await connectAndWait(async () => "failed");

    expect(getAutoConnect().phase).toBe("idle");
    expect(getSavedDevicesSnapshot().devices.some((device) => device.id === "found")).toBe(false);
    expect(mocks.transitionToOfflineNoDemo).toHaveBeenCalledWith("manual");
    expect(soleCandidateToAutoConnect([found], "complete")).toBeNull();
  });

  it("asks for no error report when the connection fails, because its own dialog is showing", async () => {
    await connectAndWait(async () => "failed");

    const attempt = mocks.connectCandidate.mock.calls[0][2] as { failureIsNotShown?: boolean };
    expect(attempt.failureIsNotShown).toBe(true);
  });

  it("goes offline only when taking the C64 back selected the earlier device again", async () => {
    await connectAndWait(async () => {
      selectSavedDevice(getSavedDevicesSnapshot().devices.find((device) => device.id !== "found")!.id);
      return "failed";
    });

    expect(getAutoConnect().phase).toBe("idle");
    expect(mocks.transitionToOfflineNoDemo).not.toHaveBeenCalled();
  });

  it("takes the C64 back when connecting throws", async () => {
    await connectAndWait(async () => {
      throw new Error("device vanished");
    });

    expect(getAutoConnect().phase).toBe("idle");
    expect(getSavedDevicesSnapshot().devices.some((device) => device.id === "found")).toBe(false);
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
