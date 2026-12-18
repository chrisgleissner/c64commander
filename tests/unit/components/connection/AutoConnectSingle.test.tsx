/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const mocks = vi.hoisted(() => ({
  discovery: { phase: "complete", acknowledged: false, candidates: [] as unknown[] },
  connection: { state: "OFFLINE_NO_DEMO" },
  welcomeActive: false,
  autoConnect: vi.fn(),
  returnToOffline: vi.fn(async () => undefined),
}));

vi.mock("@/hooks/useDeviceDiscovery", () => ({ useDeviceDiscovery: () => mocks.discovery }));
vi.mock("@/hooks/useConnectionState", () => ({ useConnectionState: () => mocks.connection }));
vi.mock("@/hooks/useWelcomeActive", () => ({ useWelcomeActive: () => mocks.welcomeActive }));
vi.mock("@/hooks/useAutoConnect", () => ({
  useAutoConnect: () => mocks.autoConnect,
  returnToOffline: () => mocks.returnToOffline(),
}));
vi.mock("@/lib/connection/connectionManager", () => ({ isDemoModePinnedByUser: () => false }));

import { AUTO_CONNECT_CLOSE_AFTER_MS, AutoConnectSingle } from "@/components/connection/AutoConnectSingle";
import {
  beginAutoConnect,
  getAutoConnect,
  markAutoConnected,
  recordAutoConnectAttempt,
  resetAutoConnectForTests,
  soleCandidateToAutoConnect,
} from "@/lib/connection/autoConnectSingle";
import { addSavedDevice, selectSavedDevice } from "@/lib/savedDevices/store";

const found = {
  id: "id:AAAAAA",
  address: "192.0.2.10",
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  hostname: "c64u-aaaaaa",
  uniqueId: "AAAAAA",
  requiresPassword: false,
} as unknown as DeviceDiscoveryCandidate;

const connectingToASavedEntry = () => {
  beginAutoConnect(found);
  addSavedDevice({
    id: "attempted",
    name: "Attempted",
    host: "192.0.2.10",
    httpPort: 80,
    ftpPort: 21,
    telnetPort: 23,
    hasPassword: false,
  });
  recordAutoConnectAttempt("attempted");
  selectSavedDevice("attempted");
};

describe("AutoConnectSingle", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAutoConnectForTests();
    mocks.discovery = {
      phase: "complete",
      acknowledged: false,
      candidates: [found],
      trigger: "startup",
      completedAt: new Date().toISOString(),
    };
    mocks.connection = { state: "OFFLINE_NO_DEMO" };
    mocks.welcomeActive = false;
    mocks.autoConnect.mockReset();
    mocks.returnToOffline.mockClear();
  });

  it("connects to the only C64 a finished search found", () => {
    render(<AutoConnectSingle />);

    expect(mocks.autoConnect).toHaveBeenCalledWith(found);
  });

  it.each([
    [
      "the search found two C64s",
      () => (mocks.discovery.candidates = [found, { ...found, id: "id:B", uniqueId: "B" }]),
    ],
    ["the search is still running", () => (mocks.discovery.phase = "scanning")],
    ["the results were dismissed", () => (mocks.discovery.acknowledged = true)],
    ["the search was started from Settings", () => (mocks.discovery.trigger = "settings")],
    [
      "the finished search is older than a minute, as after a stay in Demo Mode",
      () => (mocks.discovery.completedAt = new Date(Date.now() - 61_000).toISOString()),
    ],
    ["the wizard is open and connects by itself", () => (mocks.welcomeActive = true)],
    ["the app is connected", () => (mocks.connection.state = "REAL_CONNECTED")],
    ["the app is in Demo Mode", () => (mocks.connection.state = "DEMO_ACTIVE")],
  ])("connects to nothing when %s", (_name, arrange) => {
    arrange();

    render(<AutoConnectSingle />);

    expect(mocks.autoConnect).not.toHaveBeenCalled();
  });

  it("shows which C64 it connected to, with Use it focused first and Not this one second", () => {
    beginAutoConnect(found);
    markAutoConnected();

    render(<AutoConnectSingle />);

    expect(screen.getByTestId("auto-connect-device")).toHaveTextContent("C64 Ultimate");
    const buttons = screen.getByTestId("auto-connect-dialog").querySelectorAll("button");
    const labels = Array.from(buttons).map((button) => button.getAttribute("data-testid"));
    expect(labels.indexOf("auto-connect-use-it")).toBeLessThan(labels.indexOf("auto-connect-not-this-one"));
    expect(screen.getByTestId("auto-connect-use-it")).toHaveAttribute("data-open-focus");
  });

  it("keeps the C64 and declines nothing when the user presses Use it", async () => {
    beginAutoConnect(found);
    markAutoConnected();
    render(<AutoConnectSingle />);

    await act(async () => {
      fireEvent.click(screen.getByTestId("auto-connect-use-it"));
    });

    expect(getAutoConnect().phase).toBe("idle");
    expect(mocks.returnToOffline).not.toHaveBeenCalled();
    expect(soleCandidateToAutoConnect([found], "complete")).toBe(found);
  });

  it("takes the C64 back, returns to offline and does not take it again when the user presses Not this one", async () => {
    connectingToASavedEntry();
    markAutoConnected();
    render(<AutoConnectSingle />);

    await act(async () => {
      fireEvent.click(screen.getByTestId("auto-connect-not-this-one"));
    });

    expect(getAutoConnect().phase).toBe("idle");
    expect(mocks.returnToOffline).toHaveBeenCalledTimes(1);
    expect(soleCandidateToAutoConnect([found], "complete")).toBeNull();
  });

  it("leaves the connection alone when the user pressed Not this one after another C64 was selected", async () => {
    connectingToASavedEntry();
    markAutoConnected();
    addSavedDevice({
      id: "newer",
      name: "Newer",
      host: "192.0.2.77",
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      hasPassword: false,
    });
    selectSavedDevice("newer");
    render(<AutoConnectSingle />);

    await act(async () => {
      fireEvent.click(screen.getByTestId("auto-connect-not-this-one"));
    });

    expect(getAutoConnect().phase).toBe("idle");
    expect(mocks.returnToOffline).not.toHaveBeenCalled();
  });

  it("says it is connecting, without buttons, while the connection is being made", () => {
    beginAutoConnect(found);

    render(<AutoConnectSingle />);

    expect(screen.getByTestId("auto-connect-dialog")).toHaveTextContent("Connecting to your C64");
    expect(screen.queryByTestId("auto-connect-use-it")).toBeNull();
    expect(screen.queryByTestId("auto-connect-not-this-one")).toBeNull();
  });

  it("focuses Use it when the connection succeeds while the dialog is already open", async () => {
    beginAutoConnect(found);
    render(<AutoConnectSingle />);
    expect(screen.queryByTestId("auto-connect-use-it")).toBeNull();

    await act(async () => {
      markAutoConnected();
    });

    expect(screen.getByTestId("auto-connect-use-it")).toHaveFocus();
  });

  it("stays out of the way of the welcome while it makes the connection", () => {
    mocks.welcomeActive = true;
    beginAutoConnect(found);

    render(<AutoConnectSingle />);

    expect(screen.queryByTestId("auto-connect-dialog")).toBeNull();
  });

  it("does not end the connection when Escape is pressed while it is being made", async () => {
    beginAutoConnect(found);
    render(<AutoConnectSingle />);

    await act(async () => {
      fireEvent.keyDown(screen.getByTestId("auto-connect-dialog"), { key: "Escape" });
    });

    expect(getAutoConnect().phase).toBe("connecting");
    expect(mocks.returnToOffline).not.toHaveBeenCalled();
  });

  it("keeps the C64 when the dialog is dismissed with Escape", async () => {
    beginAutoConnect(found);
    markAutoConnected();
    render(<AutoConnectSingle />);

    await act(async () => {
      fireEvent.keyDown(screen.getByTestId("auto-connect-dialog"), { key: "Escape" });
    });

    expect(getAutoConnect().phase).toBe("idle");
    expect(mocks.returnToOffline).not.toHaveBeenCalled();
  });

  describe("when the connection takes long", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("offers no way out and ignores Escape until 15 s have passed", async () => {
      beginAutoConnect(found);
      render(<AutoConnectSingle />);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(AUTO_CONNECT_CLOSE_AFTER_MS - 1);
        fireEvent.keyDown(screen.getByTestId("auto-connect-dialog"), { key: "Escape" });
      });

      expect(AUTO_CONNECT_CLOSE_AFTER_MS).toBe(15_000);
      expect(screen.queryByTestId("auto-connect-close")).toBeNull();
      expect(getAutoConnect().phase).toBe("connecting");
    });

    it("shows Close after 15 s, and Close takes the C64 back and returns to offline", async () => {
      connectingToASavedEntry();
      render(<AutoConnectSingle />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AUTO_CONNECT_CLOSE_AFTER_MS);
      });

      fireEvent.click(screen.getByTestId("auto-connect-close"));

      expect(getAutoConnect().phase).toBe("idle");
      expect(soleCandidateToAutoConnect([found], "complete")).toBeNull();
      expect(mocks.returnToOffline).toHaveBeenCalledTimes(1);
    });

    it("lets Escape close the dialog once Close is shown", async () => {
      connectingToASavedEntry();
      render(<AutoConnectSingle />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AUTO_CONNECT_CLOSE_AFTER_MS);
      });

      await act(async () => {
        fireEvent.keyDown(screen.getByTestId("auto-connect-dialog"), { key: "Escape" });
      });

      expect(getAutoConnect().phase).toBe("idle");
      expect(mocks.returnToOffline).toHaveBeenCalledTimes(1);
    });

    it("shows no Close once the connection succeeded", async () => {
      beginAutoConnect(found);
      render(<AutoConnectSingle />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AUTO_CONNECT_CLOSE_AFTER_MS);
        markAutoConnected();
      });

      expect(screen.queryByTestId("auto-connect-close")).toBeNull();
      expect(screen.getByTestId("auto-connect-use-it")).toBeInTheDocument();
    });
  });
});
