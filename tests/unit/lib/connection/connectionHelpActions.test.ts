/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const discoverConnection = vi.fn(async () => undefined);
const openWifiSettings = vi.fn(async () => true);
const notifyAuthRequired = vi.fn();
const addLog = vi.fn();
const requestSectionOpen = vi.fn();
const toast = vi.fn();

vi.mock("@/hooks/use-toast", () => ({ toast: (...args: unknown[]) => toast(...args) }));

vi.mock("@/lib/connection/connectionManager", () => ({
  discoverConnection: (...args: unknown[]) => discoverConnection(...(args as [])),
}));
vi.mock("@/lib/native/deviceDiscovery", () => ({
  openWifiSettings: () => openWifiSettings(),
}));
vi.mock("@/lib/auth/authChallenge", () => ({
  notifyAuthRequired: (...args: unknown[]) => notifyAuthRequired(...args),
}));
vi.mock("@/lib/c64api", () => ({
  getC64APIConfigSnapshot: () => ({ deviceHost: "192.0.2.9" }),
}));
vi.mock("@/lib/ui/collapsibleSectionStore", () => ({
  requestSectionOpen: (...args: unknown[]) => requestSectionOpen(...args),
}));
vi.mock("@/lib/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logging")>()),
  addLog: (...args: unknown[]) => addLog(...args),
}));

import { registerRepairActionHandler, runConnectionHelpAction } from "@/lib/connection/connectionHelpActions";
import { getWifiSettingsAvailable, resetNetworkStatusWatchForTests } from "@/lib/connection/networkStatusWatch";
import { setConnectedDeviceIdentity } from "@/lib/connection/connectedDeviceIdentity";
import { getRepairConsent } from "@/lib/connection/repairConsent";

const setupJourneyCalls = () => addLog.mock.calls.filter((call) => call[1] === "Connection setup");

describe("runConnectionHelpAction", () => {
  let unregister: (() => void) | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    unregister?.();
    unregister = null;
  });

  it("stores Not now on the setup offer as this C64's answer, and on no other card", async () => {
    localStorage.clear();
    setConnectedDeviceIdentity({ unique_id: "5D0464", hostname: "c64u" } as Parameters<
      typeof setConnectedDeviceIdentity
    >[0]);

    await runConnectionHelpAction("not-now", { situation: "file-access-off" });
    expect(getRepairConsent("5D0464")).toBe("not-asked");

    const close = vi.fn();
    await runConnectionHelpAction("not-now", { situation: "finish-setup", close });
    expect(getRepairConsent("5D0464")).toBe("declined");
    expect(close).toHaveBeenCalledTimes(1);
    setConnectedDeviceIdentity(null);
  });

  it("logs the chosen action once with its situation", async () => {
    await runConnectionHelpAction("retry", { situation: "c64-not-answering" });

    expect(addLog).toHaveBeenCalledWith("info", "Connection setup", {
      step: "card-action",
      action: "retry",
      situation: "c64-not-answering",
    });
    expect(setupJourneyCalls().filter((call) => call[2].step === "card-action")).toHaveLength(1);
  });

  it("retries with a manual rediscovery", async () => {
    await runConnectionHelpAction("retry", { situation: "c64-not-answering" });
    expect(discoverConnection).toHaveBeenCalledWith("manual");
  });

  it("retries through the surface's own retry when it has one", async () => {
    const retry = vi.fn();
    await runConnectionHelpAction("retry", { situation: "c64-not-answering", retry });

    expect(retry).toHaveBeenCalledTimes(1);
    expect(discoverConnection).not.toHaveBeenCalled();
  });

  it("tells the user when a repair action throws", async () => {
    unregister = registerRepairActionHandler(async () => {
      throw new Error("repair failed");
    });

    await runConnectionHelpAction("set-up", { situation: "finish-setup" });

    expect(toast).toHaveBeenCalledWith({
      title: "The repair could not finish. Try again.",
      variant: "destructive",
    });
  });

  it("opens the Wi-Fi settings", async () => {
    resetNetworkStatusWatchForTests();
    await runConnectionHelpAction("open-wifi-settings", { situation: "phone-off-network" });
    expect(openWifiSettings).toHaveBeenCalledTimes(1);
    expect(getWifiSettingsAvailable()).toBe(true);
  });

  it("stops offering the Wi-Fi settings once the screen could not be opened", async () => {
    resetNetworkStatusWatchForTests();
    openWifiSettings.mockResolvedValueOnce(false);

    await runConnectionHelpAction("open-wifi-settings", { situation: "phone-off-network" });

    expect(getWifiSettingsAvailable()).toBe(false);
    resetNetworkStatusWatchForTests();
  });

  it("enters the address through the surface's own field when it has one, and stays open", async () => {
    const enterAddress = vi.fn();
    const close = vi.fn();
    const navigate = vi.fn();
    await runConnectionHelpAction("enter-address", { situation: "c64-not-answering", enterAddress, close, navigate });

    expect(enterAddress).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("enters the address in the connection settings otherwise, closing the surface first", async () => {
    const close = vi.fn();
    const navigate = vi.fn();
    await runConnectionHelpAction("enter-address", { situation: "address-not-a-c64", close, navigate });

    expect(close).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("/settings");
    expect(requestSectionOpen).toHaveBeenCalledWith("settings", "connection");
    expect(close.mock.invocationCallOrder[0]).toBeLessThan(navigate.mock.invocationCallOrder[0]);
  });

  it("logs a warning when no address entry can be reached", async () => {
    await runConnectionHelpAction("enter-address", { situation: "address-not-a-c64" });

    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "Connection setup",
      expect.objectContaining({ step: "address-entry-unavailable", situation: "address-not-a-c64" }),
    );
  });

  it("raises the password prompt for the selected device and closes the surface", async () => {
    const close = vi.fn();
    await runConnectionHelpAction("enter-password", { situation: "password-needed", close });

    expect(notifyAuthRequired).toHaveBeenCalledWith({ host: "192.0.2.9" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each(["not-now", "ok"] as const)("closes the surface for %s", async (actionId) => {
    const close = vi.fn();
    await runConnectionHelpAction(actionId, { situation: "finish-setup", close });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each(["set-up", "turn-on-files", "turn-on-menu"] as const)(
    "hands %s to the registered repair handler",
    async (actionId) => {
      const handler = vi.fn();
      unregister = registerRepairActionHandler(handler);

      await runConnectionHelpAction(actionId, { situation: "finish-setup" });

      expect(handler).toHaveBeenCalledWith(actionId, "finish-setup");
    },
  );

  it("warns and does nothing when no repair handler is registered", async () => {
    await runConnectionHelpAction("set-up", { situation: "finish-setup" });

    expect(addLog).toHaveBeenCalledWith("warn", "Connection setup", {
      step: "repair-handler-missing",
      action: "set-up",
      situation: "finish-setup",
    });
  });

  it("stops handing actions to a handler once it is unregistered", async () => {
    const handler = vi.fn();
    registerRepairActionHandler(handler)();

    await runConnectionHelpAction("set-up", { situation: "finish-setup" });

    expect(handler).not.toHaveBeenCalled();
  });

  it("keeps a newer handler when an older registration is released", async () => {
    const older = vi.fn();
    const newer = vi.fn();
    const releaseOlder = registerRepairActionHandler(older);
    unregister = registerRepairActionHandler(newer);
    releaseOlder();

    await runConnectionHelpAction("set-up", { situation: "finish-setup" });

    expect(newer).toHaveBeenCalledTimes(1);
    expect(older).not.toHaveBeenCalled();
  });

  it("logs an action that throws with its stack instead of throwing into the click handler", async () => {
    discoverConnection.mockRejectedValueOnce(new Error("probe exploded"));

    await expect(runConnectionHelpAction("retry", { situation: "c64-not-answering" })).resolves.toBeUndefined();

    expect(addLog).toHaveBeenCalledWith(
      "error",
      "Connection setup: the card action failed",
      expect.objectContaining({
        action: "retry",
        situation: "c64-not-answering",
        error: expect.objectContaining({ message: "probe exploded", stack: expect.any(String) }),
      }),
    );
  });
});
