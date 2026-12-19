/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  switchDevice: vi.fn(),
  discoverConnection: vi.fn(),
  declineDemoMode: vi.fn(),
  goOffline: vi.fn(async (_trigger: string) => undefined),
  order: [] as string[],
}));

vi.mock("@/lib/connection/checkedHostSave", () => ({ checkAndSaveHost: (...args: unknown[]) => mocks.check(...args) }));
vi.mock("@/hooks/useSavedDeviceSwitching", () => ({ useSavedDeviceSwitching: () => mocks.switchDevice }));
vi.mock("@/lib/connection/connectionManager", () => ({
  discoverConnection: (...args: unknown[]) => mocks.discoverConnection(...args),
  declineDemoMode: (...args: unknown[]) => mocks.declineDemoMode(...args),
  getConnectionSnapshot: () => ({ state: "DISCOVERING" }),
  transitionToOfflineNoDemo: (trigger: string) => mocks.goOffline(trigger),
}));

import { useCheckedHostSave, useSwitchAfterHostSave } from "@/hooks/useCheckedHostSave";

const run = async (options = {}) => {
  const { result } = renderHook(() => useCheckedHostSave());
  return result.current("192.0.2.9", "c64u", options);
};

describe("useCheckedHostSave", () => {
  beforeEach(() => {
    Object.values(mocks).forEach((mock) => typeof mock === "function" && mock.mockReset());
    mocks.order.length = 0;
    mocks.switchDevice.mockImplementation(async () => mocks.order.push("switch"));
    mocks.declineDemoMode.mockImplementation(async () => mocks.order.push("decline"));
  });

  it("switches to the saved or new device when the check says a switch is needed", async () => {
    mocks.check.mockResolvedValue({ status: "saved", host: "192.0.2.9", deviceId: "new-1", switchRequired: true });

    const outcome = await run({ asNewDevice: true });

    expect(outcome.status).toBe("saved");
    expect(mocks.check).toHaveBeenCalledWith("192.0.2.9", "c64u", { asNewDevice: true, claim: expect.any(Object) });
    expect(mocks.switchDevice).toHaveBeenCalledWith("new-1", expect.any(Object));
    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("does not switch when the check was canceled while it ran, even though it saved the address", async () => {
    const controller = new AbortController();
    mocks.check.mockImplementation(async () => {
      controller.abort();
      return { status: "saved", host: "192.0.2.9", deviceId: "new-1", switchRequired: true };
    });

    await run({ asNewDevice: true, signal: controller.signal });

    expect(mocks.switchDevice).not.toHaveBeenCalled();
  });

  it("hands the switch the ownership of the check, so canceling the check cancels the switch", async () => {
    const controller = new AbortController();
    mocks.check.mockResolvedValue({ status: "saved", host: "192.0.2.9", deviceId: "new-1", switchRequired: true });

    await run({ asNewDevice: true, signal: controller.signal });

    const { isCurrent } = mocks.switchDevice.mock.calls[0][1] as { isCurrent: () => boolean };
    expect(isCurrent()).toBe(true);
    controller.abort();
    expect(isCurrent()).toBe(false);
  });

  it("reports the check as canceled, and starts no connection attempt, when it was canceled during the switch", async () => {
    const controller = new AbortController();
    mocks.check.mockResolvedValue({
      status: "needs-password",
      host: "192.0.2.9",
      deviceId: "new-1",
      switchRequired: true,
    });
    mocks.switchDevice.mockImplementation(async () => controller.abort());

    const outcome = await run({ asNewDevice: true, trigger: "manual", signal: controller.signal });

    expect(outcome).toEqual({ status: "cancelled", host: "192.0.2.9" });
    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it.each([
    ["taken over by another connection", { superseded: true }],
    ["given up", { canceled: true }],
  ])("reports the check as canceled, not as saved, when the switch was %s", async (_name, verification) => {
    const { SAVED_DEVICE_SWITCH_CANCELED, SAVED_DEVICE_SWITCH_SUPERSEDED } =
      await import("@/lib/savedDevices/savedDeviceSwitchOutcome");
    mocks.check.mockResolvedValue({
      status: "needs-password",
      host: "192.0.2.9",
      deviceId: "new-1",
      switchRequired: true,
    });
    mocks.switchDevice.mockResolvedValue(
      "canceled" in verification ? SAVED_DEVICE_SWITCH_CANCELED : SAVED_DEVICE_SWITCH_SUPERSEDED,
    );

    const outcome = await run({ asNewDevice: true, trigger: "manual" });

    expect(outcome).toEqual({ status: "cancelled", host: "192.0.2.9" });
    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("ends the connection attempt that followed the switch when the address is canceled while it runs", async () => {
    const controller = new AbortController();
    mocks.check.mockResolvedValue({
      status: "needs-password",
      host: "192.0.2.9",
      deviceId: "new-1",
      switchRequired: true,
    });
    mocks.discoverConnection.mockImplementation(() => new Promise<void>(() => undefined));

    await run({ asNewDevice: true, trigger: "manual", signal: controller.signal });
    expect(mocks.discoverConnection).toHaveBeenCalledWith("manual");
    expect(mocks.goOffline).not.toHaveBeenCalled();
    controller.abort();

    await vi.waitFor(() => expect(mocks.goOffline).toHaveBeenCalledWith("manual"));
  });

  it("starts the normal connection attempt after the switch when the C64 wants a password", async () => {
    mocks.check.mockResolvedValue({
      status: "needs-password",
      host: "192.0.2.9",
      deviceId: "new-1",
      switchRequired: true,
    });

    await run({ asNewDevice: true, trigger: "manual" });

    expect(mocks.switchDevice).toHaveBeenCalledWith("new-1", expect.any(Object));
    expect(mocks.discoverConnection).toHaveBeenCalledWith("manual");
  });

  it("tells the caller that the save closes the offer before it does, so the close is not taken for giving up", async () => {
    mocks.check.mockResolvedValue({ status: "saved", host: "192.0.2.9", deviceId: "d", switchRequired: true });
    const dismissedBySave = vi.fn(() => mocks.order.push("told"));

    await run({ dismissInterstitial: true, onOfferDismissedBySave: dismissedBySave });

    expect(mocks.order).toEqual(["told", "decline", "switch"]);
  });

  it("does not switch when a newer action on the connection was taken during the check", async () => {
    const { claimConnection } = await import("@/lib/connection/connectionClaim");
    mocks.check.mockImplementation(async () => {
      claimConnection();
      return { status: "saved", host: "192.0.2.9", deviceId: "new-1", switchRequired: true };
    });

    const outcome = await run({ asNewDevice: true });

    expect(mocks.switchDevice).not.toHaveBeenCalled();
    expect(outcome.status).toBe("cancelled");
  });

  it("turns the Demo Mode offer down before it switches", async () => {
    mocks.check.mockResolvedValue({ status: "saved", host: "192.0.2.9", deviceId: "d", switchRequired: true });

    await run({ dismissInterstitial: true });

    expect(mocks.order).toEqual(["decline", "switch"]);
  });

  it.each([
    [{ status: "saved", host: "192.0.2.9", deviceId: "d", switchRequired: false }],
    [{ status: "no-answer", host: "192.0.2.9" }],
    [{ status: "not-a-c64", host: "192.0.2.9" }],
  ])("does not switch for %j", async (outcome) => {
    mocks.check.mockResolvedValue(outcome);

    await expect(run()).resolves.toEqual(outcome);

    expect(mocks.switchDevice).not.toHaveBeenCalled();
    expect(mocks.declineDemoMode).not.toHaveBeenCalled();
  });

  describe("useSwitchAfterHostSave", () => {
    it("switches to the device of a save that left the selected device alone", async () => {
      const { result } = renderHook(() => useSwitchAfterHostSave());

      await result.current({ status: "saved", host: "192.0.2.9", deviceId: "second", switchRequired: true });

      expect(mocks.switchDevice).toHaveBeenCalledWith("second", expect.any(Object));
    });

    it("does nothing for a save in place or an address that was not saved", async () => {
      const { result } = renderHook(() => useSwitchAfterHostSave());

      await result.current({ status: "saved", host: "192.0.2.9", deviceId: "d", switchRequired: false });
      await result.current({ status: "no-answer", host: "192.0.2.9" });

      expect(mocks.switchDevice).not.toHaveBeenCalled();
    });
  });
});
