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
  addLog: vi.fn(),
}));

vi.mock("@/hooks/use-toast", () => ({ toast: (...args: unknown[]) => mocks.toast(...args) }));
vi.mock("@/hooks/useSavedDeviceSwitching", () => ({ useSavedDeviceSwitching: () => mocks.switchSavedDevice }));
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  resolveDiscoveredCandidateIdentity: async (candidate: unknown) => candidate,
  persistDiscoveredDevice: () => ({ deviceId: "found", host: "192.0.2.10" }),
}));
vi.mock("@/lib/secureStorage", () => ({
  setPasswordForDevice: mocks.setPassword,
  getPasswordForDevice: vi.fn(async () => null),
  clearPasswordForDevice: vi.fn(async () => undefined),
}));
vi.mock("@/lib/uiErrors", () => ({ reportUserError: vi.fn() }));
vi.mock("@/lib/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logging")>()),
  addLog: (...args: unknown[]) => (mocks.addLog as (...a: unknown[]) => unknown)(...args),
}));

import { useConnectDiscoveredDevice } from "@/hooks/useConnectDiscoveredDevice";

const found = { id: "id:A", address: "192.0.2.10", requiresPassword: false } as unknown as DeviceDiscoveryCandidate;

const connect = async (options?: { announceSelection?: boolean }) => {
  const onConnected = vi.fn();
  const { result } = renderHook(() => useConnectDiscoveredDevice(onConnected, options));
  let connected = "";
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
    mocks.addLog.mockClear();
  });

  it("announces the selected device by default", async () => {
    const { connected, onConnected } = await connect();

    expect(connected).toBe("connected");
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith({ title: "Discovered device selected" });
  });

  it("makes no announcement when the caller shows its own confirmation", async () => {
    const { connected, onConnected } = await connect({ announceSelection: false });

    expect(connected).toBe("connected");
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
    let connected = "";

    await act(async () => {
      connected = await result.current.connectCandidate(found, "secret", { isCurrent: () => current });
    });

    expect(mocks.setPassword).toHaveBeenCalledTimes(1);
    expect(mocks.switchSavedDevice).not.toHaveBeenCalled();
    expect(connected).toBe("canceled");
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("logs the failure at warn level with its stack when an attempt that was given up fails", async () => {
    let current = true;
    mocks.setPassword.mockImplementationOnce(async () => {
      current = false;
      throw new Error("keystore unavailable");
    });
    const { result } = renderHook(() => useConnectDiscoveredDevice(vi.fn()));
    let outcome = "";

    await act(async () => {
      outcome = await result.current.connectCandidate(found, "secret", { isCurrent: () => current });
    });

    expect(outcome).toBe("canceled");
    expect(mocks.addLog).toHaveBeenCalledWith(
      "warn",
      expect.stringContaining("given up"),
      expect.objectContaining({ errorStack: expect.stringContaining("keystore unavailable") }),
    );
  });

  it("reports a switch that was given up as canceled, and one that a newer switch replaced as superseded", async () => {
    const { SAVED_DEVICE_SWITCH_CANCELED, SAVED_DEVICE_SWITCH_SUPERSEDED } =
      await import("@/lib/savedDevices/savedDeviceSwitchOutcome");
    const { result } = renderHook(() => useConnectDiscoveredDevice(vi.fn()));
    let outcomes: string[] = [];

    await act(async () => {
      mocks.switchSavedDevice.mockResolvedValueOnce(SAVED_DEVICE_SWITCH_CANCELED as never);
      const canceled = await result.current.connectCandidate(found, undefined, { isCurrent: () => true });
      mocks.switchSavedDevice.mockResolvedValueOnce(SAVED_DEVICE_SWITCH_SUPERSEDED as never);
      const superseded = await result.current.connectCandidate(found, undefined, { isCurrent: () => true });
      outcomes = [canceled, superseded];
    });

    expect(outcomes).toEqual(["canceled", "superseded"]);
  });
});
