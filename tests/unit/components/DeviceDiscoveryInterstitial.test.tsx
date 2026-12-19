/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushLazyConnectionHelp } from "./flushLazyConnectionHelp";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { saveStartupModeByUser } from "@/lib/appMode/appModeStore";
import { beginWelcomeIfDue, resetWelcomeSessionForTests } from "@/lib/welcome/welcomeSession";
import { MemoryRouter } from "react-router-dom";
import { clearLogs, getLogs } from "@/lib/logging";
import type { DeviceDiscoveryState } from "@/lib/deviceDiscovery/types";

const persistDiscoveredDevice = vi.fn(() => ({
  deviceId: "saved-device",
  host: "192.0.2.13",
  httpPort: 80,
  deviceHost: "192.0.2.13",
}));
const searchSupport = vi.hoisted(() => ({ available: true }));
const resolveDiscoveredCandidateIdentity = vi.fn(async (candidate: unknown, _password?: string) => candidate);
const setPasswordForDevice = vi.fn(async () => undefined);
const switchSavedDevice = vi.fn(async () => ({ ok: true, deviceInfo: { product: "Ultimate 64 Elite" } }));
const probeDeviceReachability = vi.fn(async () => ({
  ok: true,
  deviceInfo: { product: "Ultimate 64 Elite", hostname: "u64", unique_id: "38C1BA" },
  error: null,
}));
const setSavedDeviceSwitchProbeWindow = vi.fn();
const addSavedDevice = vi.fn();
const updateSavedDevice = vi.fn();
const reportUserError = vi.fn();
const toast = vi.fn();
const acknowledgeDeviceDiscoveryResults = vi.fn();
const discardUserStartedDeviceDiscovery = vi.fn();
const searchNetworkAddresses = vi.fn(async (_trigger: string) => ({ candidates: [] }));

let neverConnected = true;
vi.mock("@/lib/connection/demoOfferMemory", () => ({ hasNeverConnectedDevice: () => neverConnected }));

let discoveryState: DeviceDiscoveryState;
let connectionState: { state: string };
let savedDevices: {
  selectedDeviceId: string;
  devices: Array<{ id: string; host?: string; hasPassword: boolean; lastSuccessfulConnectionAt?: string | null }>;
};

let autoConnectPending = false;
vi.mock("@/hooks/useAutoConnectPending", () => ({ useAutoConnectPending: () => autoConnectPending }));
vi.mock("@/hooks/useDeviceDiscovery", () => ({
  useDeviceDiscovery: () => discoveryState,
}));

const probeState = { state: "OFFLINE_NO_DEMO", deviceInfo: null };

vi.mock("@/hooks/useConnectionState", () => ({
  useConnectionState: () => connectionState,
  useConnectionProbeState: () => probeState,
}));

vi.mock("@/hooks/useSavedDevices", () => ({
  useSavedDevices: () => savedDevices,
}));

vi.mock("@/hooks/useSavedDeviceSwitching", () => ({
  useSavedDeviceSwitching: () => switchSavedDevice,
}));

vi.mock("@/lib/connection/connectionManager", () => ({
  probeDeviceReachability: (...args: unknown[]) => probeDeviceReachability(...args),
  setSavedDeviceSwitchProbeWindow: (...args: unknown[]) => setSavedDeviceSwitchProbeWindow(...args),
}));

vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  persistDiscoveredDevice: (...args: unknown[]) => persistDiscoveredDevice(...args),
  candidateAsAnswered: (candidate: unknown) => candidate,
  resolveDiscoveredCandidateIdentity: (candidate: unknown, password?: string) =>
    resolveDiscoveredCandidateIdentity(candidate, password),
  acknowledgeDeviceDiscoveryResults: (...args: unknown[]) => acknowledgeDeviceDiscoveryResults(...args),
  networkSearchAvailable: () => searchSupport.available,
  discardUserStartedDeviceDiscovery: (...args: unknown[]) => discardUserStartedDeviceDiscovery(...args),
  searchNetworkAddresses: (trigger: string) => searchNetworkAddresses(trigger),
}));

vi.mock("@/lib/savedDevices/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/savedDevices/store")>();
  return {
    ...actual,
    addSavedDevice: (...args: unknown[]) => addSavedDevice(...args),
    updateSavedDevice: (...args: unknown[]) => updateSavedDevice(...args),
    resolveCanonicalProductFamilyCode: (product?: string | null) => (product?.includes("Ultimate") ? "U64E" : null),
  };
});

vi.mock("@/lib/secureStorage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/secureStorage")>()),
  setPasswordForDevice: (...args: unknown[]) => setPasswordForDevice(...args),
}));

vi.mock("@/hooks/use-toast", () => ({
  toast: (...args: unknown[]) => toast(...args),
}));

vi.mock("@/lib/uiErrors", () => ({
  reportUserError: (...args: unknown[]) => reportUserError(...args),
}));

import { DeviceDiscoveryInterstitial } from "@/components/DeviceDiscoveryInterstitial";
import { getConnectionHelpState, resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";
import { isDiscoveryResultOnScreen } from "@/lib/deviceDiscovery/resultsOnScreen";
import { MANUAL_ADDRESS_NO_ANSWER } from "@/lib/connection/connectionHelpMessages";
import { SETUP_HINT } from "@/lib/connection/connectionHelpActionMessages";
import { getConnectionHelpSheet, resetConnectionHelpSheetForTests } from "@/lib/connection/connectionHelpSheet";
import {
  SAVED_DEVICE_SWITCH_CANCELED,
  SAVED_DEVICE_SWITCH_SUPERSEDED,
} from "@/lib/savedDevices/savedDeviceSwitchOutcome";

const candidate = (requiresPassword = false) => ({
  id: requiresPassword ? "address:192.0.2.14" : "id:38c1ba",
  address: requiresPassword ? "192.0.2.14" : "192.0.2.13",
  host: null,
  httpPort: 80,
  source: ["lan-scan" as const],
  product: requiresPassword ? "C64 Ultimate" : "Ultimate 64 Elite",
  firmwareVersion: requiresPassword ? null : "3.14e",
  fpgaVersion: requiresPassword ? null : "122",
  coreVersion: requiresPassword ? null : "1.4B",
  hostname: requiresPassword ? null : "u64",
  uniqueId: requiresPassword ? null : "38C1BA",
  requiresPassword,
  alreadySavedDeviceId: null,
  confidence: "verified" as const,
  lastSeenAt: "2026-06-21T00:00:00.000Z",
});

const renderDialog = () =>
  render(
    <MemoryRouter>
      <DeviceDiscoveryInterstitial />
    </MemoryRouter>,
  );

describe("DeviceDiscoveryInterstitial", () => {
  beforeEach(() => {
    discoveryState = {
      phase: "complete",
      trigger: "startup",
      startedAt: "2026-06-21T00:00:00.000Z",
      completedAt: "2026-06-21T00:00:08.000Z",
      candidates: [candidate()],
      scannedHosts: 254,
      elapsedMs: 8000,
      error: null,
      unsupported: false,
      incomplete: false,
      acknowledged: false,
    };
    connectionState = { state: "OFFLINE_NO_DEMO" };
    savedDevices = { selectedDeviceId: "device-1", devices: [] };
    persistDiscoveredDevice.mockClear();
    resolveDiscoveredCandidateIdentity.mockClear();
    acknowledgeDeviceDiscoveryResults.mockClear();
    discardUserStartedDeviceDiscovery.mockClear();
    searchNetworkAddresses.mockClear();
    searchSupport.available = true;
    setPasswordForDevice.mockClear();
    switchSavedDevice.mockClear();
    probeDeviceReachability.mockClear();
    probeDeviceReachability.mockResolvedValue({
      ok: true,
      deviceInfo: { product: "Ultimate 64 Elite", hostname: "u64", unique_id: "38C1BA" },
      error: null,
    });
    addSavedDevice.mockClear();
    updateSavedDevice.mockClear();
    reportUserError.mockClear();
    toast.mockClear();
    resetConnectionHelpStateForTests();
    resetConnectionHelpSheetForTests();
    neverConnected = true;
    autoConnectPending = false;
  });

  it("shows automatic startup discovery results while the app is offline", () => {
    renderDialog();

    expect(screen.getByText("Choose your C64")).toBeInTheDocument();
    expect(screen.getByText("Ultimate 64 Elite · u64")).toBeInTheDocument();
    expect(screen.getByText("192.0.2.13 · fw 3.14e · ID 38C1BA")).toBeInTheDocument();
    expect(screen.getByTestId("startup-use-discovered-device-id:38c1ba")).toBeInTheDocument();
  });

  describe("Search this network on No C64 found", () => {
    const withoutResult = () => {
      discoveryState = { ...discoveryState, candidates: [] };
    };

    it("starts no search of the network when the dialog opens, and says what the button does", () => {
      withoutResult();
      renderDialog();

      expect(searchNetworkAddresses).not.toHaveBeenCalled();
      expect(screen.getByTestId("startup-search-network")).toHaveAccessibleDescription(
        "Asks every address on this network. Use it only on a network you own or may search.",
      );
    });

    it("asks the network once per tap, as the trigger of the search that ended, and shows that it searches", async () => {
      withoutResult();
      let finish: (value: { candidates: never[] }) => void = () => undefined;
      searchNetworkAddresses.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
      renderDialog();

      const button = screen.getByTestId("startup-search-network");
      button.focus();
      fireEvent.click(button);

      expect(searchNetworkAddresses).toHaveBeenCalledTimes(1);
      expect(searchNetworkAddresses).toHaveBeenCalledWith("startup");
      const searching = screen.getByTestId("startup-search-network");
      expect(searching).toBe(button);
      expect(searching).toHaveTextContent("Searching this network");
      expect(searching).toHaveAttribute("aria-busy", "true");
      expect(document.activeElement, "the button keeps the focus while it searches").toBe(button);
      await act(async () => finish({ candidates: [] }));
      expect(screen.getByTestId("startup-search-network")).toBeInTheDocument();
      expect(searchNetworkAddresses).toHaveBeenCalledTimes(1);
    });

    it("stops the search of the network when the user leaves the dialog", () => {
      withoutResult();
      searchNetworkAddresses.mockImplementationOnce(() => new Promise(() => undefined));
      renderDialog();
      fireEvent.click(screen.getByTestId("startup-search-network"));

      fireEvent.click(screen.getByTestId("startup-device-discovery-dismiss"));

      expect(discardUserStartedDeviceDiscovery).toHaveBeenCalledTimes(1);
    });

    it("does not stop anything when no search of the network runs", () => {
      withoutResult();
      renderDialog();

      fireEvent.click(screen.getByTestId("startup-device-discovery-dismiss"));

      expect(discardUserStartedDeviceDiscovery).not.toHaveBeenCalled();
    });

    it("is offered next to a list of C64s, with a way to enter an address", () => {
      renderDialog();

      expect(screen.getByTestId("startup-search-network")).toBeInTheDocument();
      expect(screen.getByTestId("startup-enter-address")).toBeInTheDocument();
      expect(screen.queryByTestId("startup-manual-device-panel")).toBeNull();
    });

    it("opens the address form above the list when Enter an address is chosen, and keeps the list", () => {
      renderDialog();

      fireEvent.click(screen.getByTestId("startup-enter-address"));

      expect(screen.getByTestId("startup-manual-device-host-input")).toBeInTheDocument();
      expect(screen.getByTestId("startup-device-discovery-list")).toBeInTheDocument();
      expect(screen.queryByTestId("startup-enter-address")).toBeNull();
    });

    it("keeps the address that is being typed when the search ends or a C64 answers", () => {
      discoveryState = { ...discoveryState, candidates: [] };
      const view = renderDialog();
      fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "c64u.local" } });

      discoveryState = { ...discoveryState, candidates: [candidate()] };
      view.rerender(
        <MemoryRouter>
          <DeviceDiscoveryInterstitial />
        </MemoryRouter>,
      );

      expect(screen.getByTestId("startup-manual-device-host-input")).toHaveValue("c64u.local");
      expect(screen.getByTestId("startup-device-discovery-list")).toBeInTheDocument();
    });

    it("keeps the address that is being typed when the search ends with an error", () => {
      discoveryState = { ...discoveryState, candidates: [] };
      const view = renderDialog();
      fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "c64u.local" } });

      discoveryState = { ...discoveryState, phase: "error", error: "The search stopped" };
      view.rerender(
        <MemoryRouter>
          <DeviceDiscoveryInterstitial />
        </MemoryRouter>,
      );

      expect(screen.getByTestId("startup-manual-device-host-input")).toHaveValue("c64u.local");
    });
  });

  describe("where the app cannot ask the network", () => {
    it("offers no search of the network, with or without a list of C64s, and leaves the address entry", () => {
      searchSupport.available = false;
      discoveryState = { ...discoveryState, candidates: [] };
      const empty = renderDialog();
      expect(screen.queryByTestId("startup-search-network")).toBeNull();
      expect(screen.getByTestId("startup-manual-device-host-input")).toBeInTheDocument();
      empty.unmount();

      discoveryState = { ...discoveryState, candidates: [candidate()] };
      renderDialog();

      expect(screen.queryByTestId("startup-search-network")).toBeNull();
      expect(screen.getByTestId("startup-enter-address")).toBeInTheDocument();
    });
  });

  describe("a search that stopped or did not finish", () => {
    it("opens the dialog with the search and the address form when the search failed without a result", () => {
      discoveryState = { ...discoveryState, phase: "error", error: "The search stopped", candidates: [] };
      renderDialog();

      expect(screen.getByRole("dialog")).toHaveTextContent("Search stopped");
      expect(screen.getByTestId("startup-search-network")).toBeInTheDocument();
      expect(screen.getByTestId("startup-manual-device-host-input")).toBeInTheDocument();
    });

    it("says the search did not finish, not that no C64 was found, when the sweep ran out of time", () => {
      discoveryState = { ...discoveryState, candidates: [], incomplete: true };
      renderDialog();

      expect(screen.getByRole("dialog")).toHaveTextContent("Search not finished");
      expect(screen.getByRole("dialog")).not.toHaveTextContent("No C64 found");
      expect(screen.getByTestId("startup-search-network")).toBeInTheDocument();
    });
  });

  describe("while the search is still running", () => {
    const second = () => ({
      ...candidate(),
      id: "id:aaaaaa",
      address: "192.0.2.40",
      hostname: "attic",
      uniqueId: "AAAAAA",
    });
    const running = (candidates = [candidate()]) => {
      discoveryState = { ...discoveryState, phase: "scanning", completedAt: null, elapsedMs: null, candidates };
    };

    it("offers a C64 that has answered, and says the search goes on", () => {
      running();

      renderDialog();

      expect(screen.getByText("Choose your C64")).toBeInTheDocument();
      expect(screen.getByTestId("startup-device-discovery-searching")).toBeInTheDocument();
      expect(screen.getByTestId("startup-use-discovered-device-id:38c1ba")).toBeInTheDocument();
    });

    it("says nothing while no C64 has answered yet", () => {
      running([]);

      renderDialog();

      expect(screen.queryByText("No C64 found")).toBeNull();
      expect(screen.queryByText("Choose your C64")).toBeNull();
    });

    it("does not offer the results of a settings search", () => {
      running();
      discoveryState = { ...discoveryState, trigger: "settings" };

      renderDialog();

      expect(screen.queryByText("Choose your C64")).toBeNull();
    });

    it("adds a C64 that answers later below the ones shown, without moving them", () => {
      running();
      const view = renderDialog();
      const firstRow = screen.getByTestId("startup-discovered-device-id:38c1ba");

      running([candidate(), second()]);
      view.rerender(
        <MemoryRouter>
          <DeviceDiscoveryInterstitial />
        </MemoryRouter>,
      );

      const rows = screen.getAllByTestId(/^startup-discovered-device-/).map((row) => row.getAttribute("data-testid"));
      expect(rows).toEqual(["startup-discovered-device-id:38c1ba", "startup-discovered-device-id:aaaaaa"]);
      expect(screen.getByTestId("startup-discovered-device-id:38c1ba")).toBe(firstRow);
    });

    it("keeps the list height of a search that ends and of a C64 that answers later, so no row moves", () => {
      running();
      const view = renderDialog();
      const list = () => screen.getByTestId("startup-device-discovery-body");
      expect(list().classList.contains("h-[min(26rem,60vh)]")).toBe(true);

      running([candidate(), second()]);
      view.rerender(
        <MemoryRouter>
          <DeviceDiscoveryInterstitial />
        </MemoryRouter>,
      );
      expect(list().classList.contains("h-[min(26rem,60vh)]")).toBe(true);

      discoveryState = { ...discoveryState, phase: "complete", completedAt: "2026-06-21T00:00:08.000Z" };
      view.rerender(
        <MemoryRouter>
          <DeviceDiscoveryInterstitial />
        </MemoryRouter>,
      );
      expect(list().classList.contains("h-[min(26rem,60vh)]")).toBe(true);
    });

    it("sizes the list to its rows when the search had already ended before the picker opened", () => {
      renderDialog();

      expect(screen.getByTestId("startup-device-discovery-body").classList.contains("h-[min(26rem,60vh)]")).toBe(false);
    });

    it("stays one dialog when the search ends, and keeps the wording that fits a finished search", () => {
      running();
      const view = renderDialog();

      discoveryState = { ...discoveryState, phase: "complete", completedAt: "2026-06-21T00:00:08.000Z" };
      view.rerender(
        <MemoryRouter>
          <DeviceDiscoveryInterstitial />
        </MemoryRouter>,
      );

      expect(screen.getAllByText("Choose your C64")).toHaveLength(1);
      expect(screen.queryByTestId("startup-device-discovery-searching")).toBeNull();
    });

    it("stays closed once dismissed, whether another C64 answers or the search ends", () => {
      running();
      const view = renderDialog();
      fireEvent.click(screen.getByTestId("startup-device-discovery-close"));
      expect(screen.queryByText("Choose your C64")).toBeNull();
      expect(acknowledgeDeviceDiscoveryResults).toHaveBeenCalledTimes(1);
      const rerender = () =>
        view.rerender(
          <MemoryRouter>
            <DeviceDiscoveryInterstitial />
          </MemoryRouter>,
        );

      running([candidate(), second()]);
      rerender();
      expect(screen.queryByText("Choose your C64")).toBeNull();

      discoveryState = { ...discoveryState, phase: "complete", completedAt: "2026-06-21T00:00:08.000Z" };
      rerender();
      expect(screen.queryByText("Choose your C64")).toBeNull();
    });
  });

  it("SPM-FRST-01 raises no device dialog over SID Player, with results waiting or none", () => {
    saveStartupModeByUser("sid-player");
    try {
      renderDialog();
      expect(screen.queryByText("Choose your C64")).toBeNull();

      discoveryState = { ...discoveryState, candidates: [] };
      renderDialog();
      expect(screen.queryByText("No C64 found")).toBeNull();
    } finally {
      saveStartupModeByUser("default");
    }
  });

  it("raises no picker and no manual address prompt while the welcome is open, with results waiting or none", () => {
    beginWelcomeIfDue();
    try {
      renderDialog();
      expect(screen.queryByText("Choose your C64")).toBeNull();

      discoveryState = { ...discoveryState, candidates: [] };
      renderDialog();
      expect(screen.queryByText("No C64 found")).toBeNull();
    } finally {
      resetWelcomeSessionForTests();
    }
  });

  it("keeps automatic startup discovery results visible if a background probe already connected", () => {
    connectionState = { state: "REAL_CONNECTED" };

    renderDialog();

    expect(screen.getByText("Choose your C64")).toBeInTheDocument();
    expect(screen.getByTestId("startup-use-discovered-device-id:38c1ba")).toBeInTheDocument();
  });

  it("does not show settings-triggered discovery results as a startup popup", () => {
    discoveryState = { ...discoveryState, trigger: "settings" };

    renderDialog();

    // The dialog portals to document.body, so a container assertion would pass either way.
    expect(screen.queryByText("Choose your C64")).not.toBeInTheDocument();
  });

  it("does not ask which C64 to use while the only C64 that was found is being connected", () => {
    autoConnectPending = true;

    renderDialog();

    expect(screen.queryByText("Choose your C64")).toBeNull();
    expect(isDiscoveryResultOnScreen(discoveryState.candidates[0])).toBe(false);
  });

  it("marks the C64s it offers as on screen while the picker is open, and not after it closes", () => {
    const view = renderDialog();
    expect(screen.getByText("Choose your C64")).toBeInTheDocument();
    expect(isDiscoveryResultOnScreen(discoveryState.candidates[0])).toBe(true);

    view.unmount();
    expect(isDiscoveryResultOnScreen(discoveryState.candidates[0])).toBe(false);
  });

  it("marks no C64 as on screen when the picker is not offered", () => {
    connectionState = { state: "DEMO_ACTIVE" };

    renderDialog();

    expect(screen.queryByText("Choose your C64")).toBeNull();
    expect(isDiscoveryResultOnScreen(discoveryState.candidates[0])).toBe(false);
  });

  it("opens a manual host prompt when automatic startup discovery finds no devices", () => {
    discoveryState = { ...discoveryState, candidates: [] };

    renderDialog();

    expect(screen.getByText("No C64 found")).toBeInTheDocument();
    expect(screen.getByTestId("startup-manual-device-panel")).toBeInTheDocument();
    expect(screen.getByTestId("startup-manual-device-host-input")).toBeInTheDocument();
    expect(screen.getByTestId("startup-manual-device-connect")).toHaveTextContent("Connect");
  });

  it("does not prompt for a manual host once the app is connected to a real device", () => {
    discoveryState = { ...discoveryState, candidates: [] };
    connectionState = { state: "REAL_CONNECTED" };

    renderDialog();

    expect(screen.queryByText("No C64 found")).not.toBeInTheDocument();
    expect(screen.queryByTestId("startup-manual-device-panel")).not.toBeInTheDocument();
  });

  it("does not prompt for a host when the device that has worked before is out of reach", () => {
    // Leaving home: the saved device stops answering, and a later automatic scan finds nothing.
    discoveryState = { ...discoveryState, trigger: "resume", candidates: [] };
    savedDevices = {
      selectedDeviceId: "device-1",
      devices: [
        { id: "device-1", host: "c64u", hasPassword: false, lastSuccessfulConnectionAt: "2026-06-20T21:00:00.000Z" },
      ],
    };

    renderDialog();

    expect(screen.queryByText("No C64 found")).not.toBeInTheDocument();
    expect(screen.queryByTestId("startup-manual-device-host-input")).not.toBeInTheDocument();
  });

  it("saves and selects a reachable manual host from the no-device startup dialog", async () => {
    discoveryState = { ...discoveryState, candidates: [] };
    renderDialog();

    fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "c64u" } });
    fireEvent.click(screen.getByTestId("startup-manual-device-connect"));

    await waitFor(() => {
      expect(probeDeviceReachability).toHaveBeenCalledWith({ deviceHost: "c64u" });
      expect(addSavedDevice).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "manual-c64u-80",
          host: "c64u",
          httpPort: 80,
          lastKnownProduct: "U64E",
          lastKnownHostname: "u64",
          lastKnownUniqueId: "38C1BA",
          hasPassword: false,
        }),
      );
      expect(switchSavedDevice).toHaveBeenCalledWith("manual-c64u-80");
    });
  });

  it("logs each manual connection attempt by its outcome alone, never the address", async () => {
    discoveryState = { ...discoveryState, candidates: [] };
    clearLogs();
    probeDeviceReachability.mockResolvedValueOnce({
      ok: false,
      deviceInfo: null,
      error: new Error("refused"),
      restOutcome: "refused",
    });
    renderDialog();

    fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "192.168.1.146" } });
    fireEvent.click(screen.getByTestId("startup-manual-device-connect"));

    await waitFor(() =>
      expect(getLogs().find((entry) => entry.message === "Connection setup")?.details).toEqual({
        step: "manual-connect",
        outcome: "refused",
      }),
    );
    expect(JSON.stringify(getLogs().filter((entry) => entry.message === "Connection setup"))).not.toContain(
      "192.168.1.146",
    );
  });

  it.each([
    ["superseded", SAVED_DEVICE_SWITCH_SUPERSEDED],
    ["canceled", SAVED_DEVICE_SWITCH_CANCELED],
  ])("does not announce a manual host as selected when its device switch was %s", async (_name, outcome) => {
    discoveryState = { ...discoveryState, candidates: [] };
    switchSavedDevice.mockResolvedValueOnce(outcome as never);
    renderDialog();

    fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "c64u" } });
    fireEvent.click(screen.getByTestId("startup-manual-device-connect"));

    await waitFor(() => expect(switchSavedDevice).toHaveBeenCalledWith("manual-c64u-80"));
    await waitFor(() => expect(screen.getByTestId("startup-manual-device-connect")).not.toBeDisabled());
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Device selected" }));
  });

  it("validates an empty manual host before probing", () => {
    discoveryState = { ...discoveryState, candidates: [] };
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-manual-device-connect"));

    expect(screen.getByRole("alert")).toHaveTextContent("Enter your C64's name or address.");
    expect(probeDeviceReachability).not.toHaveBeenCalled();
  });

  it("asks for a password before saving a manually entered password-protected host", async () => {
    discoveryState = { ...discoveryState, candidates: [] };
    probeDeviceReachability.mockResolvedValueOnce({ ok: false, deviceInfo: null, error: "HTTP 403" });
    renderDialog();

    fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "192.0.2.14" } });
    fireEvent.click(screen.getByTestId("startup-manual-device-connect"));

    await waitFor(() => {
      expect(screen.getByTestId("startup-device-password-panel")).toBeInTheDocument();
    });
    expect(addSavedDevice).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("startup-device-password-confirm"));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter the network password");

    probeDeviceReachability.mockResolvedValueOnce({
      ok: true,
      deviceInfo: { product: "C64 Ultimate", hostname: "c64u", unique_id: "C64U-1" },
      error: null,
    });
    fireEvent.change(screen.getByTestId("startup-device-password-input"), { target: { value: "secret" } });
    fireEvent.click(screen.getByTestId("startup-device-password-confirm"));

    await waitFor(() => {
      expect(probeDeviceReachability).toHaveBeenLastCalledWith({
        deviceHost: "192.0.2.14",
        password: "secret",
      });
      expect(addSavedDevice).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "manual-192-0-2-14-80",
          host: "192.0.2.14",
          hasPassword: false,
        }),
      );
      expect(setPasswordForDevice).toHaveBeenCalledWith("manual-192-0-2-14-80", "secret");
      expect(updateSavedDevice).toHaveBeenCalledWith("manual-192-0-2-14-80", { hasPassword: true });
      expect(switchSavedDevice).toHaveBeenCalledWith("manual-192-0-2-14-80");
    });
  });

  it("keeps the manual password prompt while host edits normalize to the same target", async () => {
    discoveryState = { ...discoveryState, candidates: [] };
    probeDeviceReachability.mockResolvedValueOnce({ ok: false, deviceInfo: null, error: "HTTP 403" });
    renderDialog();

    fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "c64u" } });
    fireEvent.click(screen.getByTestId("startup-manual-device-connect"));

    await waitFor(() => {
      expect(screen.getByTestId("startup-device-password-panel")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId("startup-device-password-input"), { target: { value: "secret" } });
    fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: " C64U " } });

    expect(screen.getByTestId("startup-device-password-panel")).toBeInTheDocument();
    expect(screen.getByTestId("startup-device-password-input")).toHaveValue("secret");

    fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "u64" } });

    expect(screen.queryByTestId("startup-device-password-panel")).not.toBeInTheDocument();
  });

  it("updates an existing manual host and stores its confirmed password", async () => {
    discoveryState = { ...discoveryState, candidates: [] };
    savedDevices = { selectedDeviceId: "device-1", devices: [{ id: "known-c64u", host: "c64u", hasPassword: false }] };
    probeDeviceReachability
      .mockResolvedValueOnce({ ok: false, deviceInfo: null, error: "HTTP 403" })
      .mockResolvedValueOnce({
        ok: true,
        deviceInfo: { product: "C64 Ultimate", hostname: "c64u", unique_id: "C64U-1" },
        error: null,
      });
    renderDialog();

    fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "c64u" } });
    fireEvent.click(screen.getByTestId("startup-manual-device-connect"));

    await waitFor(() => {
      expect(screen.getByTestId("startup-device-password-panel")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId("startup-device-password-input"), { target: { value: "secret" } });
    fireEvent.click(screen.getByTestId("startup-device-password-confirm"));

    await waitFor(() => {
      expect(updateSavedDevice).toHaveBeenCalledWith(
        "known-c64u",
        expect.objectContaining({
          host: "c64u",
          httpPort: 80,
          lastKnownProduct: "U64E",
          lastKnownHostname: "c64u",
          lastKnownUniqueId: "C64U-1",
          hasPassword: true,
        }),
      );
      expect(addSavedDevice).not.toHaveBeenCalled();
      expect(setPasswordForDevice).toHaveBeenCalledWith("known-c64u", "secret");
      expect(switchSavedDevice).toHaveBeenCalledWith("known-c64u");
    });
  });

  it("reports probe errors from manual host checks", async () => {
    discoveryState = { ...discoveryState, candidates: [] };
    probeDeviceReachability.mockRejectedValueOnce(new Error("network down"));
    renderDialog();

    fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "c64u" } });
    fireEvent.click(screen.getByTestId("startup-manual-device-connect"));

    await waitFor(() => {
      expect(reportUserError).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "STARTUP_MANUAL_DEVICE_CONNECT",
          deviceHost: "c64u",
          description: "network down",
        }),
      );
    });
    expect(screen.getByRole("alert")).toHaveTextContent("network down");
  });

  it("reports probe errors while confirming a manual device password", async () => {
    discoveryState = { ...discoveryState, candidates: [] };
    probeDeviceReachability
      .mockResolvedValueOnce({ ok: false, deviceInfo: null, error: "HTTP 403" })
      .mockRejectedValueOnce(new Error("password check failed"));
    renderDialog();

    fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "c64u" } });
    fireEvent.click(screen.getByTestId("startup-manual-device-connect"));

    await waitFor(() => {
      expect(screen.getByTestId("startup-device-password-panel")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId("startup-device-password-input"), { target: { value: "secret" } });
    fireEvent.click(screen.getByTestId("startup-device-password-confirm"));

    await waitFor(() => {
      expect(reportUserError).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "STARTUP_MANUAL_DEVICE_PASSWORD",
          deviceHost: "c64u",
          description: "password check failed",
        }),
      );
    });
    expect(screen.getByRole("alert")).toHaveTextContent("password check failed");
  });

  it("saves a discovered device without switching to it", async () => {
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-save-discovered-device-id:38c1ba"));

    await waitFor(() => {
      expect(persistDiscoveredDevice).toHaveBeenCalledWith(discoveryState.candidates[0], { select: false });
    });
    expect(switchSavedDevice).not.toHaveBeenCalled();
    expect(screen.getByTestId("startup-save-discovered-device-id:38c1ba")).toHaveTextContent("Saved");
  });

  it("selects a discovered device through the saved-device switching path", async () => {
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-use-discovered-device-id:38c1ba"));

    await waitFor(() => {
      expect(persistDiscoveredDevice).toHaveBeenCalledWith(discoveryState.candidates[0], { select: false });
      expect(switchSavedDevice).toHaveBeenCalledWith("saved-device", {
        isCurrent: expect.any(Function),
        claim: expect.any(Object),
        password: undefined,
      });
    });
  });

  // A protected Ultimate on Ethernet and Wi-Fi is listed once per address with no unique id. With the
  // password typed, its identity is read first so it lands on the saved entry it already has.
  it("saves a password-protected device under the identity read with the typed password", async () => {
    const identified = { ...candidate(true), uniqueId: "DUAL01", alreadySavedDeviceId: "known" };
    resolveDiscoveredCandidateIdentity.mockResolvedValueOnce(identified);
    discoveryState = { ...discoveryState, candidates: [candidate(true)] };
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-use-discovered-device-address:192.0.2.14"));
    fireEvent.change(screen.getByTestId("startup-device-password-input"), { target: { value: "secret" } });
    fireEvent.click(screen.getByTestId("startup-device-password-confirm"));

    await waitFor(() => {
      expect(resolveDiscoveredCandidateIdentity).toHaveBeenCalledWith(discoveryState.candidates[0], "secret");
      expect(persistDiscoveredDevice).toHaveBeenCalledWith(identified, { select: false });
    });
  });

  it("asks for a password before using a password-protected discovered device", async () => {
    discoveryState = {
      ...discoveryState,
      candidates: [candidate(true)],
    };
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-use-discovered-device-address:192.0.2.14"));

    expect(screen.getByTestId("startup-device-password-panel")).toBeInTheDocument();
    expect(persistDiscoveredDevice).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("startup-device-password-confirm"));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter the network password");

    fireEvent.change(screen.getByTestId("startup-device-password-input"), { target: { value: "secret" } });
    fireEvent.click(screen.getByTestId("startup-device-password-confirm"));

    await waitFor(() => {
      expect(persistDiscoveredDevice).toHaveBeenCalledWith(discoveryState.candidates[0], { select: false });
      expect(setPasswordForDevice).toHaveBeenCalledWith("saved-device", "secret");
      expect(switchSavedDevice).toHaveBeenCalledWith("saved-device", {
        isCurrent: expect.any(Function),
        claim: expect.any(Object),
        password: "secret",
      });
    });
  });

  it("uses a password-protected device without prompting when a saved password exists", async () => {
    discoveryState = {
      ...discoveryState,
      candidates: [{ ...candidate(true), alreadySavedDeviceId: "known" }],
    };
    savedDevices = { selectedDeviceId: "device-1", devices: [{ id: "known", hasPassword: true }] };
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-use-discovered-device-address:192.0.2.14"));

    await waitFor(() => {
      expect(persistDiscoveredDevice).toHaveBeenCalledWith(discoveryState.candidates[0], { select: false });
    });
    expect(screen.queryByTestId("startup-device-password-panel")).not.toBeInTheDocument();
    expect(setPasswordForDevice).not.toHaveBeenCalled();
  });

  it("asks for a password when the C64 refuses the saved one", async () => {
    probeDeviceReachability.mockResolvedValueOnce({ ok: false, deviceInfo: null, error: "HTTP 403" } as never);
    discoveryState = {
      ...discoveryState,
      candidates: [{ ...candidate(true), alreadySavedDeviceId: "known" }],
    };
    savedDevices = { selectedDeviceId: "device-1", devices: [{ id: "known", hasPassword: true }] };
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-use-discovered-device-address:192.0.2.14"));

    expect(await screen.findByTestId("startup-device-password-panel")).toBeInTheDocument();
    expect(persistDiscoveredDevice).not.toHaveBeenCalled();
  });

  it("marks a saved device as having a password only after the password was stored", async () => {
    setPasswordForDevice.mockRejectedValueOnce(new Error("keystore unavailable"));
    discoveryState = { ...discoveryState, candidates: [candidate(true)] };
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-save-discovered-device-address:192.0.2.14"));
    fireEvent.change(screen.getByTestId("startup-device-password-input"), { target: { value: "hunter2" } });
    fireEvent.click(screen.getByTestId("startup-device-password-confirm"));

    await waitFor(() => expect(reportUserError).toHaveBeenCalled());
    expect(updateSavedDevice).not.toHaveBeenCalledWith("saved-device", { hasPassword: true });
  });

  it("saves a password-protected device and stores the entered password", async () => {
    discoveryState = { ...discoveryState, candidates: [candidate(true)] };
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-save-discovered-device-address:192.0.2.14"));
    expect(screen.getByTestId("startup-device-password-panel")).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("startup-device-password-input"), { target: { value: "hunter2" } });
    fireEvent.click(screen.getByTestId("startup-device-password-confirm"));

    await waitFor(() => {
      expect(persistDiscoveredDevice).toHaveBeenCalledWith(discoveryState.candidates[0], { select: false });
      expect(setPasswordForDevice).toHaveBeenCalledWith("saved-device", "hunter2");
    });
    expect(switchSavedDevice).not.toHaveBeenCalled();
    expect(screen.queryByTestId("startup-device-password-panel")).not.toBeInTheDocument();
  });

  it("reports an error when saving a discovered device fails", async () => {
    persistDiscoveredDevice.mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-save-discovered-device-id:38c1ba"));

    await waitFor(() => {
      expect(reportUserError).toHaveBeenCalledWith(
        expect.objectContaining({ operation: "DEVICE_DISCOVERY_SAVE", deviceHost: "192.0.2.13" }),
      );
    });
    expect(screen.getByTestId("startup-save-discovered-device-id:38c1ba")).toHaveTextContent("Save");
  });

  it("reports an error when the follow-up connection check fails", async () => {
    switchSavedDevice.mockResolvedValueOnce({ ok: false, error: "device did not answer" });
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-use-discovered-device-id:38c1ba"));

    await waitFor(() => {
      expect(reportUserError).toHaveBeenCalledWith(
        expect.objectContaining({ operation: "DEVICE_DISCOVERY_SELECT", deviceHost: "192.0.2.13" }),
      );
    });
  });

  it("stays silent when a newer device switch supersedes the discovered-device selection", async () => {
    const { SAVED_DEVICE_SWITCH_SUPERSEDED } = await import("@/lib/savedDevices/savedDeviceSwitchOutcome");
    switchSavedDevice.mockResolvedValueOnce(SAVED_DEVICE_SWITCH_SUPERSEDED as never);
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-use-discovered-device-id:38c1ba"));

    await waitFor(() =>
      expect(switchSavedDevice).toHaveBeenCalledWith("saved-device", {
        isCurrent: expect.any(Function),
        claim: expect.any(Object),
        password: undefined,
      }),
    );
    await waitFor(() => expect(screen.getByTestId("startup-use-discovered-device-id:38c1ba")).not.toBeDisabled());
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Discovered device selected" }));
    expect(reportUserError).not.toHaveBeenCalled();
  });

  it("cancels the password prompt without saving", () => {
    discoveryState = { ...discoveryState, candidates: [candidate(true)] };
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-use-discovered-device-address:192.0.2.14"));
    expect(screen.getByTestId("startup-device-password-panel")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("startup-device-password-cancel"));
    expect(screen.queryByTestId("startup-device-password-panel")).not.toBeInTheDocument();
    expect(persistDiscoveredDevice).not.toHaveBeenCalled();
  });

  it("dismisses and routes to Settings from the footer action", () => {
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-device-discovery-open-settings"));

    expect(screen.queryByText("Choose your C64")).not.toBeInTheDocument();
  });

  it("dismisses on dialog close (Escape)", () => {
    renderDialog();
    expect(screen.getByText("Choose your C64")).toBeInTheDocument();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    expect(screen.queryByText("Choose your C64")).not.toBeInTheDocument();
  });

  it("acknowledges the discovery results into the shared store when dismissed with Not now (HARD19-028)", () => {
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-device-discovery-dismiss"));

    // Without this, one "Not now" would leave the ConnectionController gate
    // permanently blocking every automatic reconnection path for the session.
    expect(acknowledgeDeviceDiscoveryResults).toHaveBeenCalledTimes(1);
  });

  it("acknowledges the discovery results when dismissed via Open Settings (HARD19-028)", () => {
    renderDialog();

    fireEvent.click(screen.getByTestId("startup-device-discovery-open-settings"));

    expect(acknowledgeDeviceDiscoveryResults).toHaveBeenCalledTimes(1);
  });
  describe("connection help", () => {
    const scanning = () => {
      discoveryState = {
        ...discoveryState,
        phase: "scanning",
        completedAt: null,
        candidates: [],
        acknowledged: false,
      };
    };

    it("records how many devices the search found", () => {
      renderDialog();
      expect(getConnectionHelpState().discovery).toEqual({ ran: true, count: 1 });
    });

    it("records an empty search, and shows the card in place of a bare failure when nothing was found", async () => {
      discoveryState = { ...discoveryState, candidates: [] };
      renderDialog();

      expect(getConnectionHelpState().discovery).toEqual({ ran: true, count: 0 });
      const card = await screen.findByTestId("startup-connection-help-card");
      expect(card).toHaveAttribute("data-situation", "c64-not-answering");
      expect(screen.getByTestId("startup-connection-help-primary")).toHaveTextContent("Try again");
    });

    it("does not show the card over a list of found devices", async () => {
      renderDialog();
      await flushLazyConnectionHelp();
      expect(screen.queryByTestId("startup-connection-help-card")).toBeNull();
    });

    it("moves focus to the host field when the card asks for an address", async () => {
      discoveryState = { ...discoveryState, candidates: [] };
      renderDialog();
      screen.getByTestId("startup-manual-device-connect").focus();

      fireEvent.click(await screen.findByTestId("startup-connection-help-secondary"));

      expect(screen.getByTestId("startup-manual-device-host-input")).toHaveFocus();
    });

    it("records the typed host when it is submitted and shows the card, not the probe's text, when it fails", async () => {
      discoveryState = { ...discoveryState, candidates: [] };
      probeDeviceReachability.mockResolvedValueOnce({ ok: false, deviceInfo: null, error: "HTTP 500 raw text" });
      renderDialog();

      fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "192.0.2.50" } });
      fireEvent.click(screen.getByTestId("startup-manual-device-connect"));

      await waitFor(() => expect(getConnectionHelpState().manualHost).toBe("192.0.2.50"));
      await waitFor(() => expect(screen.getByTestId("startup-manual-device-connect")).not.toBeDisabled());
      expect(screen.queryByText("HTTP 500 raw text")).toBeNull();
      expect(screen.getByRole("alert")).toHaveTextContent(MANUAL_ADDRESS_NO_ANSWER);
      expect(await screen.findByTestId("startup-connection-help-card")).toBeInTheDocument();
    });

    it("tries the typed address again when Try again is chosen after it failed", async () => {
      discoveryState = { ...discoveryState, candidates: [] };
      probeDeviceReachability.mockResolvedValueOnce({ ok: false, deviceInfo: null, error: "HTTP 500" });
      renderDialog();
      fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "192.0.2.50" } });
      fireEvent.click(screen.getByTestId("startup-manual-device-connect"));
      await waitFor(() => expect(screen.getByTestId("startup-manual-device-connect")).not.toBeDisabled());

      fireEvent.click(await screen.findByTestId("startup-connection-help-primary"));

      await waitFor(() => expect(probeDeviceReachability).toHaveBeenCalledTimes(2));
      expect(probeDeviceReachability).toHaveBeenLastCalledWith({ deviceHost: "192.0.2.50" });
    });

    it("forgets the typed host once it connects", async () => {
      discoveryState = { ...discoveryState, candidates: [] };
      renderDialog();

      fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "192.0.2.50" } });
      fireEvent.click(screen.getByTestId("startup-manual-device-connect"));

      await waitFor(() => expect(switchSavedDevice).toHaveBeenCalled());
      await waitFor(() => expect(getConnectionHelpState().manualHost).toBeNull());
    });

    it("forgets the typed host when the dialog is dismissed", async () => {
      discoveryState = { ...discoveryState, candidates: [] };
      probeDeviceReachability.mockResolvedValueOnce({ ok: false, deviceInfo: null, error: "HTTP 500" });
      renderDialog();
      fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "192.0.2.50" } });
      fireEvent.click(screen.getByTestId("startup-manual-device-connect"));
      await waitFor(() => expect(getConnectionHelpState().manualHost).toBe("192.0.2.50"));

      fireEvent.click(screen.getByTestId("startup-device-discovery-dismiss"));

      expect(getConnectionHelpState().manualHost).toBeNull();
    });

    it("forgets the typed host when a background reconnect closes the dialog", async () => {
      discoveryState = { ...discoveryState, candidates: [] };
      probeDeviceReachability.mockResolvedValueOnce({ ok: false, deviceInfo: null, error: "HTTP 500" });
      const view = renderDialog();
      fireEvent.change(screen.getByTestId("startup-manual-device-host-input"), { target: { value: "192.0.2.50" } });
      fireEvent.click(screen.getByTestId("startup-manual-device-connect"));
      await waitFor(() => expect(getConnectionHelpState().manualHost).toBe("192.0.2.50"));

      connectionState = { state: "REAL_CONNECTED" };
      view.rerender(
        <MemoryRouter>
          <DeviceDiscoveryInterstitial />
        </MemoryRouter>,
      );

      await waitFor(() => expect(getConnectionHelpState().manualHost).toBeNull());
    });

    it("offers the setup hint from the start of the very first search", async () => {
      scanning();
      renderDialog();

      expect(await screen.findByTestId("connection-help-setup-hint-panel")).toHaveTextContent(SETUP_HINT.text);
      const action = screen.getByTestId("connection-help-setup-hint");
      expect(action).toHaveTextContent(SETUP_HINT.action);

      fireEvent.click(action);

      expect(getConnectionHelpSheet()).toEqual({ open: true, situation: "first-setup", fallback: null });
    });

    it("shows no setup hint while the welcome is open", async () => {
      beginWelcomeIfDue();
      try {
        scanning();
        renderDialog();
        await flushLazyConnectionHelp();

        expect(screen.queryByTestId("connection-help-setup-hint-panel")).toBeNull();
      } finally {
        resetWelcomeSessionForTests();
      }
    });

    it("shows no setup hint to someone whose C64 has connected before", async () => {
      scanning();
      neverConnected = false;
      renderDialog();
      await flushLazyConnectionHelp();
      expect(screen.queryByTestId("connection-help-setup-hint")).toBeNull();
    });

    it("shows no setup hint during a search the user started, or once the search is over", async () => {
      scanning();
      discoveryState = { ...discoveryState, trigger: "settings" };
      renderDialog();
      await flushLazyConnectionHelp();
      expect(screen.queryByTestId("connection-help-setup-hint")).toBeNull();
    });

    it("shows no setup hint over SID Player", async () => {
      scanning();
      saveStartupModeByUser("sid-player");
      try {
        renderDialog();
        await flushLazyConnectionHelp();
        expect(screen.queryByTestId("connection-help-setup-hint")).toBeNull();
      } finally {
        saveStartupModeByUser("default");
      }
    });
  });
});
