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
import { keepPinnedCards } from "@/lib/deviceDiscovery/candidates";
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
import { isCandidateInteractionActive } from "@/lib/deviceDiscovery/candidateInteraction";
import { isDiscoveryResultOnScreen } from "@/lib/deviceDiscovery/resultsOnScreen";
import { MANUAL_ADDRESS_NO_ANSWER } from "@/lib/connection/connectionHelpMessages";
import { SETUP_HINT } from "@/lib/connection/connectionHelpActionMessages";
import { getConnectionHelpSheet, resetConnectionHelpSheetForTests } from "@/lib/connection/connectionHelpSheet";
import { SAVED_DEVICE_SWITCH_SUPERSEDED } from "@/lib/savedDevices/savedDeviceSwitchOutcome";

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

const protectedById = { ...candidate(true) };
const namedSameMachine = {
  ...candidate(false),
  id: "id:aa11@u64",
  address: "192.0.2.14",
  hostname: "u64",
  uniqueId: "AA11",
  requiresPassword: false,
};
const open = candidate(false);

type Event = {
  phase: DeviceDiscoveryState["phase"];
  candidates: DeviceDiscoveryState["candidates"];
  incomplete?: boolean;
  error?: string;
  autoPending?: boolean;
};
const EVENTS: Record<string, Event> = {
  "a first answer": { phase: "scanning", candidates: [open] },
  "a second answer for the same C64": { phase: "scanning", candidates: [protectedById, namedSameMachine] },
  "the search ending complete": { phase: "complete", candidates: [namedSameMachine] },
  "the search ending incomplete": { phase: "complete", candidates: [], incomplete: true },
  "the search ending with an error": { phase: "error", candidates: [], error: "the search failed" },
  "the automatic connection becoming due": { phase: "complete", candidates: [open], autoPending: true },
};

const setSearch = (event: Event) => {
  discoveryState = {
    ...discoveryState,
    phase: event.phase,
    candidates: event.candidates,
    incomplete: Boolean(event.incomplete),
    error: event.error ?? null,
  };
  autoConnectPending = Boolean(event.autoPending);
};

const hostField = () => screen.getByTestId("startup-manual-device-host-input") as HTMLInputElement;
const passwordField = () => screen.getByTestId("startup-device-password-input") as HTMLInputElement;

type Interaction = { start: () => void; field: () => HTMLInputElement; value: string };
const INTERACTIONS: Record<string, Interaction> = {
  "an address field that was tapped with nothing typed": {
    start: () => {
      fireEvent.pointerDown(hostField());
      hostField().focus();
    },
    field: hostField,
    value: "",
  },
  "an address that was typed": {
    start: () => {
      fireEvent.change(hostField(), { target: { value: "192.0.2.50" } });
      hostField().focus();
    },
    field: hostField,
    value: "192.0.2.50",
  },
  "a password that was typed for a found C64": {
    start: () => {
      fireEvent.click(screen.getByTestId(`startup-use-discovered-device-${protectedById.id}`));
      fireEvent.change(passwordField(), { target: { value: "secret" } });
    },
    field: passwordField,
    value: "secret",
  },
  "a check of a typed address that is running": {
    start: () => {
      fireEvent.change(hostField(), { target: { value: "192.0.2.50" } });
      hostField().focus();
      fireEvent.click(screen.getByTestId("startup-manual-device-connect"));
    },
    field: hostField,
    value: "192.0.2.50",
  },
};

describe("what a person is typing in the picker, whatever the search reports", () => {
  beforeEach(() => {
    probeDeviceReachability.mockReset();
    probeDeviceReachability.mockReturnValue(new Promise(() => undefined));
    neverConnected = true;
    autoConnectPending = false;
    savedDevices = { selectedDeviceId: "device-1", devices: [] };
    connectionState = { state: "OFFLINE_NO_DEMO" };
    searchSupport.available = true;
    discoveryState = {
      phase: "complete",
      trigger: "startup",
      startedAt: "2026-06-21T00:00:00.000Z",
      completedAt: "2026-06-21T00:00:08.000Z",
      candidates: [],
      scannedHosts: 254,
      elapsedMs: 8000,
      error: null,
      unsupported: false,
      incomplete: false,
      acknowledged: false,
    };
    resetConnectionHelpStateForTests();
    resetConnectionHelpSheetForTests();
  });

  const openEmptyPicker = async () => {
    renderDialog();
    await flushLazyConnectionHelp();
  };

  it("does not count a picker nobody touched as work, whatever moves the focus into and out of its address field", async () => {
    await openEmptyPicker();
    const field = hostField();
    expect(document.activeElement, "the dialog gives the field the focus").toBe(field);

    act(() => field.blur());
    act(() => field.focus());
    fireEvent.focus(field);
    fireEvent(window, new Event("focus"));

    expect(isCandidateInteractionActive()).toBe(false);
  });

  it("does not count a key that only moves the focus, such as a D-pad key reported as Unidentified", async () => {
    await openEmptyPicker();

    fireEvent.keyDown(hostField(), { key: "Unidentified", code: "DpadDown" });
    fireEvent.keyDown(hostField(), { key: "Tab", code: "Tab" });

    expect(isCandidateInteractionActive()).toBe(false);
  });

  it("stops the automatic connection after a tap in the empty address field", async () => {
    await openEmptyPicker();
    expect(isCandidateInteractionActive()).toBe(false);

    fireEvent.pointerDown(hostField());

    expect(isCandidateInteractionActive()).toBe(true);
  });

  it("stops the automatic connection when an input method starts composing in the empty address field", async () => {
    await openEmptyPicker();

    fireEvent.compositionStart(hostField());

    expect(isCandidateInteractionActive()).toBe(true);
  });

  it("stops the automatic connection after the Enter address action of the connection help, before any character", async () => {
    await openEmptyPicker();
    expect(isCandidateInteractionActive()).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Enter address" }));

    expect(isCandidateInteractionActive()).toBe(true);
  });

  it("releases the interaction when the picker closes because a connection came up, so no later search is held back", async () => {
    const view = renderDialog();
    await flushLazyConnectionHelp();
    fireEvent.change(hostField(), { target: { value: "192.0.2.50" } });
    expect(isCandidateInteractionActive()).toBe(true);

    connectionState = { state: "REAL_CONNECTED" };
    view.rerender(
      <MemoryRouter>
        <DeviceDiscoveryInterstitial />
      </MemoryRouter>,
    );

    await waitFor(() => expect(isCandidateInteractionActive()).toBe(false));
  });

  it("lets the automatic connection go on once an empty address field has lost the focus", async () => {
    await openEmptyPicker();
    fireEvent.pointerDown(hostField());
    expect(isCandidateInteractionActive()).toBe(true);

    fireEvent.blur(hostField());

    expect(isCandidateInteractionActive()).toBe(false);
  });

  it("keeps the address that was typed when its field loses the focus", async () => {
    await openEmptyPicker();
    fireEvent.change(hostField(), { target: { value: "192.0.2.50" } });

    fireEvent.blur(hostField());

    expect(isCandidateInteractionActive()).toBe(true);
  });

  it("closes the password form when discovery removes its card", async () => {
    discoveryState = { ...discoveryState, phase: "scanning", candidates: [protectedById] };
    const view = renderDialog();
    await flushLazyConnectionHelp();
    fireEvent.click(screen.getByTestId(`startup-use-discovered-device-${protectedById.id}`));
    fireEvent.change(passwordField(), { target: { value: "secret" } });
    setSearch({ phase: "complete", candidates: [namedSameMachine] });
    view.rerender(
      <MemoryRouter>
        <DeviceDiscoveryInterstitial />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("startup-device-password-input")).toBeNull();
    expect(isCandidateInteractionActive()).toBe(false);
  });

  for (const [interactionName, interaction] of Object.entries(INTERACTIONS)) {
    for (const [eventName, event] of Object.entries(EVENTS)) {
      it(`keeps ${interactionName}, with its text and its focus, when ${eventName}`, async () => {
        if (interactionName.includes("found C64")) {
          discoveryState = { ...discoveryState, phase: "scanning", candidates: [protectedById] };
        }
        const view = renderDialog();
        await flushLazyConnectionHelp();
        interaction.start();
        const field = interaction.field();
        expect(document.activeElement).toBe(field);

        setSearch(
          interactionName.includes("found C64")
            ? {
                ...event,
                candidates: keepPinnedCards([protectedById], event.candidates, new Set([protectedById.id])),
              }
            : event,
        );
        view.rerender(
          <MemoryRouter>
            <DeviceDiscoveryInterstitial />
          </MemoryRouter>,
        );
        await flushLazyConnectionHelp();

        expect(field.isConnected, "the field is still on the page").toBe(true);
        expect(interaction.field()).toBe(field);
        expect(field.value).toBe(interaction.value);
        expect(document.activeElement, "the field keeps the focus").toBe(field);
        expect(field, "a disabled field loses the focus in a browser").not.toBeDisabled();
      });
    }
  }
});
