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
  takeBackAutoConnected,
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

const connectAndWait = async (outcome: () => Promise<boolean>) => {
  mocks.connectCandidate.mockImplementation(async () => {
    addSavedDevice({
      id: "found",
      name: "Found",
      host: found.address,
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    selectSavedDevice("found");
    return outcome();
  });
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
    await connectAndWait(async () => true);

    expect(getAutoConnect().phase).toBe("confirming");
    expect(getSavedDevicesSnapshot().selectedDeviceId).toBe("found");
    expect(mocks.transitionToOfflineNoDemo).not.toHaveBeenCalled();
  });

  it("takes the C64 back, goes offline and does not try it again when the connection did not work", async () => {
    await connectAndWait(async () => false);

    expect(getAutoConnect().phase).toBe("idle");
    expect(getSavedDevicesSnapshot().devices.some((device) => device.id === "found")).toBe(false);
    expect(mocks.transitionToOfflineNoDemo).toHaveBeenCalledWith("manual");
    expect(soleCandidateToAutoConnect([found])).toBeNull();
  });

  it("takes the C64 back when connecting throws", async () => {
    await connectAndWait(async () => {
      throw new Error("device vanished");
    });

    expect(getAutoConnect().phase).toBe("idle");
    expect(getSavedDevicesSnapshot().devices.some((device) => device.id === "found")).toBe(false);
  });

  it("starts one connection at a time", async () => {
    mocks.connectCandidate.mockImplementation(() => new Promise<boolean>(() => undefined));
    const { result } = renderHook(() => useAutoConnect());

    await act(async () => {
      result.current(found);
      result.current(found);
    });

    expect(mocks.connectCandidate).toHaveBeenCalledTimes(1);
  });

  it("goes offline again when the connection works after the user closed the dialog", async () => {
    let finish!: (connected: boolean) => void;
    mocks.connectCandidate.mockImplementation(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const { result } = renderHook(() => useAutoConnect());
    await act(async () => {
      result.current(found);
    });
    takeBackAutoConnected();

    await act(async () => {
      finish(true);
    });

    expect(getAutoConnect().phase).toBe("idle");
    expect(mocks.transitionToOfflineNoDemo).toHaveBeenCalledTimes(1);
  });

  it("does nothing more when the connection fails after the user closed the dialog", async () => {
    let finish!: (connected: boolean) => void;
    mocks.connectCandidate.mockImplementation(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const { result } = renderHook(() => useAutoConnect());
    await act(async () => {
      result.current(found);
    });
    takeBackAutoConnected();

    await act(async () => {
      finish(false);
    });

    expect(mocks.transitionToOfflineNoDemo).not.toHaveBeenCalled();
  });
});
