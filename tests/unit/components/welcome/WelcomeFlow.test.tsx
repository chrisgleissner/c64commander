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

const mocks = vi.hoisted(() => ({
  connection: { state: "OFFLINE_NO_DEMO", deviceInfo: null as Record<string, string> | null },
  found: { devices: [] as unknown[], searching: false, phase: "idle" } as {
    devices: unknown[];
    searching: boolean;
    phase?: string;
    incomplete?: boolean;
    sweeping?: boolean;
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
  connectCandidate: vi.fn(async () => "connected"),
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
  abandonAutoConnect: vi.fn(),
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
vi.mock("@/hooks/useAutoConnectPending", () => ({ useAutoConnectPending: () => mocks.autoPending }));
vi.mock("@/hooks/useAutoConnect", () => ({
  useAutoConnect: () => mocks.autoConnect,
}));
vi.mock("@/lib/connection/autoConnectSingle", () => ({
  soleCandidateToAutoConnect: () => mocks.sole,
  isAutomaticConnectionBlocked: () => false,
  abandonAutoConnect: () => mocks.abandonAutoConnect(),
}));
vi.mock("@/hooks/useConnectionHelp", () => ({
  useConnectionHelp: () => ({ diagnosis: { id: mocks.situation, likely: [] } }),
}));
vi.mock("@/hooks/useConnectionState", () => ({ useConnectionProbeState: () => mocks.connection }));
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

import { getConnectionHelpState, resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";
import WelcomeFlow from "@/components/welcome/WelcomeFlow";

const renderFlow = () =>
  render(
    <MemoryRouter>
      <WelcomeFlow />
    </MemoryRouter>,
  );

const ownedAttempt = { isCurrent: expect.any(Function) };
const next = () => fireEvent.click(screen.getByTestId("welcome-next"));
const stepOf = () => screen.getByTestId("welcome-overlay").getAttribute("data-welcome-step");
const toChoices = () => {
  renderFlow();
  next();
};

describe("WelcomeFlow", () => {
  beforeEach(() => {
    mocks.connection = { state: "OFFLINE_NO_DEMO", deviceInfo: null };
    mocks.searchAvailable = true;
    mocks.found = { devices: [], searching: false };
    mocks.check.phase = "idle";
    mocks.mode = "first-run";
    mocks.startDiscovery.mockClear();
    mocks.check.message = null;
    mocks.situation = "c64-not-answering";
    mocks.appMode = "full";
    mocks.autoPending = false;
    mocks.sole = null;
    mocks.autoConnect.mockReset();
    mocks.abandonAutoConnect.mockReset();
    mocks.wakeLock.mockReset();
    Object.values(mocks.actions).forEach((mock) => mock.mockClear());
    mocks.check.tryAgain.mockClear();
    mocks.check.run.mockClear();
    mocks.check.cancel.mockClear();
    mocks.acknowledge.mockClear();
    resetConnectionHelpStateForTests();
    mocks.watch.mockClear();
    mocks.connectCandidate.mockClear();
    mocks.saveHost.mockClear();
    mocks.recordChoice.mockClear();
    document.body.innerHTML = "";
  });

  it("opens on the greeting, with Back off and Next and Skip on", () => {
    renderFlow();
    expect(stepOf()).toBe("intro");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Welcome to /);
    expect(screen.getByTestId("welcome-back")).toBeDisabled();
    expect(screen.getByTestId("welcome-skip")).toBeEnabled();
    expect(screen.getByTestId("welcome-progress")).toHaveAttribute("data-step", "1");
    expect(screen.getByTestId("welcome-overlay")).toHaveAttribute("data-back-action", "none");
  });

  it("asks one question with three equal choices", () => {
    toChoices();
    expect(stepOf()).toBe("choose");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("How do you want to start?");
    expect(screen.getByTestId("welcome-choice-c64")).toBeInTheDocument();
    expect(screen.getByTestId("welcome-choice-sid-player")).toBeInTheDocument();
    expect(screen.getByTestId("welcome-choice-demo")).toBeInTheDocument();
    expect(screen.getByTestId("welcome-overlay")).toHaveAttribute("data-back-action", "back");
    expect(screen.getByTestId("welcome-next")).toBeDisabled();
  });

  it("shows the searching line only while the search runs", () => {
    mocks.found = { devices: [], searching: true };
    toChoices();
    expect(screen.getByTestId("welcome-searching")).toHaveTextContent("Looking for a C64…");
  });

  it("shows no searching line once the search has ended", () => {
    toChoices();
    expect(screen.queryByTestId("welcome-searching")).toBeNull();
  });

  it("I have a C64 opens the connect step and starts watching for it", () => {
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    expect(stepOf()).toBe("connect");
    expect(mocks.recordChoice).toHaveBeenCalledWith("c64");
    expect(mocks.watch).toHaveBeenLastCalledWith(true, "c64u");
    expect(screen.getByTestId("welcome-card")).toBeInTheDocument();
    expect(screen.getByTestId("welcome-connect-watching")).toHaveTextContent(
      "Checking every few seconds. We’ll continue when your C64 answers.",
    );
  });

  describe("Search this network on the connect step", () => {
    const toConnect = () => {
      toChoices();
      fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    };

    it("starts no search of the network when the step opens, and offers it while the automatic search runs", () => {
      mocks.found = { devices: [], searching: true, phase: "scanning" };
      toConnect();

      expect(mocks.startDiscovery).not.toHaveBeenCalled();
      expect(screen.getByTestId("welcome-search-network")).toBeInTheDocument();
      expect(screen.getByTestId("welcome-enter-address")).toBeInTheDocument();
    });

    it("offers it, with what it does, once the automatic search ended without a C64", () => {
      mocks.found = { devices: [], searching: false, phase: "complete" };
      toConnect();

      expect(mocks.startDiscovery).not.toHaveBeenCalled();
      expect(screen.getByTestId("welcome-search-network")).toHaveTextContent("Search this network");
      expect(screen.getByTestId("welcome-search-network")).toHaveAccessibleDescription(
        "Asks every address on this network. Use it only on a network you own or may search.",
      );
    });

    it("offers it, and the address entry, after the automatic search stopped with an error", () => {
      mocks.found = { devices: [], searching: false, phase: "error" };
      toConnect();

      expect(screen.getByTestId("welcome-search-network")).toBeInTheDocument();
      expect(screen.getByTestId("welcome-enter-address")).toBeInTheDocument();
    });

    it("asks every address of the network once for each tap, and shows that it is searching meanwhile", async () => {
      mocks.found = { devices: [], searching: false, phase: "complete" };
      let finish: (value: unknown) => void = () => undefined;
      mocks.startDiscovery.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)) as never);
      toConnect();

      const button = screen.getByTestId("welcome-search-network");
      button.focus();
      fireEvent.click(button);

      expect(mocks.startDiscovery).toHaveBeenCalledTimes(1);
      expect(mocks.startDiscovery).toHaveBeenCalledWith({
        trigger: "settings",
        includeLanScan: true,
        timeoutMs: 10_000,
      });
      const searching = screen.getByTestId("welcome-search-network");
      expect(searching).toBe(button);
      expect(searching).toHaveTextContent("Searching this network");
      expect(searching).toHaveAttribute("aria-busy", "true");
      expect(document.activeElement, "the button keeps the focus while it searches").toBe(button);
      fireEvent.click(searching);
      expect(mocks.startDiscovery).toHaveBeenCalledTimes(1);
      await act(async () => finish({ candidates: [] }));
      expect(screen.getByTestId("welcome-search-network")).toBeInTheDocument();
      expect(mocks.startDiscovery).toHaveBeenCalledTimes(1);
    });

    it("keeps the search of the network and the address entry next to a C64 that was found", () => {
      mocks.found = {
        devices: [
          { id: "a", title: "C64 Ultimate", address: "192.0.2.9", requiresPassword: false } as unknown as never,
        ],
        searching: false,
        phase: "complete",
      };
      toConnect();

      expect(screen.getByTestId("welcome-search-network")).toBeInTheDocument();
    });

    it("offers no search of the network on the connect step where the app cannot ask the network", () => {
      mocks.searchAvailable = false;
      mocks.found = { devices: [], searching: false, phase: "complete" };
      toConnect();

      expect(screen.queryByTestId("welcome-search-network")).toBeNull();
      expect(screen.getByTestId("welcome-enter-address")).toBeInTheDocument();
    });

    it("opens the address form from the connect step in every state of the automatic search", () => {
      for (const phase of ["scanning", "complete", "error"] as const) {
        cleanup();
        mocks.found = { devices: [], searching: phase === "scanning", phase };
        toConnect();

        fireEvent.click(screen.getByTestId("welcome-enter-address"));

        expect(screen.getByTestId("welcome-address-form")).toBeInTheDocument();
      }
    });
  });

  it("asks first whether the C64 is on the home network, and shows no steps until one answer is chosen", () => {
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));

    const question = screen.getByTestId("welcome-network-question");
    expect(question).toHaveTextContent("Is your C64 connected to your home network?");
    expect(
      ["cable", "wifi", "unsure"].map((answer) => screen.getByTestId(`welcome-network-${answer}`).textContent),
    ).toEqual(["With a cable", "With Wi-Fi", "I'm not sure"]);
    expect(screen.queryByTestId("welcome-network-steps")).toBeNull();
    const card = screen.getByTestId("welcome-card");
    expect(question.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the steps of the chosen answer and keeps it while the check runs and a C64 comes and goes", () => {
    const view = render(
      <MemoryRouter>
        <WelcomeFlow />
      </MemoryRouter>,
    );
    next();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    fireEvent.click(screen.getByTestId("welcome-network-wifi"));
    expect(screen.getByTestId("welcome-network-wifi")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("welcome-network-steps")).toHaveTextContent("WI-FI NETWORK SETUP");

    const rerender = () =>
      view.rerender(
        <MemoryRouter>
          <WelcomeFlow />
        </MemoryRouter>,
      );
    mocks.check.phase = "checking";
    mocks.found = {
      devices: [{ id: "a", title: "C64 Ultimate", address: "192.0.2.9", requiresPassword: false } as unknown as never],
      searching: false,
    };
    rerender();
    expect(screen.queryByTestId("welcome-network-question")).toBeNull();

    mocks.found = { devices: [], searching: false };
    rerender();
    expect(screen.getByTestId("welcome-network-wifi")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("welcome-network-steps")).toHaveTextContent("WI-FI NETWORK SETUP");
    expect(screen.getByTestId("welcome-connect-watching")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("welcome-network-unsure"));
    expect(screen.getByTestId("welcome-network-steps")).toHaveTextContent("A cable is the simplest way");
  });

  it.each(["c64-not-answering", "c64-off-or-moved", "all-good", "first-setup"])(
    "asks whether the C64 is on the home network when the diagnosis is %s",
    (situation) => {
      mocks.situation = situation;
      toChoices();
      fireEvent.click(screen.getByTestId("welcome-choice-c64"));

      expect(screen.getByTestId("welcome-network-question")).toBeInTheDocument();
    },
  );

  it.each([
    ["c64-remote-control-off", "the C64 refused the connection"],
    ["c64-forgot-settings", "the C64 refused a known address"],
    ["address-not-a-c64", "something other than a C64 answered"],
    ["password-needed", "the C64 asked for a password"],
    ["phone-off-network", "the help already blames the phone"],
  ])("hides the question and its steps when the diagnosis is %s: %s", (situation) => {
    const view = render(
      <MemoryRouter>
        <WelcomeFlow />
      </MemoryRouter>,
    );
    next();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    fireEvent.click(screen.getByTestId("welcome-network-wifi"));
    expect(screen.getByTestId("welcome-network-steps")).toBeInTheDocument();

    mocks.situation = situation;
    view.rerender(
      <MemoryRouter>
        <WelcomeFlow />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId("welcome-network-question")).toBeNull();
    expect(screen.queryByTestId("welcome-network-steps")).toBeNull();
  });

  it("keeps the answer when the diagnosis changes to one that hides the question and back", () => {
    const view = render(
      <MemoryRouter>
        <WelcomeFlow />
      </MemoryRouter>,
    );
    next();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    fireEvent.click(screen.getByTestId("welcome-network-cable"));
    const rerender = () =>
      view.rerender(
        <MemoryRouter>
          <WelcomeFlow />
        </MemoryRouter>,
      );

    mocks.situation = "c64-remote-control-off";
    rerender();
    expect(screen.queryByTestId("welcome-network-question")).toBeNull();

    mocks.situation = "c64-not-answering";
    rerender();
    expect(screen.getByTestId("welcome-network-cable")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("welcome-network-steps")).toHaveTextContent("WIRED NETWORK SETUP");
  });

  it("does not watch before the connect step", () => {
    toChoices();
    expect(mocks.watch).toHaveBeenLastCalledWith(false, "c64u");
  });

  it("the connect step becomes Connected to the C64 by itself when it answers", () => {
    const view = renderFlow();
    next();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    expect(stepOf()).toBe("connect");

    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { product: "C64 Ultimate", hostname: "c64u" } };
    view.rerender(
      <MemoryRouter>
        <WelcomeFlow />
      </MemoryRouter>,
    );

    expect(stepOf()).toBe("connected");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Connected to C64 Ultimate · c64u");
    expect(screen.getByTestId("welcome-next")).toHaveTextContent("Next");
  });

  it("lists what Live View needs for a device that streams, and not for one that cannot", () => {
    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { product: "C64 Ultimate", core_version: "1.4B" } };
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    expect(screen.getByTestId("welcome-live-view")).toHaveTextContent("For Live View");
    expect(screen.getByTestId("welcome-live-view-ethernet-cable")).toBeInTheDocument();
  });

  it("gives a cartridge no Live View list", () => {
    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { product: "Ultimate-II+L" } };
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    expect(stepOf()).toBe("connected");
    expect(screen.queryByTestId("welcome-live-view")).toBeNull();
  });

  it("shows the finish-setup card inline on the connected step", () => {
    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { product: "C64 Ultimate" } };
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    expect(mocks.card).toHaveBeenLastCalledWith(expect.objectContaining({ only: ["finish-setup"] }));
  });

  it("Try again is the connect step's primary and checks without leaving the step", () => {
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    expect(screen.getByTestId("welcome-next")).toHaveTextContent("Try again");
    next();
    expect(mocks.check.tryAgain).toHaveBeenCalledTimes(1);
    expect(stepOf()).toBe("connect");
  });

  it.each([
    ["checking", "Checking…"],
    ["no-answer", "Still no answer. Checked just now."],
  ])("says %s in place on the connect step", (phase, words) => {
    mocks.check.phase = phase;
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    expect(screen.getByTestId("welcome-connect-result")).toHaveTextContent(words);
  });

  it("Enter address opens an inline field, and Connect saves the address without closing the step", () => {
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    fireEvent.click(screen.getByTestId("card-enter-address"));

    const input = screen.getByTestId("welcome-address-input");
    fireEvent.change(input, { target: { value: "my-c64.local" } });
    fireEvent.click(screen.getByTestId("welcome-address-connect"));

    expect(mocks.check.run).toHaveBeenCalledTimes(1);
    expect(mocks.saveHost).toHaveBeenCalledWith("my-c64.local", "c64u", {
      trigger: "manual",
      signal: expect.any(AbortSignal),
    });
    expect(stepOf()).toBe("connect");
  });

  it.each([
    [{ status: "no-answer", host: "192.0.2.99" }, "Nothing answered at 192.0.2.99."],
    [{ status: "not-a-c64", host: "192.0.2.98" }, "Something answered at 192.0.2.98, but it is not a C64."],
    [
      { status: "refused", host: "192.0.2.97" },
      "192.0.2.97 refused the connection. If that is your C64, remote control is probably off.",
    ],
    [{ status: "busy", host: "192.0.2.96" }, "The C64 at 192.0.2.96 is busy. Try again in a moment."],
  ])("hands the check the words for an address that was not saved: %j", async (outcome, words) => {
    mocks.saveHost.mockResolvedValueOnce(outcome as never);
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    fireEvent.click(screen.getByTestId("card-enter-address"));
    fireEvent.change(screen.getByTestId("welcome-address-input"), { target: { value: "192.0.2.99" } });
    fireEvent.click(screen.getByTestId("welcome-address-connect"));

    await expect(mocks.check.run.mock.results[0].value).resolves.toBe(words);
  });

  const typeAddress = (address: string) => {
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    fireEvent.click(screen.getByTestId("card-enter-address"));
    fireEvent.change(screen.getByTestId("welcome-address-input"), { target: { value: address } });
    fireEvent.click(screen.getByTestId("welcome-address-connect"));
  };

  it.each(["no-answer", "refused", "not-a-c64", "busy"])(
    "makes a typed address that ended as %s the address the help is about, without clearing the found C64s",
    async (status) => {
      mocks.saveHost.mockResolvedValueOnce({ status, host: "192.0.2.99" } as never);
      typeAddress("192.0.2.99");

      await mocks.check.run.mock.results[0].value;

      expect(getConnectionHelpState().manualHost).toBe("192.0.2.99");
      expect(mocks.acknowledge).not.toHaveBeenCalled();
    },
  );

  it("clears the help address and the found C64s once a typed address was saved", async () => {
    mocks.saveHost.mockResolvedValueOnce({ status: "refused", host: "192.0.2.99" } as never);
    typeAddress("192.0.2.99");
    await mocks.check.run.mock.results[0].value;

    mocks.saveHost.mockResolvedValueOnce({ status: "saved", host: "c64u.local", deviceId: "d", switchRequired: false });
    fireEvent.change(screen.getByTestId("welcome-address-input"), { target: { value: "c64u.local" } });
    fireEvent.click(screen.getByTestId("welcome-address-connect"));
    await mocks.check.run.mock.results[1].value;

    expect(getConnectionHelpState().manualHost).toBeNull();
    expect(mocks.acknowledge).toHaveBeenCalledTimes(1);
  });

  it("reports nothing for an address whose check was canceled", async () => {
    mocks.saveHost.mockResolvedValueOnce({ status: "cancelled", host: "192.0.2.99" } as never);
    typeAddress("192.0.2.99");

    await expect(mocks.check.run.mock.results[0].value).resolves.toBeNull();
    expect(getConnectionHelpState().manualHost).toBeNull();
    expect(mocks.acknowledge).not.toHaveBeenCalled();
  });

  it("cancels the check of a typed address on Back and on Skip", async () => {
    typeAddress("192.0.2.99");
    mocks.check.cancel.mockClear();

    fireEvent.click(screen.getByTestId("welcome-back"));
    await act(async () => undefined);
    expect(mocks.check.cancel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("welcome-skip"));
    expect(mocks.check.cancel).toHaveBeenCalledTimes(2);
  });

  it("hands the check no words when the typed address was saved", async () => {
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    fireEvent.click(screen.getByTestId("card-enter-address"));
    fireEvent.change(screen.getByTestId("welcome-address-input"), { target: { value: "c64u.local" } });
    fireEvent.click(screen.getByTestId("welcome-address-connect"));

    await expect(mocks.check.run.mock.results[0].value).resolves.toBeNull();
  });

  it("shows the words of the check in the result line instead of the general answer", () => {
    mocks.check.phase = "no-answer";
    mocks.check.message = "Nothing answered at 192.0.2.99.";
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));

    expect(screen.getByTestId("welcome-connect-result")).toHaveTextContent("Nothing answered at 192.0.2.99.");
  });

  it("Escape closes the address field before it goes back a step", () => {
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    fireEvent.click(screen.getByTestId("card-enter-address"));
    fireEvent.keyDown(screen.getByTestId("welcome-address-input"), { key: "Escape" });
    expect(screen.queryByTestId("welcome-address-form")).toBeNull();
    expect(stepOf()).toBe("connect");
  });

  it("Escape in the address field ends the check of the address that was typed", () => {
    typeAddress("192.0.2.99");
    mocks.check.cancel.mockClear();

    fireEvent.keyDown(screen.getByTestId("welcome-address-input"), { key: "Escape" });

    expect(screen.queryByTestId("welcome-address-form")).toBeNull();
    expect(mocks.check.cancel).toHaveBeenCalledTimes(1);
  });

  it("Back from the connect step returns to the choices and stops watching", () => {
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    fireEvent.click(screen.getByTestId("welcome-back"));
    expect(stepOf()).toBe("choose");
    expect(mocks.watch).toHaveBeenLastCalledWith(false, "c64u");
  });

  it("Escape is Back on every step after the first, and nothing on the first", () => {
    renderFlow();
    fireEvent.keyDown(screen.getByTestId("welcome-overlay"), { key: "Escape" });
    expect(stepOf()).toBe("intro");

    next();
    expect(stepOf()).toBe("choose");
    fireEvent.keyDown(screen.getByTestId("welcome-overlay"), { key: "Escape" });
    expect(stepOf()).toBe("intro");

    next();
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    fireEvent.keyDown(screen.getByTestId("welcome-overlay"), { key: "Escape" });
    expect(stepOf()).toBe("choose");
  });

  it("Play C64 music enters SID Player, opens Play and shows the one step", async () => {
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-sid-player"));
    await waitFor(() => expect(stepOf()).toBe("sid-player"));
    expect(mocks.actions.chooseSidPlayer).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Play music on this /);
    expect(screen.getByTestId("welcome-progress")).toHaveAttribute("data-step", "3");
  });

  it("the simulated C64 pins Demo Mode and shows the one step", async () => {
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-demo"));
    await waitFor(() => expect(stepOf()).toBe("demo"));
    expect(mocks.actions.chooseDemo).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("This is a simulated C64");
  });

  it("Back from the Demo Mode step undoes the choice", async () => {
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-demo"));
    await waitFor(() => expect(stepOf()).toBe("demo"));
    fireEvent.click(screen.getByTestId("welcome-back"));
    await waitFor(() => expect(mocks.actions.undoChoice).toHaveBeenCalledWith("demo"));
    expect(stepOf()).toBe("choose");
  });

  it("Next on a choice's own step finishes the welcome", async () => {
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-choice-demo"));
    await waitFor(() => expect(stepOf()).toBe("demo"));
    next();
    expect(mocks.actions.finishWelcome).toHaveBeenCalledTimes(1);
    expect(mocks.actions.finishWelcome).toHaveBeenCalledWith("first-run");
  });

  it("Skip leaves the welcome from any step", () => {
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-skip"));
    expect(mocks.actions.leaveWelcome).toHaveBeenCalledTimes(1);
  });

  it("a found C64 is offered with its whole name and Use it, and uses the shared handler", async () => {
    const candidate = { id: "id:38c1ba", requiresPassword: false };
    mocks.found = {
      devices: [{ id: "id:38c1ba", title: "Ultimate 64 Elite · u64", requiresPassword: false, candidate }],
      searching: false,
    };
    toChoices();
    expect(screen.getByTestId("welcome-found-device-id:38c1ba")).toHaveTextContent("Found your C64");
    expect(screen.getByTestId("welcome-found-device-id:38c1ba")).toHaveTextContent("Ultimate 64 Elite · u64");

    fireEvent.click(screen.getByTestId("welcome-use-discovered-device-id:38c1ba"));
    expect(mocks.connectCandidate).toHaveBeenCalledWith(candidate, undefined, ownedAttempt);

    act(() => mocks.onConnected.current());
    expect(stepOf()).toBe("connect");
    expect(mocks.recordChoice).toHaveBeenCalledWith("c64");
  });

  it.each(["welcome-skip", "welcome-back"])(
    "%s ends the connection to a found C64 that is still under way",
    async (button) => {
      const candidate = { id: "id:38c1ba", requiresPassword: false };
      mocks.found = {
        devices: [{ id: "id:38c1ba", title: "Ultimate 64 Elite · u64", requiresPassword: false, candidate }],
        searching: false,
      };
      toChoices();
      fireEvent.click(screen.getByTestId("welcome-use-discovered-device-id:38c1ba"));
      const attempt = mocks.connectCandidate.mock.calls[0][2] as unknown as { isCurrent: () => boolean };
      expect(attempt.isCurrent()).toBe(true);

      fireEvent.click(screen.getByTestId(button));
      await act(async () => undefined);

      expect(attempt.isCurrent()).toBe(false);
    },
  );

  it("ends the connection to a found C64 when Demo Mode is chosen", async () => {
    const candidate = { id: "id:38c1ba", requiresPassword: false };
    mocks.found = {
      devices: [{ id: "id:38c1ba", title: "Ultimate 64 Elite · u64", requiresPassword: false, candidate }],
      searching: false,
    };
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-use-discovered-device-id:38c1ba"));
    const attempt = mocks.connectCandidate.mock.calls[0][2] as unknown as { isCurrent: () => boolean };
    expect(attempt.isCurrent()).toBe(true);

    await act(async () => {
      fireEvent.click(screen.getByTestId("welcome-choice-demo"));
    });

    expect(attempt.isCurrent()).toBe(false);
  });

  it("ends the check of a typed address when a found C64 is used", () => {
    const candidate = { id: "id:38c1ba", requiresPassword: false };
    mocks.found = {
      devices: [{ id: "id:38c1ba", title: "Ultimate 64 Elite · u64", requiresPassword: false, candidate }],
      searching: false,
    };
    toChoices();
    mocks.check.cancel.mockClear();

    fireEvent.click(screen.getByTestId("welcome-use-discovered-device-id:38c1ba"));

    expect(mocks.check.cancel).toHaveBeenCalled();
  });

  it("ends the connection to a found C64 when an address is typed", () => {
    const candidate = { id: "id:38c1ba", requiresPassword: false };
    mocks.found = {
      devices: [{ id: "id:38c1ba", title: "Ultimate 64 Elite · u64", requiresPassword: false, candidate }],
      searching: false,
    };
    const view = renderFlow();
    next();
    fireEvent.click(screen.getByTestId("welcome-use-discovered-device-id:38c1ba"));
    const attempt = mocks.connectCandidate.mock.calls[0][2] as unknown as { isCurrent: () => boolean };
    expect(attempt.isCurrent()).toBe(true);
    mocks.found = { devices: [], searching: false };
    view.rerender(
      <MemoryRouter>
        <WelcomeFlow />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
    fireEvent.click(screen.getByTestId("card-enter-address"));
    fireEvent.change(screen.getByTestId("welcome-address-input"), { target: { value: "192.0.2.99" } });
    fireEvent.click(screen.getByTestId("welcome-address-connect"));

    expect(attempt.isCurrent()).toBe(false);
  });

  it.each(["welcome-skip", "welcome-back"])("%s ends an automatic connection the welcome started", async (button) => {
    toChoices();

    fireEvent.click(screen.getByTestId(button));
    await act(async () => undefined);

    expect(mocks.abandonAutoConnect).toHaveBeenCalled();
  });

  it("ends the connection to a found C64 when the welcome goes away", () => {
    const candidate = { id: "id:38c1ba", requiresPassword: false };
    mocks.found = {
      devices: [{ id: "id:38c1ba", title: "Ultimate 64 Elite · u64", requiresPassword: false, candidate }],
      searching: false,
    };
    const { unmount } = (() => {
      const view = render(
        <MemoryRouter>
          <WelcomeFlow />
        </MemoryRouter>,
      );
      next();
      return view;
    })();
    fireEvent.click(screen.getByTestId("welcome-use-discovered-device-id:38c1ba"));
    const attempt = mocks.connectCandidate.mock.calls[0][2] as unknown as { isCurrent: () => boolean };

    unmount();

    expect(attempt.isCurrent()).toBe(false);
  });

  it("a found C64 that needs a password asks for it before it is used", () => {
    const candidate = { id: "address:1", requiresPassword: true };
    mocks.found = {
      devices: [{ id: "address:1", title: "C64 Ultimate", requiresPassword: true, candidate }],
      searching: false,
    };
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-use-discovered-device-address:1"));
    expect(mocks.connectCandidate).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId("welcome-found-password-address:1"), { target: { value: "secret" } });
    fireEvent.click(screen.getByTestId("welcome-use-discovered-device-address:1"));
    expect(mocks.connectCandidate).toHaveBeenCalledWith(candidate, "secret", ownedAttempt);
  });

  it("a C64 the app already reached moves straight on", () => {
    mocks.found = {
      devices: [{ id: "connected", title: "C64 Ultimate · c64u", requiresPassword: false, candidate: null }],
      searching: false,
    };
    mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { product: "C64 Ultimate", hostname: "c64u" } };
    toChoices();
    fireEvent.click(screen.getByTestId("welcome-use-discovered-device-connected"));
    expect(stepOf()).toBe("connected");
    expect(mocks.connectCandidate).not.toHaveBeenCalled();
  });

  describe("on an updated installation that never connected", () => {
    beforeEach(() => {
      mocks.mode = "update";
    });

    it("opens on the connect step with its own title, and no greeting or question", () => {
      renderFlow();
      expect(stepOf()).toBe("connect");
      expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Let's connect your C64");
      expect(screen.queryByTestId("welcome-choice-c64")).toBeNull();
      expect(screen.getByTestId("welcome-progress")).toHaveAttribute("data-step", "1");
      expect(screen.getByTestId("welcome-progress")).toHaveAttribute("data-step-count", "2");
      expect(mocks.watch).toHaveBeenLastCalledWith(true, "c64u");
    });

    it("has nothing to go back to: Back is off, and Escape and the soft key do nothing", () => {
      renderFlow();
      expect(screen.getByTestId("welcome-back")).toBeDisabled();
      expect(screen.getByTestId("welcome-overlay")).toHaveAttribute("data-back-action", "none");
      fireEvent.keyDown(screen.getByTestId("welcome-overlay"), { key: "Escape" });
      expect(stepOf()).toBe("connect");
      expect(mocks.actions.undoChoice).not.toHaveBeenCalled();
    });

    it("Back and Escape close an open address form and stay on the connect step", () => {
      renderFlow();
      fireEvent.click(screen.getByTestId("card-enter-address"));
      expect(screen.getByTestId("welcome-back")).toBeEnabled();
      expect(screen.getByTestId("welcome-overlay")).toHaveAttribute("data-back-action", "back");

      fireEvent.click(screen.getByTestId("welcome-back"));
      expect(screen.queryByTestId("welcome-address-form")).toBeNull();
      expect(stepOf()).toBe("connect");
      expect(screen.getByTestId("welcome-back")).toBeDisabled();

      fireEvent.click(screen.getByTestId("card-enter-address"));
      fireEvent.keyDown(screen.getByTestId("welcome-address-input"), { key: "Escape" });
      expect(screen.queryByTestId("welcome-address-form")).toBeNull();
      expect(stepOf()).toBe("connect");
    });

    it("confirms the connection on its second step, and Done finishes without a tour", () => {
      mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { product: "C64 Ultimate", hostname: "c64u" } };
      renderFlow();
      expect(stepOf()).toBe("connected");
      expect(screen.getByTestId("welcome-progress")).toHaveAttribute("data-step", "2");
      expect(screen.getByTestId("welcome-next")).toHaveTextContent("Done");
      expect(screen.getByTestId("welcome-back")).toBeDisabled();

      next();
      expect(mocks.actions.finishWelcome).toHaveBeenCalledWith("update");
    });
  });

  describe("opened by hand", () => {
    const CONNECTED = { state: "REAL_CONNECTED", deviceInfo: { product: "C64 Ultimate", hostname: "c64u" } };
    const rerender = (view: ReturnType<typeof renderFlow>) =>
      view.rerender(
        <MemoryRouter>
          <WelcomeFlow />
        </MemoryRouter>,
      );

    beforeEach(() => {
      mocks.mode = "manual";
    });

    it("opens on the connect step when nothing is connected, with Close and no Back, counter or greeting", () => {
      renderFlow();
      expect(stepOf()).toBe("connect");
      expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Connect your C64");
      expect(screen.getByTestId("welcome-skip")).toHaveTextContent("Close");
      expect(screen.queryByTestId("welcome-back")).toBeNull();
      expect(screen.queryByTestId("welcome-progress")).toBeNull();
      expect(screen.getByTestId("welcome-overlay")).not.toHaveAttribute("data-back-action");
    });

    it("closes through Close and through the Back key, and leaves the welcome record to the action", () => {
      const view = renderFlow();
      fireEvent.click(screen.getByTestId("welcome-skip"));
      expect(mocks.actions.leaveWelcome).toHaveBeenCalledWith("manual");

      mocks.actions.leaveWelcome.mockClear();
      rerender(view);
      fireEvent.keyDown(screen.getByTestId("welcome-overlay"), { key: "Escape" });
      expect(mocks.actions.leaveWelcome).toHaveBeenCalledWith("manual");
      expect(mocks.actions.undoChoice).not.toHaveBeenCalled();
    });

    it("an open address form takes the Back key first, then the next press closes", () => {
      renderFlow();
      fireEvent.click(screen.getByTestId("card-enter-address"));
      expect(screen.getByTestId("welcome-back")).toBeEnabled();
      expect(screen.getByTestId("welcome-overlay")).toHaveAttribute("data-back-action", "back");

      fireEvent.keyDown(screen.getByTestId("welcome-address-input"), { key: "Escape" });
      expect(screen.queryByTestId("welcome-address-form")).toBeNull();
      expect(mocks.actions.leaveWelcome).not.toHaveBeenCalled();
    });

    it("shows the connected C64 as the current one instead of jumping to Connected", () => {
      mocks.connection = CONNECTED;
      renderFlow();
      expect(stepOf()).toBe("current");
      expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Connected to C64 Ultimate · c64u");
      expect(screen.getByTestId("welcome-next")).toHaveTextContent("Connect another C64");
      expect(screen.getByTestId("welcome-skip")).toHaveTextContent("Close");
      expect(mocks.watch).toHaveBeenLastCalledWith(false, "c64u");
      expect(mocks.actions.finishWelcome).not.toHaveBeenCalled();
    });

    it("Connect another C64 starts a search without leaving the connection, and Back returns to the current C64", () => {
      mocks.connection = CONNECTED;
      renderFlow();
      next();
      expect(stepOf()).toBe("another");
      expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Connect another C64");
      expect(mocks.startDiscovery).toHaveBeenCalledTimes(1);
      expect(mocks.startDiscovery).toHaveBeenCalledWith({ trigger: "settings" });
      expect(screen.getByTestId("welcome-next")).toHaveTextContent("Enter address");
      expect(screen.getByTestId("welcome-overlay")).toHaveAttribute("data-back-action", "back");

      fireEvent.click(screen.getByTestId("welcome-back"));
      expect(stepOf()).toBe("current");
      expect(mocks.actions.leaveWelcome).not.toHaveBeenCalled();
    });

    it("keeps Connect another C64 and its Back while the connection is being changed to the other C64", () => {
      mocks.connection = CONNECTED;
      const view = renderFlow();
      next();
      expect(stepOf()).toBe("another");

      mocks.connection = { state: "DISCOVERING", deviceInfo: null };
      rerender(view);

      expect(stepOf()).toBe("another");
      expect(screen.getByTestId("welcome-overlay")).toHaveAttribute("data-back-action", "back");
      fireEvent.click(screen.getByTestId("welcome-back"));
      expect(mocks.actions.leaveWelcome).not.toHaveBeenCalled();
    });

    it("sends nothing to the connected C64 until the user asks for a search: no watch, no search, no connection attempt", () => {
      mocks.connection = CONNECTED;
      renderFlow();

      expect(stepOf()).toBe("current");
      expect(mocks.startDiscovery).not.toHaveBeenCalled();
      expect(mocks.watch.mock.calls.every(([open]) => open === false)).toBe(true);
      expect(mocks.connectCandidate).not.toHaveBeenCalled();
      expect(mocks.check.run).not.toHaveBeenCalled();
    });

    it("keeps the connect watch off on Connect another C64, so only the user's own search reaches the network", () => {
      mocks.connection = CONNECTED;
      renderFlow();
      next();

      expect(stepOf()).toBe("another");
      expect(mocks.startDiscovery).toHaveBeenCalledTimes(1);
      expect(mocks.watch.mock.calls.every(([open]) => open === false)).toBe(true);
      expect(mocks.connectCandidate).not.toHaveBeenCalled();
    });

    it("saves an address typed on Connect another C64 as a new device, never over the connected one", async () => {
      mocks.connection = CONNECTED;
      renderFlow();
      next();
      fireEvent.click(screen.getByTestId("welcome-next"));
      fireEvent.change(screen.getByTestId("welcome-address-input"), { target: { value: "second-c64.local" } });
      fireEvent.click(screen.getByTestId("welcome-address-connect"));

      expect(mocks.saveHost).toHaveBeenCalledWith("second-c64.local", "c64u", {
        trigger: "manual",
        asNewDevice: true,
        signal: expect.any(AbortSignal),
      });
      await expect(mocks.check.run.mock.results[0].value).resolves.toBeNull();
    });

    it.each([
      [{ status: "no-answer", host: "192.0.2.99" }, "Nothing answered at 192.0.2.99."],
      [{ status: "not-a-c64", host: "192.0.2.98" }, "Something answered at 192.0.2.98, but it is not a C64."],
    ])("says why an address typed on Connect another C64 was not saved: %j", async (outcome, words) => {
      mocks.connection = CONNECTED;
      mocks.saveHost.mockResolvedValueOnce(outcome as never);
      renderFlow();
      next();
      fireEvent.click(screen.getByTestId("welcome-next"));
      fireEvent.change(screen.getByTestId("welcome-address-input"), { target: { value: "192.0.2.99" } });
      fireEvent.click(screen.getByTestId("welcome-address-connect"));

      await expect(mocks.check.run.mock.results[0].value).resolves.toBe(words);
    });

    it("shows the check's result line on Connect another C64", () => {
      mocks.connection = CONNECTED;
      mocks.check.phase = "no-answer";
      mocks.check.message = "Nothing answered at 192.0.2.99.";
      renderFlow();
      next();

      expect(screen.getByTestId("welcome-connect-result")).toHaveTextContent("Nothing answered at 192.0.2.99.");
    });

    describe("when exactly one C64 was found by somebody who never connected", () => {
      const only = { id: "id:found", address: "192.0.2.10", requiresPassword: false };

      beforeEach(() => {
        mocks.found = {
          devices: [{ id: "id:found", title: "C64 Ultimate · found", requiresPassword: false, candidate: only }],
          searching: false,
        };
        mocks.autoPending = true;
        mocks.sole = only;
      });

      it("connects to it without a question and does not list it as a choice", () => {
        renderFlow();

        expect(mocks.autoConnect).toHaveBeenCalledTimes(1);
        expect(mocks.autoConnect).toHaveBeenCalledWith(only);
        expect(screen.queryByTestId("welcome-found-device-id:found")).toBeNull();
      });

      it("asks instead of connecting when the C64 is no longer the only choice", () => {
        mocks.autoPending = false;
        mocks.sole = null;
        renderFlow();

        expect(mocks.autoConnect).not.toHaveBeenCalled();
        expect(screen.getByTestId("welcome-found-device-id:found")).toBeInTheDocument();
      });

      it("connects to nothing while a connection is already being made", () => {
        mocks.connection = { state: "DISCOVERING", deviceInfo: null };
        renderFlow();

        expect(mocks.autoConnect).not.toHaveBeenCalled();
      });

      it("connects to nothing while a typed address is being checked", () => {
        mocks.check.phase = "checking";
        renderFlow();

        expect(mocks.autoConnect).not.toHaveBeenCalled();
        expect(screen.getByTestId("welcome-found-device-id:found")).toBeInTheDocument();
      });

      it("connects to nothing once the address field is open, even when the only C64 shows up afterwards", () => {
        mocks.autoPending = false;
        mocks.sole = null;
        const view = renderFlow();
        next();
        mocks.autoPending = true;
        mocks.sole = only;
        view.rerender(
          <MemoryRouter>
            <WelcomeFlow />
          </MemoryRouter>,
        );

        expect(mocks.autoConnect).not.toHaveBeenCalled();
      });

      it("connects to nothing while SID Player is on", () => {
        mocks.appMode = "sid-player";
        renderFlow();

        expect(mocks.autoConnect).not.toHaveBeenCalled();
      });
    });

    describe("keeping the screen on", () => {
      const lastWake = () => mocks.wakeLock.mock.lastCall;

      it("holds the screen awake, for at most ten minutes, while the connect step waits for a C64", () => {
        renderFlow();

        expect(lastWake()).toEqual([true, 10 * 60 * 1000]);
      });

      it("lets the screen sleep again when a C64 has connected", () => {
        const view = renderFlow();
        mocks.connection = CONNECTED;
        rerender(view);

        expect(lastWake()?.[0]).toBe(false);
      });

      it("does not hold the screen while SID Player is on", () => {
        mocks.appMode = "sid-player";
        renderFlow();

        expect(mocks.wakeLock.mock.calls.every(([active]) => active === false)).toBe(true);
      });
    });

    describe("while SID Player is on", () => {
      beforeEach(() => {
        mocks.appMode = "sid-player";
        mocks.found = {
          devices: [
            {
              id: "id:found",
              title: "C64 Ultimate · found",
              requiresPassword: false,
              candidate: { id: "id:found", requiresPassword: false },
            },
          ],
          searching: false,
        };
      });

      it("says that SID Player is on and that connecting leaves it, and runs no check, search or connection", () => {
        renderFlow();

        expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("SID Player is on");
        expect(screen.getByTestId("welcome-sid-player-gate")).toHaveTextContent("turns SID Player off");
        expect(screen.getByTestId("welcome-next")).toHaveTextContent("Leave SID Player");
        expect(screen.queryByTestId("card-enter-address")).toBeNull();
        expect(screen.queryByTestId("welcome-found-device-id:found")).toBeNull();
        expect(screen.queryByTestId("welcome-connect-result")).toBeNull();
        expect(mocks.watch.mock.calls.every(([open]) => open === false)).toBe(true);
        expect(mocks.startDiscovery).not.toHaveBeenCalled();
        expect(mocks.connectCandidate).not.toHaveBeenCalled();
        expect(mocks.check.run).not.toHaveBeenCalled();
        expect(mocks.check.tryAgain).not.toHaveBeenCalled();
      });

      it("leaves SID Player with its one button, and then shows the connect step with the check running", async () => {
        const view = renderFlow();

        fireEvent.click(screen.getByTestId("welcome-next"));
        await act(async () => undefined);
        expect(mocks.actions.leaveSidPlayer).toHaveBeenCalledTimes(1);

        mocks.appMode = "full";
        rerender(view);
        expect(screen.queryByTestId("welcome-sid-player-gate")).toBeNull();
        expect(screen.getByTestId("welcome-found-device-id:found")).toBeInTheDocument();
      });

      it("keeps SID Player when the wizard is closed", () => {
        renderFlow();

        fireEvent.click(screen.getByTestId("welcome-skip"));

        expect(mocks.actions.leaveSidPlayer).not.toHaveBeenCalled();
        expect(mocks.actions.leaveWelcome).toHaveBeenCalledWith("manual");
      });
    });

    it("lists only the C64s the search found, never the one already connected, and can search again", () => {
      mocks.connection = CONNECTED;
      const candidate = { id: "id:other", requiresPassword: false };
      mocks.found = {
        devices: [
          { id: "connected", title: "C64 Ultimate · c64u", requiresPassword: false, candidate: null },
          { id: "id:other", title: "C64 Ultimate · other", requiresPassword: false, candidate },
        ],
        searching: false,
      };
      renderFlow();
      next();
      expect(screen.queryByTestId("welcome-found-device-connected")).toBeNull();
      expect(screen.getByTestId("welcome-found-device-id:other")).toHaveTextContent("C64 Ultimate · other");

      mocks.startDiscovery.mockClear();
      fireEvent.click(screen.getByTestId("welcome-search-network"));
      expect(mocks.startDiscovery).toHaveBeenCalledTimes(1);
      expect(mocks.startDiscovery).toHaveBeenCalledWith({
        trigger: "settings",
        includeLanScan: true,
        timeoutMs: 10_000,
      });
      expect(screen.getByTestId("welcome-search-network")).toHaveAccessibleDescription(
        "Asks every address on this network. Use it only on a network you own or may search.",
      );
    });

    it("does not offer the connected C64 itself as another one when the search found it by its name", () => {
      mocks.connection = CONNECTED;
      const itself = { id: "id:itself", requiresPassword: false, address: "192.0.2.77", hostname: "c64u" };
      const other = { id: "id:other", requiresPassword: false, address: "192.0.2.78", hostname: "other" };
      mocks.found = {
        devices: [
          { id: "id:itself", title: "C64 Ultimate · c64u", requiresPassword: false, candidate: itself },
          { id: "id:other", title: "C64 Ultimate · other", requiresPassword: false, candidate: other },
        ],
        searching: false,
      };
      renderFlow();
      next();

      expect(screen.queryByTestId("welcome-found-device-id:itself")).toBeNull();
      expect(screen.getByTestId("welcome-found-device-id:other")).toBeInTheDocument();
    });

    it("says nothing was found when the search ends empty, and while it runs says it is looking", () => {
      mocks.connection = CONNECTED;
      mocks.found = { devices: [], searching: true, sweeping: true };
      const view = renderFlow();
      next();
      expect(screen.getByTestId("welcome-searching")).toHaveTextContent("Looking for another C64…");
      const button = screen.getByTestId("welcome-search-network");
      expect(button).toHaveAttribute("aria-busy", "true");

      mocks.found = { devices: [], searching: false, sweeping: false };
      rerender(view);
      expect(screen.getByTestId("welcome-another-none")).toBeInTheDocument();
      expect(screen.getByTestId("welcome-search-network")).toBe(button);
      expect(button).toHaveTextContent("Search this network");
      expect(button).not.toHaveAttribute("aria-busy");
    });

    it("keeps the search of every address available while the light search of the other C64 still runs, and asks for it", () => {
      mocks.connection = CONNECTED;
      mocks.found = { devices: [], searching: true, sweeping: false };
      renderFlow();
      next();
      const button = screen.getByTestId("welcome-search-network");

      expect(button).not.toHaveAttribute("aria-busy");
      expect(button).toHaveTextContent("Search this network");
      fireEvent.click(button);

      expect(mocks.startDiscovery).toHaveBeenCalledWith(expect.objectContaining({ includeLanScan: true }));
    });

    it("does not say nothing was found when the search ended before it had asked every address", () => {
      mocks.connection = CONNECTED;
      mocks.found = { devices: [], searching: false, incomplete: true };
      renderFlow();
      next();

      expect(screen.getByTestId("welcome-another-none")).toHaveTextContent(/ended before it had asked every address/);
    });

    it("offers no search of the network where the app cannot ask the network, and leaves Enter address", () => {
      mocks.searchAvailable = false;
      mocks.connection = CONNECTED;
      mocks.found = { devices: [], searching: false };
      renderFlow();
      next();

      expect(screen.queryByTestId("welcome-search-network")).toBeNull();
      expect(screen.getByTestId("welcome-another-none")).toBeInTheDocument();
      expect(screen.getByTestId("welcome-next")).toHaveTextContent("Enter address");
    });

    it("returns to the current C64 once a different one is connected", () => {
      mocks.connection = CONNECTED;
      const view = renderFlow();
      next();
      expect(stepOf()).toBe("another");

      mocks.connection = { state: "REAL_CONNECTED", deviceInfo: { product: "C64 Ultimate", hostname: "second" } };
      rerender(view);
      expect(stepOf()).toBe("current");
      expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Connected to C64 Ultimate · second");
    });

    it("returns to the current C64 when a found C64 connects", () => {
      mocks.connection = CONNECTED;
      renderFlow();
      next();
      act(() => mocks.onConnected.current());
      expect(stepOf()).toBe("current");
    });

    it("ends a Demo Mode or SID Player start-up mode only when a C64 connects while it is open", () => {
      mocks.connection = { state: "DEMO_ACTIVE", deviceInfo: null };
      const view = renderFlow();
      expect(mocks.actions.leaveStartupModeForConnectedC64).not.toHaveBeenCalled();

      mocks.connection = CONNECTED;
      rerender(view);
      expect(mocks.actions.leaveStartupModeForConnectedC64).toHaveBeenCalledTimes(1);
    });

    it("leaves the start-up mode alone when it opens on a C64 that was already connected", () => {
      mocks.connection = CONNECTED;
      renderFlow();
      expect(mocks.actions.leaveStartupModeForConnectedC64).not.toHaveBeenCalled();
    });
  });
});
