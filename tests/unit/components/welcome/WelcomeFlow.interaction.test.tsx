/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  isCandidateInteractionActive,
  pinnedCandidateIds,
  resetCandidateInteractionForTests,
} from "@/lib/deviceDiscovery/candidateInteraction";

const mocks = vi.hoisted(() => ({
  connection: { state: "OFFLINE_NO_DEMO", deviceInfo: null as Record<string, string> | null },
  found: { devices: [] as unknown[], searching: false, phase: "idle" } as {
    devices: unknown[];
    searching: boolean;
    phase?: string;
    incomplete?: boolean;
  },
  check: {
    phase: "idle",
    message: null as string | null,
    tryAgain: vi.fn(async () => undefined),
    run: vi.fn(async (start: (signal: AbortSignal) => unknown) => start(new AbortController().signal)),
    cancel: vi.fn(),
  },
  acknowledge: vi.fn(),
  watch: vi.fn(),
  connectCandidate: vi.fn(async () => true),
  onConnected: { current: (() => undefined) as () => void },
  actions: {
    chooseSidPlayer: vi.fn(async () => undefined),
    chooseDemo: vi.fn(async () => undefined),
    undoChoice: vi.fn(async () => undefined),
    finishWelcome: vi.fn(),
    leaveWelcome: vi.fn(async () => undefined),
    leaveSidPlayer: vi.fn(async () => undefined),
    leaveStartupModeForConnectedC64: vi.fn(),
  },
  startDiscovery: vi.fn(async () => ({ candidates: [] })),
  mode: "first-run" as "first-run" | "update" | "manual",
  saveHost: vi.fn(async () => ({ status: "saved", host: "c64u.local", deviceId: "d", switchRequired: false })),
  recordChoice: vi.fn(),
  card: vi.fn(),
  situation: "c64-not-answering",
  appMode: "full" as "full" | "sid-player",
  autoPending: false,
  sole: null as unknown,
  autoConnect: vi.fn(),
  wakeLock: vi.fn(),
  searchAvailable: true,
}));

vi.mock("@/lib/appMode/appModeStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/appMode/appModeStore")>()),
  useAppMode: () => mocks.appMode,
}));
vi.mock("@/hooks/useScreenWakeLock", () => ({
  useScreenWakeLock: (active: boolean, maxHoldMs?: number) => mocks.wakeLock(active, maxHoldMs),
}));
vi.mock("@/hooks/useAutoConnect", () => ({ useAutoConnect: () => mocks.autoConnect }));
vi.mock("@/hooks/useConnectionHelp", () => ({
  useConnectionHelp: () => ({ diagnosis: { id: mocks.situation, likely: [] } }),
}));
vi.mock("@/hooks/useConnectionState", () => ({
  useConnectionProbeState: () => mocks.connection,
  useConnectionState: () => mocks.connection,
}));
vi.mock("@/hooks/useDeviceDiscovery", () => ({ useDeviceDiscovery: () => ({}) }));
vi.mock("@/hooks/useWelcomeFoundDevices", () => ({ useWelcomeFoundDevices: () => mocks.found }));
vi.mock("@/hooks/useWelcomeConnectCheck", () => ({ useWelcomeConnectCheck: () => mocks.check }));
vi.mock("@/hooks/useSetupWatch", () => ({
  useWelcomeConnectWatch: (open: boolean, host: string | null) => mocks.watch(open, host),
}));
vi.mock("@/hooks/useConnectDiscoveredDevice", () => ({
  useConnectDiscoveredDevice: (onConnected: () => void) => {
    mocks.onConnected.current = onConnected;
    return { busyCandidateId: null, connectCandidate: mocks.connectCandidate };
  },
}));
vi.mock("@/lib/welcome/welcomeActions", () => mocks.actions);
vi.mock("@/lib/welcome/welcomeSession", () => ({
  recordWelcomeChoice: mocks.recordChoice,
  getWelcomeMode: () => mocks.mode,
}));
vi.mock("@/lib/connection/hostEdit", () => ({ getConfiguredHost: () => "c64u" }));
vi.mock("@/hooks/useCheckedHostSave", () => ({
  useCheckedHostSave:
    () =>
    (...args: unknown[]) =>
      (mocks.saveHost as (...a: unknown[]) => unknown)(...args),
}));
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  acknowledgeDeviceDiscoveryResults: () => mocks.acknowledge(),
  networkSearchAvailable: () => mocks.searchAvailable,
  startDeviceDiscovery: (...args: unknown[]) => (mocks.startDiscovery as (...a: unknown[]) => unknown)(...args),
  searchNetworkAddresses: (trigger: string) =>
    (mocks.startDiscovery as (...a: unknown[]) => unknown)({ trigger, includeLanScan: true, timeoutMs: 10_000 }),
}));
vi.mock("@/components/connection/lazyConnectionHelp", () => ({
  LazyConnectedHelpCard: (props: { testIdPrefix?: string; only?: string[]; enterAddress?: () => void }) => {
    mocks.card(props);
    return (
      <div data-testid={`${props.testIdPrefix}-card`}>
        {props.enterAddress ? (
          <button type="button" data-testid="card-enter-address" onClick={props.enterAddress}>
            Enter address
          </button>
        ) : null}
      </div>
    );
  },
}));

import { resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";
import WelcomeFlow from "@/components/welcome/WelcomeFlow";

const candidateOf = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  address: "192.0.2.14",
  host: null,
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  firmwareVersion: null,
  fpgaVersion: null,
  coreVersion: null,
  hostname: null,
  uniqueId: null,
  requiresPassword: false,
  addresses: ["192.0.2.14"],
  alreadySavedDeviceId: null,
  confidence: "verified",
  lastSeenAt: "2026-06-21T00:00:00.000Z",
  ...extra,
});
const deviceOf = (candidate: ReturnType<typeof candidateOf>) => ({
  id: candidate.id,
  title: "C64 Ultimate",
  requiresPassword: candidate.requiresPassword,
  candidate,
});

const protectedCard = candidateOf("address:1", { requiresPassword: true });
const namedOpen = candidateOf("id:aa11@u64", { hostname: "u64", uniqueId: "AA11" });
const soleOpen = candidateOf("id:bb22@u64", { hostname: "u64", uniqueId: "BB22" });

type Found = { devices: unknown[]; searching: boolean; phase: string; incomplete?: boolean };
/** What the search reports; for the card a person types into, the lists keep that card, as the discovery store does. */
const EVENTS: Record<string, (kept: ReturnType<typeof candidateOf> | null) => Found> = {
  "a first answer": (kept) => ({ devices: [deviceOf(kept ?? namedOpen)], searching: true, phase: "scanning" }),
  "a second answer for the same C64": (kept) => ({
    devices: [deviceOf(kept ?? protectedCard), deviceOf(namedOpen)],
    searching: true,
    phase: "scanning",
  }),
  "the search ending complete": (kept) => ({
    devices: [deviceOf(kept ?? namedOpen)],
    searching: false,
    phase: "complete",
  }),
  "the search ending incomplete": (kept) => ({
    devices: kept ? [deviceOf(kept)] : [],
    searching: false,
    phase: "complete",
    incomplete: true,
  }),
  "the search ending with an error": (kept) => ({
    devices: kept ? [deviceOf(kept)] : [],
    searching: false,
    phase: "error",
  }),
  "the automatic connection becoming due": (kept) => ({
    devices: [deviceOf(kept ?? soleOpen)],
    searching: false,
    phase: "complete",
  }),
};

const addressField = () => screen.getByTestId("welcome-address-input") as HTMLInputElement;
const cardPassword = () => screen.getByTestId("welcome-found-password-address:1") as HTMLInputElement;

type Interaction = {
  start: () => void;
  field: () => HTMLInputElement;
  value: string;
  kept: typeof protectedCard | null;
};
const INTERACTIONS: Record<string, Interaction> = {
  "an address that was typed": {
    start: () => {
      fireEvent.click(screen.getByTestId("welcome-enter-address"));
      fireEvent.change(addressField(), { target: { value: "192.0.2.50" } });
    },
    field: addressField,
    value: "192.0.2.50",
    kept: null,
  },
  "a password that was typed for a found C64": {
    start: () => {
      fireEvent.click(screen.getByTestId("welcome-use-discovered-device-address:1"));
      fireEvent.change(cardPassword(), { target: { value: "secret" } });
      cardPassword().focus();
    },
    field: cardPassword,
    value: "secret",
    kept: protectedCard,
  },
  "a check of a typed address that is running": {
    start: () => {
      fireEvent.click(screen.getByTestId("welcome-enter-address"));
      fireEvent.change(addressField(), { target: { value: "192.0.2.50" } });
      mocks.check.phase = "checking";
    },
    field: addressField,
    value: "192.0.2.50",
    kept: null,
  },
};

describe("what a person is typing in the connection step, whatever the search reports", () => {
  beforeEach(() => {
    resetCandidateInteractionForTests();
    mocks.connection = { state: "OFFLINE_NO_DEMO", deviceInfo: null };
    mocks.searchAvailable = true;
    mocks.found = { devices: [], searching: false, phase: "complete" };
    mocks.check.phase = "idle";
    mocks.check.message = null;
    mocks.mode = "first-run";
    mocks.appMode = "full";
    mocks.situation = "c64-not-answering";
    mocks.autoConnect.mockReset();
    mocks.connectCandidate.mockClear();
    localStorage.clear();
    sessionStorage.clear();
    resetConnectionHelpStateForTests();
  });

  it("connects to the only C64 when the automatic connection is due and nobody works in the step", () => {
    mocks.found = { devices: [], searching: true, phase: "scanning" };
    const view = render(
      <MemoryRouter>
        <WelcomeFlow />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId("welcome-next"));
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));

    mocks.found = EVENTS["the automatic connection becoming due"](null);
    view.rerender(
      <MemoryRouter>
        <WelcomeFlow />
      </MemoryRouter>,
    );

    expect(mocks.autoConnect).toHaveBeenCalledWith(soleOpen);
  });

  for (const [interactionName, interaction] of Object.entries(INTERACTIONS)) {
    for (const [eventName, makeEvent] of Object.entries(EVENTS)) {
      it(`keeps ${interactionName}, with its text and its focus, when ${eventName}`, () => {
        if (interaction.kept) {
          mocks.found = { devices: [deviceOf(interaction.kept)], searching: false, phase: "scanning" };
        }
        const view = render(
          <MemoryRouter>
            <WelcomeFlow />
          </MemoryRouter>,
        );
        fireEvent.click(screen.getByTestId("welcome-next"));
        fireEvent.click(screen.getByTestId("welcome-choice-c64"));
        interaction.start();
        const field = interaction.field();
        expect(document.activeElement).toBe(field);

        mocks.found = makeEvent(interaction.kept);
        view.rerender(
          <MemoryRouter>
            <WelcomeFlow />
          </MemoryRouter>,
        );

        expect(field.isConnected, "the field is still on the page").toBe(true);
        expect(interaction.field()).toBe(field);
        expect(field.value).toBe(interaction.value);
        expect(document.activeElement, "the field keeps the focus").toBe(field);
        expect(mocks.autoConnect, "no automatic connection while a person works here").not.toHaveBeenCalled();
        expect(isCandidateInteractionActive(), "other screens are told that a person works here").toBe(true);
        expect([...pinnedCandidateIds()]).toEqual(interaction.kept ? [interaction.kept.id] : []);
      });
    }
  }

  const renderConnectStep = () => {
    const view = render(
      <MemoryRouter>
        <WelcomeFlow />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId("welcome-next"));
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    return view;
  };
  const rerenderStep = (view: ReturnType<typeof render>) =>
    view.rerender(
      <MemoryRouter>
        <WelcomeFlow />
      </MemoryRouter>,
    );
  const savedByName = candidateOf("id:cc33@c64u", { hostname: "c64u", uniqueId: "CC33" });
  const withTwoCandidates = () => ({
    devices: [deviceOf(savedByName), deviceOf(protectedCard)],
    searching: false,
    phase: "complete",
  });

  it("connects the found C64 that carries the saved host name when nobody works in the step", () => {
    mocks.found = { devices: [], searching: true, phase: "scanning" };
    const view = renderConnectStep();

    mocks.found = withTwoCandidates();
    rerenderStep(view);

    expect(mocks.connectCandidate).toHaveBeenCalledWith(savedByName, undefined, expect.anything());
  });

  it("does not connect by the saved host name while a person types the password of another C64", () => {
    mocks.found = { devices: [deviceOf(protectedCard)], searching: false, phase: "scanning" };
    const view = renderConnectStep();
    fireEvent.click(screen.getByTestId("welcome-use-discovered-device-address:1"));
    fireEvent.change(cardPassword(), { target: { value: "secret" } });
    mocks.connectCandidate.mockClear();

    mocks.found = withTwoCandidates();
    rerenderStep(view);
    expect(mocks.connectCandidate).not.toHaveBeenCalled();
    expect(cardPassword().value).toBe("secret");
  });

  it("does not count a check that ended without an answer as work, so the only C64 is connected", () => {
    mocks.found = { devices: [], searching: true, phase: "scanning" };
    mocks.check.phase = "no-answer";
    const view = renderConnectStep();

    mocks.found = EVENTS["the automatic connection becoming due"](null);
    rerenderStep(view);

    expect(isCandidateInteractionActive()).toBe(false);
    expect(mocks.autoConnect).toHaveBeenCalledWith(soleOpen);
  });

  it("counts a check that is running as work", () => {
    mocks.found = { devices: [], searching: true, phase: "scanning" };
    mocks.check.phase = "checking";
    const view = renderConnectStep();

    mocks.found = EVENTS["the automatic connection becoming due"](null);
    rerenderStep(view);

    expect(isCandidateInteractionActive()).toBe(true);
    expect(mocks.autoConnect).not.toHaveBeenCalled();
  });

  it("ends the check of a typed address when its form is closed with Escape", () => {
    renderConnectStep();
    fireEvent.click(screen.getByTestId("welcome-enter-address"));
    mocks.check.cancel.mockClear();

    fireEvent.keyDown(addressField(), { key: "Escape" });

    expect(mocks.check.cancel).toHaveBeenCalled();
    expect(screen.queryByTestId("welcome-address-form")).toBeNull();
  });
});
