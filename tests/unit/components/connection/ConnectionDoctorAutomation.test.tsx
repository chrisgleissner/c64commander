/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connection: { state: "REAL_CONNECTED", deviceInfo: null as Record<string, string> | null },
  situation: "all-good",
  appMode: "full",
  takeDeviceSnapshot: vi.fn(async () => undefined),
  openConnectionDoctor: vi.fn(),
  useSetupWatch: vi.fn(() => false),
  handleRepairAction: vi.fn(async () => undefined),
  api: { getDeviceHost: () => "c64u" },
  neverConnected: false,
  addLog: vi.fn(),
}));
vi.mock("@/lib/connection/demoOfferMemory", () => ({ hasNeverConnectedDevice: () => mocks.neverConnected }));
vi.mock("@/lib/logging", () => ({ addLog: mocks.addLog }));

vi.mock("@/hooks/useConnectionState", () => ({ useConnectionState: () => mocks.connection }));
vi.mock("@/hooks/useConnectionDoctor", () => ({
  useConnectionDoctor: () => ({ diagnosis: { id: mocks.situation, likely: [] }, facts: { attemptedHost: "c64u" } }),
}));
vi.mock("@/hooks/useSetupWatch", () => ({ useSetupWatch: mocks.useSetupWatch }));
vi.mock("@/lib/appMode/appModeStore", () => ({ useAppMode: () => mocks.appMode }));
vi.mock("@/lib/c64api", () => ({ getC64API: () => mocks.api }));
vi.mock("@/lib/connection/deviceServiceSnapshot", () => ({ takeDeviceSnapshot: mocks.takeDeviceSnapshot }));
vi.mock("@/lib/connection/connectionDoctorSheet", () => ({ openConnectionDoctor: mocks.openConnectionDoctor }));
vi.mock("@/lib/connection/repairActionHandler", () => ({ handleRepairAction: mocks.handleRepairAction }));
vi.mock("@/lib/connection/connectionManager", () => ({ getConnectionSnapshot: () => mocks.connection }));
vi.mock("@/components/config/ConnectionCriticalGuardDialog", () => ({
  ConnectionCriticalGuardDialog: () => <div data-testid="guard-dialog" />,
}));

import { ConnectionDoctorAutomation } from "@/components/connection/ConnectionDoctorAutomation";
import { runDoctorAction } from "@/lib/connection/connectionDoctorActions";
import { getDoctorState, recordRouteResult } from "@/lib/connection/doctorState";

const C64U = { unique_id: "5D0464", product: "C64 Ultimate", firmware_version: "1.1.0" };

describe("ConnectionDoctorAutomation", () => {
  beforeEach(() => {
    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { ...C64U } };
    mocks.situation = "all-good";
    mocks.appMode = "full";
    mocks.neverConnected = false;
    mocks.addLog.mockClear();
    [mocks.takeDeviceSnapshot, mocks.openConnectionDoctor, mocks.useSetupWatch, mocks.handleRepairAction].forEach(
      (mock) => mock.mockClear(),
    );
  });

  it("reads the services once per connection, not on every refreshed probe", () => {
    const { rerender } = render(<ConnectionDoctorAutomation />);
    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { ...C64U } };
    rerender(<ConnectionDoctorAutomation />);

    expect(mocks.takeDeviceSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.takeDeviceSnapshot).toHaveBeenCalledWith(mocks.api, {
      host: "c64u",
      product: "C64 Ultimate",
      firmware: "1.1.0",
    });

    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { ...C64U, unique_id: "AAAAAA" } };
    rerender(<ConnectionDoctorAutomation />);
    expect(mocks.takeDeviceSnapshot).toHaveBeenCalledTimes(2);
  });

  it("forgets a missing route once a C64 connects", () => {
    recordRouteResult(Object.assign(new Error("HTTP 404"), { c64uHttpStatus: 404 }));
    render(<ConnectionDoctorAutomation />);
    expect(getDoctorState().routeError).toBeUndefined();
  });

  it("reads nothing while no real C64 is connected", () => {
    mocks.connection = { state: "DEMO_ACTIVE", deviceInfo: { ...C64U } };
    render(<ConnectionDoctorAutomation />);
    expect(mocks.takeDeviceSnapshot).not.toHaveBeenCalled();
  });

  it("offers setup once per C64 in a session", () => {
    mocks.situation = "finish-setup";
    const { rerender } = render(<ConnectionDoctorAutomation />);
    mocks.situation = "all-good";
    rerender(<ConnectionDoctorAutomation />);
    mocks.situation = "finish-setup";
    rerender(<ConnectionDoctorAutomation />);

    expect(mocks.openConnectionDoctor).toHaveBeenCalledTimes(1);
  });

  it("offers nothing in SID Player", () => {
    mocks.appMode = "sid-player";
    mocks.situation = "finish-setup";
    render(<ConnectionDoctorAutomation />);
    expect(mocks.openConnectionDoctor).not.toHaveBeenCalled();
  });

  it("watches for the C64 only while it is not connected", () => {
    mocks.situation = "c64-remote-control-off";
    const { rerender } = render(<ConnectionDoctorAutomation />);
    expect(mocks.useSetupWatch).toHaveBeenLastCalledWith(null, "c64u");

    mocks.connection = { state: "OFFLINE_NO_DEMO", deviceInfo: null };
    rerender(<ConnectionDoctorAutomation />);
    expect(mocks.useSetupWatch).toHaveBeenLastCalledWith("c64-remote-control-off", "c64u");
  });

  it("runs a card's repair against the connected C64", async () => {
    render(<ConnectionDoctorAutomation />);
    await runDoctorAction("turn-on-files", { situation: "file-access-off" });

    expect(mocks.handleRepairAction).toHaveBeenCalledWith("turn-on-files", "file-access-off", {
      api: mocks.api,
      uniqueId: "5D0464",
      product: "C64 Ultimate",
      firmware: "1.1.0",
    });
  });

  it("logs a first launch once, and nothing for a user who has connected before", () => {
    const { unmount } = render(<ConnectionDoctorAutomation />);
    expect(mocks.addLog).not.toHaveBeenCalledWith("info", "Connection setup", { step: "first-launch" });
    unmount();

    mocks.neverConnected = true;
    const { rerender } = render(<ConnectionDoctorAutomation />);
    rerender(<ConnectionDoctorAutomation />);
    expect(mocks.addLog.mock.calls.filter(([, , details]) => details?.step === "first-launch")).toHaveLength(1);
  });

  it("hosts the guard dialog", () => {
    const { getByTestId } = render(<ConnectionDoctorAutomation />);
    expect(getByTestId("guard-dialog")).toBeTruthy();
  });
});
