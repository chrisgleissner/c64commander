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
  probe: vi.fn(async (_options: unknown) => ({ ok: true, deviceInfo: null, error: null }) as Record<string, unknown>),
  updateSavedDevice: vi.fn(),
  persist: vi.fn((_candidate: unknown) => ({ deviceId: "found", host: "192.0.2.10", created: true })),
  answeredAs: vi.fn((candidate: unknown, _info: unknown) => candidate),
  savedPassword: vi.fn(async (_found: unknown): Promise<string | undefined> => undefined),
  order: [] as string[],
}));

vi.mock("@/hooks/use-toast", () => ({ toast: (...args: unknown[]) => mocks.toast(...args) }));
vi.mock("@/hooks/useSavedDeviceSwitching", () => ({ useSavedDeviceSwitching: () => mocks.switchSavedDevice }));
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  resolveDiscoveredCandidateIdentity: async (candidate: unknown) => candidate,
  candidateAsAnswered: (candidate: unknown, info: unknown) => mocks.answeredAs(candidate, info),
  persistDiscoveredDevice: (...args: unknown[]) => (mocks.persist as (...a: unknown[]) => unknown)(...args),
}));
vi.mock("@/lib/connection/passwordDestination", () => ({
  readSavedPasswordFor: (found: unknown) => mocks.savedPassword(found),
}));
vi.mock("@/lib/connection/connectionManager", () => ({
  probeDeviceReachability: (options: unknown) => mocks.probe(options),
}));
vi.mock("@/lib/connection/routedProbe", () => ({
  onRoutedNetwork: async (host: string, task: () => Promise<unknown>) => {
    mocks.order.push(`routed ${host}`);
    return task();
  },
}));
vi.mock("@/lib/savedDevices/store", () => ({
  updateSavedDevice: (...args: unknown[]) => mocks.updateSavedDevice(...args),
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
    mocks.persist.mockClear();
    mocks.updateSavedDevice.mockClear();
    mocks.probe.mockClear();
    mocks.savedPassword.mockClear();
    mocks.answeredAs.mockClear();
  });

  it("asks a found C64 whose password is saved with that password, and prompts for nothing", async () => {
    mocks.savedPassword.mockResolvedValueOnce("saved-secret");
    const { connected } = await connect();

    expect(connected).toBe("connected");
    expect(mocks.probe).toHaveBeenCalledWith(expect.objectContaining({ password: "saved-secret" }));
    expect(mocks.setPassword).not.toHaveBeenCalled();
  });

  it("prefers the password the user typed over the saved one", async () => {
    mocks.savedPassword.mockResolvedValue("saved-secret");
    const { result } = renderHook(() => useConnectDiscoveredDevice(vi.fn()));
    await act(async () => {
      await result.current.connectCandidate(found, "typed");
    });

    expect(mocks.probe).toHaveBeenCalledWith(expect.objectContaining({ password: "typed" }));
    expect(mocks.savedPassword).not.toHaveBeenCalled();
    mocks.savedPassword.mockReset();
    mocks.savedPassword.mockResolvedValue(undefined);
  });

  it("saves the C64 that answered, not the one the search showed", async () => {
    const info = { unique_id: "BBBBBB", hostname: "c64u-bbbbbb" };
    mocks.probe.mockResolvedValueOnce({ ok: true, deviceInfo: info, error: null });
    const answered = { ...found, uniqueId: "BBBBBB" };
    mocks.answeredAs.mockReturnValueOnce(answered);
    await connect();

    expect(mocks.answeredAs).toHaveBeenCalledWith(found, info);
    expect(mocks.persist).toHaveBeenCalledWith(answered, { select: false });
  });

  it("asks a found C64 over the local network that holds its address", async () => {
    mocks.order.length = 0;
    mocks.probe.mockImplementationOnce(async () => {
      mocks.order.push("asked");
      return { ok: true, deviceInfo: null, error: null };
    });
    await connect();

    expect(mocks.order).toEqual(["routed 192.0.2.10", "asked"]);
  });

  it("reports no success when a newer action was taken while the password was being stored", async () => {
    const { claimConnection } = await import("@/lib/connection/connectionClaim");
    mocks.setPassword.mockImplementationOnce(async () => {
      claimConnection();
    });
    const onConnected = vi.fn();
    const { result } = renderHook(() => useConnectDiscoveredDevice(onConnected));
    let outcome = "";

    await act(async () => {
      outcome = await result.current.connectCandidate(found, "secret");
    });

    expect(outcome).toBe("canceled");
    expect(onConnected).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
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

  it("saves and switches nothing when the attempt was given up while the C64 was being asked", async () => {
    let current = true;
    mocks.probe.mockImplementationOnce(async () => {
      current = false;
      return { ok: true, deviceInfo: null, error: null };
    });
    const onConnected = vi.fn();
    const { result } = renderHook(() => useConnectDiscoveredDevice(onConnected));
    let connected = "";

    await act(async () => {
      connected = await result.current.connectCandidate(found, "secret", { isCurrent: () => current });
    });

    expect(mocks.persist).not.toHaveBeenCalled();
    expect(mocks.setPassword).not.toHaveBeenCalled();
    expect(mocks.switchSavedDevice).not.toHaveBeenCalled();
    expect(connected).toBe("canceled");
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("saves and switches nothing when a newer action on the connection was taken while the C64 was being asked", async () => {
    const { claimConnection } = await import("@/lib/connection/connectionClaim");
    mocks.probe.mockImplementationOnce(async () => {
      claimConnection();
      return { ok: true, deviceInfo: null, error: null };
    });
    const { connected, onConnected } = await connect();

    expect(connected).toBe("canceled");
    expect(mocks.persist).not.toHaveBeenCalled();
    expect(mocks.switchSavedDevice).not.toHaveBeenCalled();
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("hands its claim to the switch, so the switch does not end the claim of the attempt that started it", async () => {
    await connect();

    const options = mocks.switchSavedDevice.mock.calls[0][1] as { claim: { isCurrent: () => boolean } };
    expect(options.claim.isCurrent()).toBe(true);
  });

  it("asks the C64 with the given password before it saves anything", async () => {
    const { result } = renderHook(() => useConnectDiscoveredDevice(vi.fn()));
    await act(async () => {
      await result.current.connectCandidate(found, "secret");
    });

    expect(mocks.probe).toHaveBeenCalledWith(
      expect.objectContaining({ deviceHost: "192.0.2.10", password: "secret", recordOutcome: false }),
    );
    expect(mocks.switchSavedDevice).toHaveBeenCalledWith("found", expect.objectContaining({ password: "secret" }));
  });

  it("saves nothing and reports a failure when the C64 does not answer", async () => {
    mocks.probe.mockResolvedValueOnce({ ok: false, deviceInfo: null, error: "No answer" });
    const { connected } = await connect();

    expect(connected).toBe("failed");
    expect(mocks.persist).not.toHaveBeenCalled();
    expect(mocks.switchSavedDevice).not.toHaveBeenCalled();
  });

  it("marks the entry as having a password only after the password was stored", async () => {
    const order: string[] = [];
    mocks.setPassword.mockImplementationOnce(async () => {
      order.push("stored");
    });
    mocks.updateSavedDevice.mockImplementationOnce(() => {
      order.push("marked");
    });
    const { result } = renderHook(() => useConnectDiscoveredDevice(vi.fn()));

    await act(async () => {
      await result.current.connectCandidate(found, "secret");
    });

    expect(order).toEqual(["stored", "marked"]);
    expect(mocks.updateSavedDevice).toHaveBeenCalledWith("found", { hasPassword: true });
  });

  it("stays connected, marks nothing and tells the user when the password cannot be stored", async () => {
    mocks.setPassword.mockRejectedValueOnce(new Error("keystore unavailable"));
    const onConnected = vi.fn();
    const { result } = renderHook(() => useConnectDiscoveredDevice(onConnected));
    let outcome = "";

    await act(async () => {
      outcome = await result.current.connectCandidate(found, "secret");
    });

    expect(outcome).toBe("connected");
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(mocks.updateSavedDevice).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Password not saved" }));
    expect(mocks.addLog).toHaveBeenCalledWith(
      "warn",
      expect.stringContaining("could not be stored"),
      expect.objectContaining({ errorStack: expect.stringContaining("keystore unavailable") }),
    );
  });

  it("logs the failure at warn level with its stack when an attempt that was given up fails", async () => {
    let current = true;
    mocks.probe.mockImplementationOnce(async () => {
      current = false;
      throw new Error("network unavailable");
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
      expect.objectContaining({ errorStack: expect.stringContaining("network unavailable") }),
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
