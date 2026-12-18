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
  openConnectionHelp: vi.fn(),
  useSetupWatch: vi.fn(() => false),
  useFirstSetupWatch: vi.fn(() => false),
  handleRepairAction: vi.fn(async () => undefined),
  api: { getDeviceHost: () => "c64u" },
  neverConnected: false,
  welcomeActive: false,
  addLog: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/hooks/use-toast", () => ({ toast: mocks.toast }));
vi.mock("@/lib/connection/demoOfferMemory", () => ({ hasNeverConnectedDevice: () => mocks.neverConnected }));
vi.mock("@/lib/logging", () => ({ addLog: mocks.addLog }));

vi.mock("@/hooks/useConnectionState", () => ({ useConnectionState: () => mocks.connection }));
vi.mock("@/hooks/useConnectionHelp", () => ({
  useConnectionHelp: () => ({ diagnosis: { id: mocks.situation, likely: [] }, facts: { attemptedHost: "c64u" } }),
}));
vi.mock("@/hooks/useSetupWatch", () => ({
  useSetupWatch: mocks.useSetupWatch,
  useFirstSetupWatch: mocks.useFirstSetupWatch,
}));
vi.mock("@/hooks/useWelcomeActive", () => ({ useWelcomeActive: () => mocks.welcomeActive }));
vi.mock("@/lib/appMode/appModeStore", () => ({ useAppMode: () => mocks.appMode }));
vi.mock("@/lib/c64api", () => ({ getC64API: () => mocks.api }));
vi.mock("@/lib/connection/deviceServiceSnapshot", () => ({ takeDeviceSnapshot: mocks.takeDeviceSnapshot }));
vi.mock("@/lib/connection/connectionHelpSheet", () => ({ openConnectionHelp: mocks.openConnectionHelp }));
vi.mock("@/lib/connection/repairActionHandler", () => ({ handleRepairAction: mocks.handleRepairAction }));
vi.mock("@/lib/connection/connectionManager", () => ({ getConnectionSnapshot: () => mocks.connection }));
vi.mock("@/components/config/ConnectionCriticalGuardDialog", () => ({
  ConnectionCriticalGuardDialog: () => <div data-testid="guard-dialog" />,
}));

import { ConnectionHelpAutomation } from "@/components/connection/ConnectionHelpAutomation";
import { runConnectionHelpAction } from "@/lib/connection/connectionHelpActions";
import { getConnectionHelpState } from "@/lib/connection/connectionHelpState";
import { SETUP_FOUND } from "@/lib/connection/connectionHelpActionMessages";

const C64U = { unique_id: "5D0464", product: "C64 Ultimate", firmware_version: "1.1.0" };

describe("ConnectionHelpAutomation", () => {
  beforeEach(() => {
    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { ...C64U } };
    mocks.situation = "all-good";
    mocks.appMode = "full";
    mocks.neverConnected = false;
    mocks.welcomeActive = false;
    mocks.addLog.mockClear();
    mocks.toast.mockClear();
    mocks.useSetupWatch.mockImplementation(() => false);
    mocks.useFirstSetupWatch.mockImplementation(() => false);
    [
      mocks.takeDeviceSnapshot,
      mocks.openConnectionHelp,
      mocks.useSetupWatch,
      mocks.useFirstSetupWatch,
      mocks.handleRepairAction,
    ].forEach((mock) => mock.mockClear());
  });

  it("reads the services once per connection, not on every refreshed probe", () => {
    const { rerender } = render(<ConnectionHelpAutomation />);
    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { ...C64U } };
    rerender(<ConnectionHelpAutomation />);

    expect(mocks.takeDeviceSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.takeDeviceSnapshot).toHaveBeenCalledWith(mocks.api, {
      host: "c64u",
      product: "C64 Ultimate",
      firmware: "1.1.0",
    });

    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { ...C64U, unique_id: "AAAAAA" } };
    rerender(<ConnectionHelpAutomation />);
    expect(mocks.takeDeviceSnapshot).toHaveBeenCalledTimes(2);
  });

  it("says it found the C64 when it connects while the app was watching for it, however it connected", () => {
    mocks.connection = { state: "OFFLINE_NO_DEMO", deviceInfo: null };
    mocks.situation = "c64-off-or-moved";
    mocks.useSetupWatch.mockImplementation(() => true);
    const { rerender } = render(<ConnectionHelpAutomation />);
    expect(mocks.toast).not.toHaveBeenCalled();

    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { ...C64U } };
    mocks.situation = "all-good";
    mocks.useSetupWatch.mockImplementation(() => false);
    rerender(<ConnectionHelpAutomation />);
    rerender(<ConnectionHelpAutomation />);

    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith({ title: SETUP_FOUND, alwaysVisible: true });
  });

  const watchThenStop = (watchedMs = 0) => {
    mocks.connection = { state: "OFFLINE_NO_DEMO", deviceInfo: null };
    mocks.situation = "c64-off-or-moved";
    mocks.useSetupWatch.mockImplementation(() => true);
    const view = render(<ConnectionHelpAutomation />);
    vi.advanceTimersByTime(watchedMs);
    mocks.useSetupWatch.mockImplementation(() => false);
    view.rerender(<ConnectionHelpAutomation />);
    return view;
  };
  const connectAfter = (view: ReturnType<typeof render>, ms: number) => {
    vi.advanceTimersByTime(ms);
    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { ...C64U } };
    mocks.situation = "all-good";
    view.rerender(<ConnectionHelpAutomation />);
  };

  it("says it found the C64 when the connect that follows the watch's find lands a few seconds later", () => {
    vi.useFakeTimers();
    try {
      connectAfter(watchThenStop(5 * 60_000), 8_000);
      expect(mocks.toast).toHaveBeenCalledWith({ title: SETUP_FOUND, alwaysVisible: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("says nothing for a connection made long after the watch gave up", () => {
    vi.useFakeTimers();
    try {
      connectAfter(watchThenStop(), 60 * 60_000);
      expect(mocks.toast).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says nothing when a C64 connects without the app having watched for it", () => {
    mocks.connection = { state: "OFFLINE_NO_DEMO", deviceInfo: null };
    const { rerender } = render(<ConnectionHelpAutomation />);
    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { ...C64U } };
    rerender(<ConnectionHelpAutomation />);

    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("reads nothing while no real C64 is connected", () => {
    mocks.connection = { state: "DEMO_ACTIVE", deviceInfo: { ...C64U } };
    render(<ConnectionHelpAutomation />);
    expect(mocks.takeDeviceSnapshot).not.toHaveBeenCalled();
  });

  it("offers setup once per C64 in a session", () => {
    mocks.situation = "finish-setup";
    const { rerender } = render(<ConnectionHelpAutomation />);
    mocks.situation = "all-good";
    rerender(<ConnectionHelpAutomation />);
    mocks.situation = "finish-setup";
    rerender(<ConnectionHelpAutomation />);

    expect(mocks.openConnectionHelp).toHaveBeenCalledTimes(1);
  });

  it("opens no setup sheet over the welcome and does not open it once the welcome has ended", () => {
    mocks.welcomeActive = true;
    mocks.situation = "finish-setup";
    const { rerender } = render(<ConnectionHelpAutomation />);
    expect(mocks.openConnectionHelp).not.toHaveBeenCalled();

    mocks.welcomeActive = false;
    rerender(<ConnectionHelpAutomation />);
    expect(mocks.openConnectionHelp).not.toHaveBeenCalled();
  });

  it("leaves the watching to the welcome while it is open", () => {
    mocks.connection = { state: "OFFLINE_NO_DEMO", deviceInfo: null };
    mocks.situation = "c64-not-answering";
    mocks.welcomeActive = true;
    render(<ConnectionHelpAutomation />);
    expect(mocks.useSetupWatch).toHaveBeenLastCalledWith(null, "c64u");
  });

  it("offers nothing in SID Player", () => {
    mocks.appMode = "sid-player";
    mocks.situation = "finish-setup";
    render(<ConnectionHelpAutomation />);
    expect(mocks.openConnectionHelp).not.toHaveBeenCalled();
  });

  it("keeps the connection watch idle in SID Player even when the C64 is offline", () => {
    mocks.appMode = "sid-player";
    mocks.connection = { state: "OFFLINE_NO_DEMO", deviceInfo: null };
    mocks.situation = "c64-not-answering";
    render(<ConnectionHelpAutomation />);
    expect(mocks.useSetupWatch).toHaveBeenLastCalledWith(null, "c64u");
  });

  it("watches for the C64 only while it is not connected", () => {
    mocks.situation = "c64-remote-control-off";
    const { rerender } = render(<ConnectionHelpAutomation />);
    expect(mocks.useSetupWatch).toHaveBeenLastCalledWith(null, "c64u");

    mocks.connection = { state: "OFFLINE_NO_DEMO", deviceInfo: null };
    rerender(<ConnectionHelpAutomation />);
    expect(mocks.useSetupWatch).toHaveBeenLastCalledWith("c64-remote-control-off", "c64u");
  });

  describe("a user who never reached a C64", () => {
    beforeEach(() => {
      mocks.neverConnected = true;
      mocks.connection = { state: "OFFLINE_NO_DEMO", deviceInfo: null };
      mocks.situation = "c64-not-answering";
    });

    it("gets the welcome's check, not the setup card's watch that needs a saved identity", () => {
      render(<ConnectionHelpAutomation />);

      expect(mocks.useFirstSetupWatch).toHaveBeenLastCalledWith("c64-not-answering", "c64u");
      expect(mocks.useSetupWatch).toHaveBeenLastCalledWith(null, "c64u");
    });

    it("keeps the setup card's watch for a user who has connected before", () => {
      mocks.neverConnected = false;
      render(<ConnectionHelpAutomation />);

      expect(mocks.useSetupWatch).toHaveBeenLastCalledWith("c64-not-answering", "c64u");
      expect(mocks.useFirstSetupWatch).toHaveBeenLastCalledWith(null, "c64u");
    });

    it("leaves the watching to the welcome while it is open, and idles in Demo Mode", () => {
      mocks.welcomeActive = true;
      const { rerender } = render(<ConnectionHelpAutomation />);
      expect(mocks.useFirstSetupWatch).toHaveBeenLastCalledWith(null, "c64u");

      mocks.welcomeActive = false;
      mocks.connection = { state: "DEMO_ACTIVE", deviceInfo: null };
      rerender(<ConnectionHelpAutomation />);
      expect(mocks.useFirstSetupWatch).toHaveBeenLastCalledWith(null, "c64u");
    });

    it("reports watching when the welcome's check runs", () => {
      mocks.useFirstSetupWatch.mockImplementation(() => true);
      const { rerender } = render(<ConnectionHelpAutomation />);

      mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { ...C64U } };
      mocks.situation = "all-good";
      mocks.useFirstSetupWatch.mockImplementation(() => false);
      rerender(<ConnectionHelpAutomation />);
      rerender(<ConnectionHelpAutomation />);

      expect(mocks.toast).toHaveBeenCalledWith({ title: SETUP_FOUND, alwaysVisible: true });
    });
  });

  it("runs a card's repair against the connected C64", async () => {
    render(<ConnectionHelpAutomation />);
    await runConnectionHelpAction("turn-on-files", { situation: "file-access-off" });

    expect(mocks.handleRepairAction).toHaveBeenCalledWith("turn-on-files", "file-access-off", {
      api: mocks.api,
      uniqueId: "5D0464",
      product: "C64 Ultimate",
      firmware: "1.1.0",
    });
  });

  it("logs a first launch once, and nothing for a user who has connected before", () => {
    const { unmount } = render(<ConnectionHelpAutomation />);
    expect(mocks.addLog).not.toHaveBeenCalledWith("info", "Connection setup", { step: "first-launch" });
    unmount();

    mocks.neverConnected = true;
    const { rerender } = render(<ConnectionHelpAutomation />);
    rerender(<ConnectionHelpAutomation />);
    expect(mocks.addLog.mock.calls.filter(([, , details]) => details?.step === "first-launch")).toHaveLength(1);
  });

  it("hosts the guard dialog", () => {
    const { getByTestId } = render(<ConnectionHelpAutomation />);
    expect(getByTestId("guard-dialog")).toBeTruthy();
  });
});
