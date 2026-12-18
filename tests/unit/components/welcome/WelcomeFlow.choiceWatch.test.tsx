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
vi.mock("@/lib/connection/setupWatch", () => ({
  startSetupWatch: (...args: unknown[]) => mocks.watch(...args),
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
import {
  getDeviceDiscoveryState,
  resetDeviceDiscoveryStateForTests,
  startDeviceDiscovery,
} from "@/lib/deviceDiscovery/discoveryManager";

type FoundEvent = { scanId: string; candidate: Record<string, unknown> };

const answer = (address: string, uniqueId: string, hostname: string) => ({
  address,
  httpPort: 80,
  source: ["lan-scan"],
  product: "Ultimate 64 Elite",
  hostname,
  uniqueId,
});

describe("the welcome connect step with its real watch hook and discovery store", () => {
  let emit: (event: FoundEvent) => void;
  let finish: (result: unknown) => void;
  let scanId: string;
  let scanning: Promise<unknown>;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetDeviceDiscoveryStateForTests();
    resetAutoConnectForTests();
    mocks.nativeDiscover.mockReset();
    mocks.autoConnect.mockReset();
    mocks.watch.mockReset();
    mocks.watch.mockReturnValue({ active: true, stop: vi.fn() });
    mocks.connection = { state: "OFFLINE_NO_DEMO", deviceInfo: null };
    mocks.nativeAddListener.mockImplementation(async (_name: string, listener: (event: FoundEvent) => void) => {
      emit = listener;
      return { remove: async () => undefined };
    });
    mocks.nativeDiscover.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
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

  const searchAndFind = async (candidates: Record<string, unknown>[]) => {
    scanning = startDeviceDiscovery({ trigger: "settings", includeLanScan: true });
    await act(async () => {
      for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    });
    scanId = (mocks.nativeDiscover.mock.calls[0][0] as { scanId: string }).scanId;
    for (const candidate of candidates) await act(async () => emit({ scanId, candidate }));
    await act(async () => {
      finish({ candidates, scannedHosts: 1, elapsedMs: 1, unsupported: false });
      await scanning;
    });
  };

  it("keeps the C64s its search found for the user to choose from while the watch pauses", async () => {
    await searchAndFind([answer("192.0.2.20", "AAA", "desk"), answer("192.0.2.40", "BBB", "attic")]);

    expect(screen.getAllByTestId(/^welcome-found-device-/)).toHaveLength(2);
    expect(getDeviceDiscoveryState().candidates).toHaveLength(2);
  });

  it("drops the results of its search when the connect step is left", async () => {
    await searchAndFind([answer("192.0.2.20", "AAA", "desk"), answer("192.0.2.40", "BBB", "attic")]);

    fireEvent.click(screen.getByTestId("welcome-back"));

    expect(getDeviceDiscoveryState().candidates).toHaveLength(0);
  });
});
