/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  announceServicesRepaired: vi.fn(),
  repairServices: vi.fn(),
  takeDeviceSnapshot: vi.fn(async () => undefined),
  toast: vi.fn(),
  sheet: {} as object,
  openConnectionHelp: vi.fn(),
  closeConnectionHelp: vi.fn(),
  setRepairConsent: vi.fn(),
  runHealthCheck: vi.fn(async () => null),
  addLog: vi.fn(),
  latestResult: null as unknown,
}));
vi.mock("@/lib/connection/deviceServiceRepair", () => ({ repairServices: mocks.repairServices }));
vi.mock("@/lib/connection/deviceServiceSnapshot", () => ({ takeDeviceSnapshot: mocks.takeDeviceSnapshot }));
vi.mock("@/hooks/use-toast", () => ({ toast: mocks.toast }));
vi.mock("@/lib/connection/connectionHelpSheet", () => ({
  getConnectionHelpSheet: () => mocks.sheet,
  openConnectionHelp: mocks.openConnectionHelp,
  closeConnectionHelp: mocks.closeConnectionHelp,
}));
vi.mock("@/lib/connection/repairConsent", () => ({ setRepairConsent: mocks.setRepairConsent }));
vi.mock("@/lib/connection/serviceRepairEvents", () => ({ announceServicesRepaired: mocks.announceServicesRepaired }));
vi.mock("@/lib/native/platform", () => ({ getPlatform: () => "android" }));
vi.mock("@/lib/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logging")>()),
  addLog: mocks.addLog,
}));
vi.mock("@/lib/diagnostics/healthCheckEngine", () => ({ runHealthCheck: mocks.runHealthCheck }));
vi.mock("@/lib/diagnostics/healthCheckState", () => ({
  getHealthCheckStateSnapshot: () => ({ latestResult: mocks.latestResult }),
}));

import {
  REPAIR_DEVICE_CHANGED,
  REPAIR_FAILED,
  REPAIR_NOT_SAVED,
  REPAIR_SAVE_FAILED,
  REPAIR_SUCCESS,
  REPAIR_SUCCESS_FILES,
  REPAIR_SUCCESS_MENU,
} from "@/lib/connection/connectionHelpActionMessages";
import { recordNetworkServices, resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";
import { handleRepairAction, servicesToEnable } from "@/lib/connection/repairActionHandler";

const SERVICES_OFF = { wrc: true, ftp: false, telnet: false, dma: false, ident: false };

const target = () => ({
  api: { getDeviceHost: () => "c64u" } as unknown as Parameters<typeof handleRepairAction>[2]["api"],
  uniqueId: "5D0464",
  product: "C64 Ultimate",
  firmware: "1.1.0",
});

describe("servicesToEnable", () => {
  beforeEach(() => resetConnectionHelpStateForTests());

  it("turns on both services when nothing is known", () => {
    expect(servicesToEnable("set-up", "finish-setup", "c64u")).toEqual(["ftp", "telnet"]);
  });

  it("leaves out a service the snapshot already shows on", () => {
    recordNetworkServices("c64u", { ...SERVICES_OFF, telnet: true });
    expect(servicesToEnable("set-up", "finish-setup", "c64u")).toEqual(["ftp"]);
  });

  it("turns on only the service a feature card names", () => {
    recordNetworkServices("c64u", SERVICES_OFF);
    expect(servicesToEnable("turn-on-files", "file-access-off", "c64u")).toEqual(["ftp"]);
    expect(servicesToEnable("turn-on-menu", "menu-access-off", "c64u")).toEqual(["telnet"]);
  });
});

describe("handleRepairAction", () => {
  beforeEach(() => {
    resetConnectionHelpStateForTests();
    [
      mocks.repairServices,
      mocks.takeDeviceSnapshot,
      mocks.toast,
      mocks.openConnectionHelp,
      mocks.closeConnectionHelp,
      mocks.setRepairConsent,
      mocks.runHealthCheck,
      mocks.announceServicesRepaired,
      mocks.addLog,
    ].forEach((mock) => mock.mockClear());
    mocks.latestResult = null;
    mocks.sheet = {};
  });

  it("records consent, repairs with one save, says it is done and reads the services again", async () => {
    mocks.repairServices.mockResolvedValue({ ok: true, saved: true });
    await handleRepairAction("set-up", "finish-setup", target());

    expect(mocks.setRepairConsent).toHaveBeenCalledWith("5D0464", "accepted");
    expect(mocks.repairServices).toHaveBeenCalledWith(expect.anything(), {
      enable: ["ftp", "telnet"],
      persist: true,
      uniqueId: "5D0464",
    });
    expect(mocks.toast).toHaveBeenCalledWith({ title: REPAIR_SUCCESS, alwaysVisible: true });
    expect(mocks.takeDeviceSnapshot).toHaveBeenCalledWith(expect.anything(), {
      host: "c64u",
      product: "C64 Ultimate",
      firmware: "1.1.0",
    });
  });

  it("words a single service on its own", async () => {
    mocks.repairServices.mockResolvedValue({ ok: true, saved: true });
    await handleRepairAction("turn-on-files", "file-access-off", target());
    expect(mocks.toast).toHaveBeenCalledWith({ title: REPAIR_SUCCESS_FILES, alwaysVisible: true });
  });

  it("says the service is on only until the C64 is switched off when the app could not save it", async () => {
    mocks.repairServices.mockResolvedValue({ ok: true, saved: false });
    await handleRepairAction("turn-on-files", "file-access-off", target());
    expect(mocks.toast).toHaveBeenCalledWith({
      title: "Done. File access is on.",
      description: REPAIR_NOT_SAVED,
      alwaysVisible: true,
    });
  });

  it("tells open screens which services it turned on, so a failed file listing can try again", async () => {
    mocks.repairServices.mockResolvedValue({ ok: true, saved: true });
    await handleRepairAction("turn-on-files", "file-access-off", target());
    expect(mocks.announceServicesRepaired).toHaveBeenCalledWith(["ftp"]);
  });

  it("tells open screens the service is on when only the save failed", async () => {
    mocks.repairServices.mockResolvedValue({
      ok: false,
      failedStep: { service: null, step: "save" },
      verified: ["ftp"],
      error: new Error("flash busy"),
    });
    await handleRepairAction("turn-on-files", "file-access-off", target());
    expect(mocks.announceServicesRepaired).toHaveBeenCalledWith(["ftp"]);
  });

  it("announces nothing when the service could not be turned on", async () => {
    mocks.repairServices.mockResolvedValue({
      ok: false,
      failedStep: { service: "ftp", step: "port-check" },
      verified: [],
      error: new Error("still refused"),
    });
    await handleRepairAction("turn-on-files", "file-access-off", target());
    expect(mocks.announceServicesRepaired).not.toHaveBeenCalled();
  });

  it("closes the connection help sheet after a repair works, so the sheet no longer says the service is off", async () => {
    mocks.repairServices.mockResolvedValue({ ok: true, saved: true });
    await handleRepairAction("turn-on-files", "file-access-off", target());
    expect(mocks.closeConnectionHelp).toHaveBeenCalledTimes(1);
    expect(mocks.openConnectionHelp).not.toHaveBeenCalled();
  });

  it("checks the C64 again after a repair when the last check failed the service it turned on", async () => {
    mocks.repairServices.mockResolvedValue({ ok: true, saved: true });
    mocks.latestResult = { probes: { TELNET: { outcome: "Fail" }, FTP: { outcome: "Success" } } };
    await handleRepairAction("turn-on-menu", "menu-access-off", target());
    expect(mocks.runHealthCheck).toHaveBeenCalledTimes(1);
  });

  it("logs a check after the repair that fails with its stack, and still reports the repair as done", async () => {
    mocks.repairServices.mockResolvedValue({ ok: true, saved: true });
    mocks.latestResult = { probes: { TELNET: { outcome: "Fail" } } };
    mocks.runHealthCheck.mockRejectedValueOnce(new Error("check crashed"));

    await handleRepairAction("turn-on-menu", "menu-access-off", target());

    await vi.waitFor(() =>
      expect(mocks.addLog).toHaveBeenCalledWith(
        "warn",
        "Health check after repair failed",
        expect.objectContaining({ error: "check crashed", stack: expect.stringContaining("check crashed") }),
      ),
    );
    expect(mocks.toast).toHaveBeenCalledWith({ title: REPAIR_SUCCESS_MENU, alwaysVisible: true });
  });

  it("does not check again when the last check had no failure for the repaired service", async () => {
    mocks.repairServices.mockResolvedValue({ ok: true, saved: true });
    mocks.latestResult = { probes: { TELNET: { outcome: "Success" }, FTP: { outcome: "Fail" } } };
    await handleRepairAction("turn-on-menu", "menu-access-off", target());
    mocks.latestResult = null;
    await handleRepairAction("turn-on-files", "file-access-off", target());
    expect(mocks.runHealthCheck).not.toHaveBeenCalled();
  });

  it("opens the steps for the service that failed, and does not read the services again", async () => {
    mocks.repairServices.mockResolvedValue({
      ok: false,
      failedStep: { service: "telnet", step: "read-back" },
      verified: [],
      error: new Error("reads Disabled"),
    });
    await handleRepairAction("set-up", "finish-setup", target());

    expect(mocks.toast).toHaveBeenCalledWith({ title: REPAIR_FAILED, variant: "destructive" });
    expect(mocks.openConnectionHelp).toHaveBeenCalledWith("menu-access-repair-failed");
    expect(mocks.closeConnectionHelp).not.toHaveBeenCalled();
    expect(mocks.takeDeviceSnapshot).not.toHaveBeenCalled();
  });
  it("says the service is on but not kept when only the save failed, and opens no steps", async () => {
    mocks.repairServices.mockResolvedValue({
      ok: false,
      failedStep: { service: null, step: "save" },
      verified: ["ftp"],
      error: new Error("flash busy"),
    });
    await handleRepairAction("turn-on-files", "file-access-off", target());

    expect(mocks.toast).toHaveBeenCalledWith({
      title: "Done. File access is on.",
      description: REPAIR_SAVE_FAILED,
      alwaysVisible: true,
    });
    expect(mocks.openConnectionHelp).not.toHaveBeenCalled();
    expect(mocks.closeConnectionHelp).toHaveBeenCalledTimes(1);
  });

  it("says the C64 changed and opens no steps when the user switched devices during the repair", async () => {
    mocks.repairServices.mockResolvedValue({
      ok: false,
      failedStep: { service: null, step: "device-changed" },
      error: new Error("device changed"),
    });
    await handleRepairAction("set-up", "finish-setup", target());

    expect(mocks.toast).toHaveBeenCalledWith({ title: REPAIR_DEVICE_CHANGED, variant: "destructive" });
    expect(mocks.openConnectionHelp).not.toHaveBeenCalled();
  });

  it("does not report a repair result for the old device if the selected host changes", async () => {
    const api = { getDeviceHost: vi.fn().mockReturnValueOnce("c64u").mockReturnValue("u2") };
    mocks.repairServices.mockResolvedValue({ ok: true, saved: true });

    await handleRepairAction("turn-on-files", "file-access-off", { ...target(), api: api as never });

    expect(mocks.toast).toHaveBeenCalledWith({ title: REPAIR_DEVICE_CHANGED, variant: "destructive" });
    expect(mocks.setRepairConsent).not.toHaveBeenCalled();
    expect(mocks.takeDeviceSnapshot).not.toHaveBeenCalled();
  });

  it("keeps newer guidance open when a repair without a known device ID succeeds", async () => {
    mocks.repairServices.mockImplementationOnce(async () => {
      mocks.sheet = {};
      return { ok: true, saved: true };
    });

    await handleRepairAction("turn-on-files", "file-access-off", { ...target(), uniqueId: null });

    expect(mocks.closeConnectionHelp).not.toHaveBeenCalled();
    expect(mocks.setRepairConsent).not.toHaveBeenCalled();
    expect(mocks.announceServicesRepaired).toHaveBeenCalledWith(["ftp"]);
  });

  it("uses the requested service for a failure without a service name", async () => {
    mocks.repairServices.mockResolvedValue({ ok: false, failedStep: { step: "write", service: null }, verified: [] });

    await handleRepairAction("turn-on-menu", "menu-access-off", target());

    expect(mocks.openConnectionHelp).toHaveBeenCalledWith("menu-access-repair-failed");
  });

  it("reports verified file access when menu access fails, and refreshes open file views", async () => {
    mocks.repairServices.mockResolvedValue({
      ok: false,
      failedStep: { service: "telnet", step: "port-check" },
      verified: ["ftp"],
      error: new Error("still refused"),
    });

    await handleRepairAction("set-up", "finish-setup", target());

    expect(mocks.toast).toHaveBeenCalledWith({
      title: REPAIR_FAILED,
      description: "File access works for now. The app has yet to save the settings to Flash.",
      variant: "destructive",
    });
    expect(mocks.announceServicesRepaired).toHaveBeenCalledWith(["ftp"]);
    expect(mocks.openConnectionHelp).toHaveBeenCalledWith("menu-access-repair-failed");
  });

  it("does not reopen help the user dismissed while the repair was in progress", async () => {
    mocks.repairServices.mockImplementationOnce(async () => {
      mocks.sheet = {};
      return { ok: false, failedStep: { service: "ftp", step: "port-check" }, verified: [] };
    });
    await handleRepairAction("turn-on-files", "file-access-off", target());

    expect(mocks.openConnectionHelp).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: "The setting is on, but the service did not answer the check." }),
    );
  });

  it("skips the repair and save when both services are already enabled", async () => {
    recordNetworkServices("c64u", { ftp: true, telnet: true });
    await handleRepairAction("set-up", "finish-setup", target());

    expect(mocks.repairServices).not.toHaveBeenCalled();
  });

  it("lets an unexpected repair rejection reach the caller and shows no success, failure or device-changed message", async () => {
    mocks.repairServices.mockRejectedValue(new Error("repair crashed"));

    await expect(handleRepairAction("set-up", "finish-setup", target())).rejects.toThrow("repair crashed");

    expect(mocks.setRepairConsent).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(mocks.closeConnectionHelp).not.toHaveBeenCalled();
    expect(mocks.openConnectionHelp).not.toHaveBeenCalled();
    expect(mocks.takeDeviceSnapshot).not.toHaveBeenCalled();
    expect(mocks.runHealthCheck).not.toHaveBeenCalled();
  });
});
