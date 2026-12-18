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
  toast: vi.fn(),
  switchSavedDevice: vi.fn(async () => ({ ok: true })),
  setPassword: vi.fn(async () => undefined),
}));

vi.mock("@/hooks/use-toast", () => ({ toast: (...args: unknown[]) => mocks.toast(...args) }));
vi.mock("@/hooks/useSavedDeviceSwitching", () => ({ useSavedDeviceSwitching: () => mocks.switchSavedDevice }));
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  resolveDiscoveredCandidateIdentity: async (candidate: unknown) => candidate,
  persistDiscoveredDevice: () => ({ deviceId: "found", host: "192.0.2.10" }),
}));
vi.mock("@/lib/secureStorage", () => ({ setPasswordForDevice: mocks.setPassword }));
vi.mock("@/lib/uiErrors", () => ({ reportUserError: vi.fn() }));

import { useConnectDiscoveredDevice } from "@/hooks/useConnectDiscoveredDevice";

const found = { id: "id:A", address: "192.0.2.10", requiresPassword: false } as unknown as DeviceDiscoveryCandidate;

const connect = async (options?: { announceSelection?: boolean }) => {
  const onConnected = vi.fn();
  const { result } = renderHook(() => useConnectDiscoveredDevice(onConnected, options));
  let connected = false;
  await act(async () => {
    connected = await result.current.connectCandidate(found);
  });
  return { connected, onConnected };
};

describe("useConnectDiscoveredDevice", () => {
  beforeEach(() => {
    mocks.toast.mockClear();
    mocks.switchSavedDevice.mockClear();
    mocks.setPassword.mockClear();
  });

  it("announces the selected device by default", async () => {
    const { connected, onConnected } = await connect();

    expect(connected).toBe(true);
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith({ title: "Discovered device selected" });
  });

  it("makes no announcement when the caller shows its own confirmation", async () => {
    const { connected, onConnected } = await connect({ announceSelection: false });

    expect(connected).toBe(true);
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("does not switch to the device when the attempt was given up while its password was being stored", async () => {
    let current = true;
    mocks.setPassword.mockImplementationOnce(async () => {
      current = false;
    });
    const onConnected = vi.fn();
    const { result } = renderHook(() => useConnectDiscoveredDevice(onConnected));
    let connected = true;

    await act(async () => {
      connected = await result.current.connectCandidate(found, "secret", { isCurrent: () => current });
    });

    expect(mocks.setPassword).toHaveBeenCalledTimes(1);
    expect(mocks.switchSavedDevice).not.toHaveBeenCalled();
    expect(connected).toBe(false);
    expect(onConnected).not.toHaveBeenCalled();
  });
});
