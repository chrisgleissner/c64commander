/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  nativeDiscover: vi.fn(),
  nativeAddListener: vi.fn(),
  connection: { state: "OFFLINE_NO_DEMO", deviceInfo: null as Record<string, string> | null },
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
  mode: "first-run" as "first-run" | "update" | "manual",
  saveHost: vi.fn(),
  recordChoice: vi.fn(),
  card: vi.fn(),
  situation: "c64-not-answering",
  appMode: "full" as "full" | "sid-player",
  autoConnect: vi.fn(),
  wakeLock: vi.fn(),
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

vi.mock("@/lib/native/deviceDiscovery", () => ({
  DeviceDiscovery: {
    discover: (...a: unknown[]) => mocks.nativeDiscover(...a),
    addListener: (...a: unknown[]) => mocks.nativeAddListener(...a),
  },
}));

import WelcomeFlow from "@/components/welcome/WelcomeFlow";
import { beginAutoConnect, resetAutoConnectForTests, takeBackAutoConnected } from "@/lib/connection/autoConnectSingle";
import { resetDeviceDiscoveryStateForTests, startDeviceDiscovery } from "@/lib/deviceDiscovery/discoveryManager";

type FoundEvent = { scanId: string; candidate: Record<string, unknown> };

const answer = (address: string, uniqueId: string, hostname: string) => ({
  address,
  httpPort: 80,
  source: ["lan-scan"],
  product: "Ultimate 64 Elite",
  hostname,
  uniqueId,
});

describe("the welcome connect step with the real discovery store", () => {
  let emit: (event: FoundEvent) => void;
  let finish: (result: unknown) => void;
  let fail: (error: Error) => void;
  let scanId: string;
  let scanning: Promise<unknown>;

  const startSearch = async () => {
    scanning = startDeviceDiscovery({ trigger: "settings", includeLanScan: true });
    await act(async () => {
      for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    });
    scanId = (mocks.nativeDiscover.mock.calls[0][0] as { scanId: string }).scanId;
  };

  const completeSearch = (candidates: Record<string, unknown>[]) =>
    act(async () => {
      finish({ candidates, scannedHosts: 1, elapsedMs: 1, unsupported: false });
      await scanning;
    });

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetDeviceDiscoveryStateForTests();
    resetAutoConnectForTests();
    mocks.connectCandidate.mockClear();
    mocks.nativeDiscover.mockReset();
    mocks.autoConnect.mockReset();
    mocks.connectCandidate.mockClear();
    mocks.connection = { state: "OFFLINE_NO_DEMO", deviceInfo: null };
    mocks.nativeAddListener.mockImplementation(async (_name: string, listener: (event: FoundEvent) => void) => {
      emit = listener;
      return { remove: async () => undefined };
    });
    mocks.nativeDiscover.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    render(
      <MemoryRouter>
        <WelcomeFlow />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId("welcome-next"));
    fireEvent.click(screen.getByTestId("welcome-choice-c64"));
  });

  it("does not connect to the first C64 that answers while the search is still running", async () => {
    await startSearch();

    await act(async () => emit({ scanId, candidate: answer("192.0.2.20", "AAA", "desk") }));

    expect(mocks.autoConnect).not.toHaveBeenCalled();
    await completeSearch([answer("192.0.2.20", "AAA", "desk")]);
  });

  it("offers both C64s and connects to neither when a second one answers before the search ends", async () => {
    await startSearch();
    await act(async () => emit({ scanId, candidate: answer("192.0.2.20", "AAA", "desk") }));
    await act(async () => emit({ scanId, candidate: answer("192.0.2.40", "BBB", "attic") }));
    await completeSearch([answer("192.0.2.20", "AAA", "desk"), answer("192.0.2.40", "BBB", "attic")]);

    expect(mocks.autoConnect).not.toHaveBeenCalled();
    expect(screen.getAllByTestId(/^welcome-found-device-/)).toHaveLength(2);
  });

  it("offers the C64 that answered when the search then fails, instead of hiding it for good", async () => {
    await startSearch();
    await act(async () => emit({ scanId, candidate: answer("192.0.2.20", "AAA", "desk") }));
    await act(async () => {
      fail(new Error("native search failed"));
      await scanning;
    });

    expect(mocks.autoConnect).not.toHaveBeenCalled();
    expect(screen.getAllByTestId(/^welcome-found-device-/)).toHaveLength(1);
  });

  it("does not connect to the C64 that carries the saved name while the search is still running", async () => {
    await startSearch();

    await act(async () => emit({ scanId, candidate: answer("192.0.2.20", "AAA", "c64u") }));
    await act(async () => emit({ scanId, candidate: answer("192.0.2.40", "BBB", "attic") }));

    expect(screen.getAllByTestId(/^welcome-found-device-/)).toHaveLength(2);
    expect(mocks.connectCandidate).not.toHaveBeenCalled();
    await completeSearch([answer("192.0.2.20", "AAA", "c64u"), answer("192.0.2.40", "BBB", "attic")]);
  });

  it("connects to the C64 that carries the saved name once the search has ended", async () => {
    await startSearch();
    await act(async () => emit({ scanId, candidate: answer("192.0.2.20", "AAA", "c64u") }));
    await act(async () => emit({ scanId, candidate: answer("192.0.2.40", "BBB", "attic") }));
    await completeSearch([answer("192.0.2.20", "AAA", "c64u"), answer("192.0.2.40", "BBB", "attic")]);

    expect(mocks.connectCandidate).toHaveBeenCalledTimes(1);
    expect(mocks.connectCandidate.mock.calls[0][0]).toMatchObject({ address: "192.0.2.20" });
  });

  it("connects to the only C64 once the search has ended", async () => {
    await startSearch();
    await act(async () => emit({ scanId, candidate: answer("192.0.2.20", "AAA", "desk") }));
    await completeSearch([answer("192.0.2.20", "AAA", "desk")]);

    expect(mocks.autoConnect).toHaveBeenCalledTimes(1);
    expect(mocks.autoConnect.mock.calls[0][0]).toMatchObject({ address: "192.0.2.20" });
  });

  it("does not connect by its name to a C64 that was taken back after it connected by itself", async () => {
    await startSearch();
    await completeSearch([answer("192.0.2.20", "AAA", "c64u")]);
    const candidate = mocks.autoConnect.mock.calls[0][0];
    expect(mocks.connectCandidate).not.toHaveBeenCalled();

    await act(async () => void beginAutoConnect(candidate));
    await act(async () => takeBackAutoConnected());

    expect(screen.getAllByTestId(/^welcome-found-device-/)).toHaveLength(1);
    expect(mocks.connectCandidate).not.toHaveBeenCalled();
  });
});
