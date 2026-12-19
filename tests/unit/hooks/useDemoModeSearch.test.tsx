/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "@/components/ui/toaster";
import { __clearToastStateForTests } from "@/hooks/use-toast";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const mocks = vi.hoisted(() => ({
  connectCandidate: vi.fn(),
  discoverConnection: vi.fn(),
  startDeviceDiscovery: vi.fn(),
  discoveryState: { phase: "idle", acknowledged: false, candidates: [] as Array<{ id: string }> },
  savedDevices: { devices: [] as Array<{ id: string; hasPassword: boolean }> },
  notificationVisibility: "errors-only",
}));

vi.mock("@/hooks/useConnectDiscoveredDevice", () => ({
  useConnectDiscoveredDevice: () => ({ busyCandidateId: null, connectCandidate: mocks.connectCandidate }),
}));
vi.mock("@/lib/connection/connectionManager", () => ({
  discoverConnection: (...args: unknown[]) => mocks.discoverConnection(...args),
  getConnectionSnapshot: () => ({ state: "UNKNOWN" }),
  isDemoModePinnedByUser: () => false,
  pinDemoModeByUserChoice: vi.fn(),
}));
vi.mock("@/lib/connection/networkTransitions", () => ({ revalidateConnectionOnResume: vi.fn() }));
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  startDeviceDiscovery: (...args: unknown[]) => mocks.startDeviceDiscovery(...args),
  getDeviceDiscoveryState: () => mocks.discoveryState,
}));
vi.mock("@/lib/savedDevices/store", () => ({ getSavedDevicesSnapshot: () => mocks.savedDevices }));
vi.mock("@/lib/config/appSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config/appSettings")>()),
  loadNotificationVisibility: () => mocks.notificationVisibility,
}));

import { useDemoModeSearch } from "@/hooks/useDemoModeSearch";
import { registerDiscoveryResultsOnScreen } from "@/lib/deviceDiscovery/resultsOnScreen";
import { DEMO_MODE_OFFER_ACCEPTED_SESSION_KEY } from "@/lib/connection/demoOfferAcceptance";
import type { ConnectionState } from "@/lib/connection/connectionManager";
import { NETWORK_TYPE_QUIET_MS, installNetworkTypeRecovery } from "@/lib/connection/networkTypeRecovery";
import { recordNetworkStatus, resetNetworkStatusWatchForTests } from "@/lib/connection/networkStatusWatch";

const found = (overrides: Partial<DeviceDiscoveryCandidate> = {}): DeviceDiscoveryCandidate => ({
  id: "id:a1b2c3@c64-ultimate-a1b2c3",
  address: "192.168.77.20",
  host: "192.168.77.20",
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  firmwareVersion: null,
  fpgaVersion: null,
  coreVersion: null,
  hostname: "C64-Ultimate-A1B2C3",
  uniqueId: "A1B2C3",
  requiresPassword: false,
  alreadySavedDeviceId: null,
  confidence: "verified",
  lastSeenAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

function Harness({ state, enabled = true }: { state: ConnectionState; enabled?: boolean }) {
  useDemoModeSearch(state, { enabled, mayRun: () => true });
  return <Toaster />;
}

const searchResult = (candidates: DeviceDiscoveryCandidate[]) => ({
  candidates,
  scannedHosts: 254,
  elapsedMs: 10,
  unsupported: false,
});

const runFirstSearch = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
};

describe("useDemoModeSearch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    __clearToastStateForTests();
    mocks.connectCandidate.mockReset();
    mocks.discoverConnection.mockReset();
    mocks.startDeviceDiscovery.mockReset();
    mocks.startDeviceDiscovery.mockResolvedValue(searchResult([]));
    mocks.savedDevices = { devices: [] };
    mocks.discoveryState = { phase: "idle", acknowledged: false, candidates: [] };
    mocks.notificationVisibility = "errors-only";
  });

  afterEach(() => vi.useRealTimers());

  it("searches quietly 30 s into Demo Mode, without publishing to the shared discovery store", async () => {
    render(<Harness state="DEMO_ACTIVE" />);
    await runFirstSearch();

    expect(mocks.startDeviceDiscovery).toHaveBeenCalledWith(expect.objectContaining({ silent: true }));
    expect(mocks.startDeviceDiscovery.mock.calls.filter(([options]) => options?.includeLanScan === true)).toEqual([]);
    expect(screen.queryByTestId("app-toast")).toBeNull();
  });

  describe("when the phone switches to Wi-Fi during Demo Mode", () => {
    const switchToWifi = async () => {
      await act(async () => {
        recordNetworkStatus({ online: true, supported: true, transport: "cellular" });
        recordNetworkStatus({ online: true, supported: true, transport: "wifi" });
        await vi.advanceTimersByTimeAsync(NETWORK_TYPE_QUIET_MS + 10);
      });
    };

    let uninstall: () => void;
    beforeEach(() => {
      resetNetworkStatusWatchForTests();
      uninstall = installNetworkTypeRecovery({ mayRun: () => true });
    });
    afterEach(() => uninstall());

    it("searches at once instead of waiting for the first 30 s", async () => {
      render(<Harness state="DEMO_ACTIVE" />);

      await switchToWifi();

      expect(mocks.startDeviceDiscovery).toHaveBeenCalledTimes(1);
    });

    it("does not search when the phone moves to mobile data", async () => {
      render(<Harness state="DEMO_ACTIVE" />);

      await act(async () => {
        recordNetworkStatus({ online: true, supported: true, transport: "wifi" });
        recordNetworkStatus({ online: true, supported: true, transport: "cellular" });
        await vi.advanceTimersByTimeAsync(NETWORK_TYPE_QUIET_MS + 10);
      });

      expect(mocks.startDeviceDiscovery).not.toHaveBeenCalled();
    });

    it("does not search outside Demo Mode", async () => {
      render(<Harness state="OFFLINE_NO_DEMO" />);

      await switchToWifi();

      expect(mocks.startDeviceDiscovery).not.toHaveBeenCalled();
    });
  });

  it("shows one notice with a Connect action, even when notifications are set to errors only", async () => {
    mocks.startDeviceDiscovery.mockResolvedValue(searchResult([found()]));
    render(<Harness state="DEMO_ACTIVE" />);
    await runFirstSearch();

    expect(screen.getByTestId("app-toast-title")).toHaveTextContent("Found your C64. Connect?");
    expect(screen.getByTestId("demo-found-connect")).toHaveTextContent("Connect");
    expect(screen.getAllByTestId("app-toast")).toHaveLength(1);
    expect(mocks.connectCandidate).not.toHaveBeenCalled();
    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("closes the notice by itself after the notification duration without connecting", async () => {
    mocks.startDeviceDiscovery.mockResolvedValue(searchResult([found()]));
    render(<Harness state="DEMO_ACTIVE" />);
    await runFirstSearch();
    expect(screen.getByTestId("demo-found-connect")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_100);
    });

    expect(screen.queryByTestId("app-toast")).toBeNull();
    expect(mocks.connectCandidate).not.toHaveBeenCalled();
  });

  it("takes the notice away when Demo Mode ends, because Connect would no longer have anything to do", async () => {
    mocks.startDeviceDiscovery.mockResolvedValue(searchResult([found()]));
    const { rerender } = render(<Harness state="DEMO_ACTIVE" />);
    await runFirstSearch();
    expect(screen.getByTestId("demo-found-connect")).toBeInTheDocument();

    rerender(<Harness state="REAL_CONNECTED" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(screen.queryByTestId("app-toast")).toBeNull();
  });

  it("shows no notice for a C64 that a picker or the Settings list is showing at that moment", async () => {
    const c64 = found();
    mocks.startDeviceDiscovery.mockResolvedValue(searchResult([c64]));
    const remove = registerDiscoveryResultsOnScreen([c64]);
    render(<Harness state="DEMO_ACTIVE" />);
    await runFirstSearch();

    expect(screen.queryByTestId("app-toast")).toBeNull();
    remove();
  });

  it("shows the notice once nothing shows the C64 any more, as after leaving Settings", async () => {
    const c64 = found();
    mocks.startDeviceDiscovery.mockResolvedValue(searchResult([c64]));
    const remove = registerDiscoveryResultsOnScreen([c64]);
    render(<Harness state="DEMO_ACTIVE" />);
    await runFirstSearch();
    remove();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });

    expect(screen.getByTestId("app-toast-title")).toHaveTextContent("Found your C64. Connect?");
  });

  it("shows the notice for a C64 whose result is complete and not acknowledged but is on no screen", async () => {
    const c64 = found();
    mocks.discoveryState = { phase: "complete", acknowledged: false, candidates: [c64] };
    mocks.startDeviceDiscovery.mockResolvedValue(searchResult([c64]));
    render(<Harness state="DEMO_ACTIVE" />);
    await runFirstSearch();

    expect(screen.getByTestId("app-toast-title")).toHaveTextContent("Found your C64. Connect?");
  });

  it("connects to the one C64 that was found when the action is pressed", async () => {
    const c64 = found();
    mocks.startDeviceDiscovery.mockResolvedValue(searchResult([c64]));
    render(<Harness state="DEMO_ACTIVE" />);
    await runFirstSearch();

    fireEvent.click(screen.getByTestId("demo-found-connect"));

    expect(mocks.connectCandidate).toHaveBeenCalledWith(c64);
    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("hands over to the search that opens the picker when several C64s were found", async () => {
    mocks.startDeviceDiscovery.mockResolvedValue(
      searchResult([found(), found({ id: "id:d4e5f6@c64-ultimate-d4e5f6", address: "192.168.77.21" })]),
    );
    render(<Harness state="DEMO_ACTIVE" />);
    await runFirstSearch();

    fireEvent.click(screen.getByTestId("demo-found-connect"));

    expect(mocks.discoverConnection).toHaveBeenCalledWith("resume");
    expect(mocks.connectCandidate).not.toHaveBeenCalled();
  });

  it("hands over to the search that opens the password prompt when the found C64 needs a password that is not saved", async () => {
    mocks.startDeviceDiscovery.mockResolvedValue(searchResult([found({ requiresPassword: true })]));
    render(<Harness state="DEMO_ACTIVE" />);
    await runFirstSearch();

    fireEvent.click(screen.getByTestId("demo-found-connect"));

    expect(mocks.discoverConnection).toHaveBeenCalledWith("resume");
    expect(mocks.connectCandidate).not.toHaveBeenCalled();
  });

  it("connects directly when the found C64 needs a password that is already saved", async () => {
    const c64 = found({ requiresPassword: true, alreadySavedDeviceId: "saved-1" });
    mocks.savedDevices = { devices: [{ id: "saved-1", hasPassword: true }] };
    mocks.startDeviceDiscovery.mockResolvedValue(searchResult([c64]));
    render(<Harness state="DEMO_ACTIVE" />);
    await runFirstSearch();

    fireEvent.click(screen.getByTestId("demo-found-connect"));

    expect(mocks.connectCandidate).toHaveBeenCalledWith(c64);
  });

  it("does not search outside Demo Mode", async () => {
    render(<Harness state="OFFLINE_NO_DEMO" />);
    await runFirstSearch();

    expect(mocks.startDeviceDiscovery).not.toHaveBeenCalled();
  });

  it("does not search when it is switched off, as in SID Player mode", async () => {
    render(<Harness state="DEMO_ACTIVE" enabled={false} />);
    await runFirstSearch();

    expect(mocks.startDeviceDiscovery).not.toHaveBeenCalled();
  });

  it("stops searching when Demo Mode ends", async () => {
    const view = render(<Harness state="DEMO_ACTIVE" />);
    view.rerender(<Harness state="REAL_CONNECTED" />);
    await runFirstSearch();

    expect(mocks.startDeviceDiscovery).not.toHaveBeenCalled();
  });

  it.each<ConnectionState>(["REAL_CONNECTED", "OFFLINE_NO_DEMO"])(
    "forgets that the Demo Mode offer was accepted once the app is %s",
    (state) => {
      sessionStorage.setItem(DEMO_MODE_OFFER_ACCEPTED_SESSION_KEY, "1");

      render(<Harness state={state} />);

      expect(sessionStorage.getItem(DEMO_MODE_OFFER_ACCEPTED_SESSION_KEY)).toBeNull();
    },
  );

  it("keeps the acceptance while Demo Mode is active", () => {
    sessionStorage.setItem(DEMO_MODE_OFFER_ACCEPTED_SESSION_KEY, "1");

    render(<Harness state="DEMO_ACTIVE" />);

    expect(sessionStorage.getItem(DEMO_MODE_OFFER_ACCEPTED_SESSION_KEY)).toBe("1");
  });
});
