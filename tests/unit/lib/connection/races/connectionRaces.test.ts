/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/*
 * The real connection manager, discovery manager and saved devices store run against a replaced transport and
 * native plugin. Each scenario is paused at every call into the replaced dependencies, a user action happens
 * there, and the paused call ends with success or failure. KNOWN_FAILURES lists what still fails.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gate, world } from "./world";

vi.mock("@/lib/native/deviceDiscovery", async () => {
  const { gate, world, infoOf } = await import("./world");
  const listeners = new Set<(event: { scanId: string; candidate: unknown }) => void>();
  const nativeCandidate = (host: string) => {
    const machine = world.machines.get(host);
    return machine
      ? {
          address: machine.host,
          httpPort: 80,
          source: ["lan-scan"],
          product: infoOf(machine).product,
          hostname: machine.hostname,
          uniqueId: machine.uniqueId,
          requiresPassword: false,
        }
      : null;
  };
  return {
    DeviceDiscovery: {
      discover: async (options: { scanId?: string }) => {
        for (const host of world.scanFinds) {
          const candidate = nativeCandidate(host);
          if (candidate && options.scanId)
            listeners.forEach((listener) => listener({ scanId: options.scanId!, candidate }));
        }
        await gate("scan");
        const delayMs = world.scanDelaysMs.shift() ?? 0;
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
        const candidates = world.scanFinds.flatMap((host) => nativeCandidate(host) ?? []);
        return { candidates, scannedHosts: 254, elapsedMs: 100 };
      },
      getNetworkStatus: async () => ({ online: world.networkOnline, supported: true }),
      openWifiSettings: async () => undefined,
      addListener: async (name: string, listener: (event: { scanId: string; candidate: unknown }) => void) => {
        if (name === "candidateFound") listeners.add(listener);
        return { remove: async () => void listeners.delete(listener) };
      },
    },
    openWifiSettings: async () => false,
  };
});

vi.mock("@/lib/connection/offlineStartup", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/connection/offlineStartup")>();
  const { gate, world } = await import("./world");
  const read = async () => {
    const unknown = { online: true, supported: false };
    const answered = gate("network-status").then(
      () => ({ online: world.networkOnline, supported: true }),
      () => unknown,
    );
    const noAnswer = new Promise<typeof unknown>((resolve) => setTimeout(() => resolve(unknown), 1500));
    return Promise.race([answered, noAnswer]);
  };
  return {
    ...original,
    readNativeNetworkStatus: read,
    isDeviceConfirmedOffline: async () => {
      const status = await read();
      return status.supported && !status.online;
    },
  };
});

vi.mock("@/lib/secureStorage", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/secureStorage")>();
  const { gate } = await import("./world");
  return {
    ...original,
    getPassword: async () => {
      await gate("password");
      return null;
    },
    getPasswordForDevice: async () => {
      await gate("password");
      return null;
    },
  };
});

vi.mock("@/lib/mock/mockServer", async () => {
  const { gate, world } = await import("./world");
  const url = "http://127.0.0.1:18080";
  return {
    isSimulatedDeviceAvailable: () => true,
    getActiveMockBaseUrl: () => (world.demoServerRunning ? url : null),
    getActiveMockFtpPort: () => null,
    getActiveMockToken: () => (world.demoServerRunning ? "token" : null),
    startMockServer: async () => {
      await gate("demo-server-start");
      world.demoServerRunning = true;
      return { baseUrl: url, token: "token" };
    },
    stopMockServer: async () => {
      await gate("demo-server-stop");
      world.demoServerRunning = false;
    },
  };
});

vi.mock("@/lib/streams/avMirrorSession", async () => {
  const { gate, world } = await import("./world");
  return {
    avMirrorSession: {
      get videoLive() {
        return world.mirrorLive;
      },
      audioLive: false,
      anyFeedFailed: false,
      subscribe: () => () => undefined,
      stopAll: async () => {
        await gate("mirror-stop");
        world.mirrorStops += 1;
        world.mirrorLive = false;
      },
      startVideo: async () => {
        world.mirrorLive = true;
        world.mirrorStarts.push({ target: world.readTarget() });
      },
      startAudio: async () => undefined,
    },
  };
});

import { getC64API, getC64APIConfigSnapshot } from "@/lib/c64api";
import { clearLogs } from "@/lib/logging";
import {
  discoverConnection,
  getConnectionSnapshot,
  initializeConnectionManager,
  noteDeviceUnreachable,
  pinDemoModeByUserChoice,
  setSavedDeviceSwitchProbeWindow,
  transitionToOfflineNoDemo,
  verifyCurrentConnectionTarget,
} from "@/lib/connection/connectionManager";
import {
  acknowledgeDeviceDiscoveryResults,
  getDeviceDiscoveryState,
  resetDeviceDiscoveryStateForTests,
  startDeviceDiscovery,
} from "@/lib/deviceDiscovery/discoveryManager";
import { resetMachineSwitchOfferForTests } from "@/lib/connection/machineSwitchOffer";
import {
  addSavedDevice,
  completeSavedDeviceVerification,
  getSavedDevicesSnapshot,
  resetSavedDevicesCacheForTests,
  selectSavedDevice,
  updateSavedDevice,
} from "@/lib/savedDevices/store";
import { useCheckedHostSave } from "@/hooks/useCheckedHostSave";
import { useConnectDiscoveredDevice } from "@/hooks/useConnectDiscoveredDevice";
import { useSavedDeviceSwitching } from "@/hooks/useSavedDeviceSwitching";
import { KNOWN_FAILURES } from "./knownFailures";
import { addMachine, fakeFetch, prepareHold, resetWorld, type Outcome } from "./world";

const DEMO_URL = "http://127.0.0.1:18080";
const HOSTS = { a: "10.0.0.1", b: "10.0.0.2", c: "10.0.0.3", d: "10.0.0.4", aMoved: "10.0.0.9" } as const;

/** Dynamic imports need real time to load once; loading them first keeps every later one within the fake clock. */
const preloadLazyModules = async () => {
  await import("@/lib/connection/relocateSavedDevice");
  await import("@/lib/deviceCapabilities");
  await import("@/lib/mock/mockConfig");
};

/** What the person is doing through the app's own hooks: the same claims and attempt owners the screens use. */
const user = {
  hooks: null as null | {
    current: {
      switchSaved: ReturnType<typeof useSavedDeviceSwitching>;
      connect: ReturnType<typeof useConnectDiscoveredDevice>["connectCandidate"];
      save: ReturnType<typeof useCheckedHostSave>;
    };
  },
  attempt: { started: false, givenUp: false, controller: new AbortController() },
};

const mountUserHooks = () =>
  renderHook(
    () => ({
      switchSaved: useSavedDeviceSwitching(),
      connect: useConnectDiscoveredDevice(() => undefined, { announceSelection: false }).connectCandidate,
      save: useCheckedHostSave(),
    }),
    {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(MemoryRouter, { initialEntries: ["/"] }, children),
        ),
    },
  );

const setUpWorld = async () => {
  localStorage.clear();
  sessionStorage.clear();
  resetWorld();
  resetSavedDevicesCacheForTests();
  resetDeviceDiscoveryStateForTests();
  resetMachineSwitchOfferForTests();
  addMachine({ host: HOSTS.a, uniqueId: "AAAA01", hostname: "desk", reachable: false });
  addMachine({ host: HOSTS.b, uniqueId: "BBBB02", hostname: "attic", reachable: true });
  addMachine({ host: HOSTS.c, uniqueId: "CCCC03", hostname: "cellar", reachable: true });
  addMachine({ host: HOSTS.d, uniqueId: "DDDD04", hostname: "shed", reachable: true });
  addMachine({ host: HOSTS.aMoved, uniqueId: "AAAA01", hostname: "desk", reachable: true });
  for (const id of ["a", "b", "c"] as const) {
    addSavedDevice({
      id,
      name: id,
      host: HOSTS[id],
      httpPort: 80,
      ftpPort: 21,
      telnetPort: 23,
      lastKnownProduct: null,
      lastKnownHostname: null,
      lastKnownUniqueId: null,
      hasPassword: false,
    } as never);
  }
  selectSavedDevice("a");
  world.readTarget = () => getC64APIConfigSnapshot().deviceHost ?? null;
  world.readSelectedHost = () => selectedHost();
  await initializeConnectionManager();
};

const unknownIdentity = (host: string) => {
  const machine = world.machines.get(host);
  if (machine) machine.uniqueId = "";
};

type Scenario = {
  name: string;
  /** Hosts another caller's search finds; that search must survive whatever the connection run does. */
  otherCallerFinds?: string[];
  setup: () => void | Promise<void>;
  start: () => Promise<unknown>;
};

const SCENARIOS: Scenario[] = [
  {
    name: "startup: selected silent, another saved C64 of unknown identity answers",
    setup: () => unknownIdentity(HOSTS.b),
    start: () => discoverConnection("startup"),
  },
  {
    name: "startup: selected answers",
    setup: () => {
      world.machines.get(HOSTS.a)!.reachable = true;
    },
    start: () => discoverConnection("startup"),
  },
  {
    name: "resume: selected moved to a new address, another C64 answers and asks a question",
    setup: () => {
      world.scanFinds = [HOSTS.aMoved];
      const device = getSavedDevicesSnapshot().devices.find((entry) => entry.id === "a")!;
      completeSavedDeviceVerification(device.id, { product: "C64 Ultimate", hostname: "desk", unique_id: "AAAA01" });
    },
    start: () => discoverConnection("resume"),
  },
  {
    name: "manual: nothing saved answers, the search finds an unsaved C64",
    setup: () => {
      world.machines.get(HOSTS.b)!.reachable = false;
      world.machines.get(HOSTS.c)!.reachable = false;
      world.scanFinds = [HOSTS.d];
    },
    start: () => discoverConnection("manual"),
  },
  {
    name: "startup: nothing answers and the search finds nothing",
    setup: () => {
      world.machines.get(HOSTS.b)!.reachable = false;
      world.machines.get(HOSTS.c)!.reachable = false;
    },
    start: () => discoverConnection("startup"),
  },
  {
    name: "switch: the user connects to a saved C64",
    setup: () => undefined,
    start: async () => {
      selectSavedDevice("b");
      await verifyCurrentConnectionTarget({ deviceHost: HOSTS.b });
    },
  },
  {
    name: "tap: the user taps a saved C64 while connected, with Live View on and a saved password",
    setup: async () => {
      world.machines.get(HOSTS.a)!.reachable = true;
      updateSavedDevice("b", { hasPassword: true });
      await discoverConnection("manual");
    },
    start: () => {
      user.attempt.started = true;
      return user.hooks!.current.switchSaved("b", { isCurrent: () => !user.attempt.givenUp });
    },
  },
  {
    name: "choose: the user uses a found C64 from the picker",
    setup: async () => {
      world.machines.get(HOSTS.b)!.reachable = false;
      world.machines.get(HOSTS.c)!.reachable = false;
      world.scanFinds = [HOSTS.d];
      await startDeviceDiscovery({ trigger: "settings", includeLanScan: true });
    },
    start: () => {
      user.attempt.started = true;
      const found = getDeviceDiscoveryState().candidates[0]!;
      return user.hooks!.current.connect(found, undefined, {
        isCurrent: () => !user.attempt.givenUp,
        failureIsNotShown: true,
      });
    },
  },
  {
    name: "save: the user saves a typed address from the Demo Mode offer and a switch is needed",
    setup: () => {
      world.machines.get(HOSTS.a)!.reachable = true;
    },
    start: () => {
      user.attempt.started = true;
      return user.hooks!.current.save(HOSTS.c, HOSTS.a, {
        asNewDevice: true,
        dismissInterstitial: true,
        trigger: "settings",
        signal: user.attempt.controller.signal,
      });
    },
  },
  {
    name: "manual: another caller's search is running when the run starts",
    otherCallerFinds: [HOSTS.d],
    setup: () => {
      world.machines.get(HOSTS.b)!.reachable = false;
      world.machines.get(HOSTS.c)!.reachable = false;
      world.scanFinds = [HOSTS.d];
    },
    start: async () => {
      world.scanDelaysMs = [12_000];
      void startDeviceDiscovery({ trigger: "settings", includeLanScan: true });
      await discoverConnection("manual");
    },
  },
  {
    name: "background: connected, a background probe runs while the C64 answers",
    setup: () => {
      world.machines.get(HOSTS.a)!.reachable = true;
    },
    start: async () => {
      await discoverConnection("manual");
      await discoverConnection("background");
    },
  },
  {
    name: "background: offline, the C64 comes back and a background probe runs",
    setup: () => {
      world.machines.get(HOSTS.b)!.reachable = false;
      world.machines.get(HOSTS.c)!.reachable = false;
    },
    start: async () => {
      await discoverConnection("manual");
      world.machines.get(HOSTS.a)!.reachable = true;
      await discoverConnection("background");
    },
  },
];

type Interference = {
  name: string;
  act: () => Promise<void>;
  /** What must hold at the end, besides the rules that hold for every combination. */
  expect: (report: Report) => void;
  /** What the person does once everything has settled, to prove the app is still usable. */
  afterwards?: (report: Report) => Promise<void>;
};

type Report = {
  problems: string[];
  candidatesAtInterference: string[];
  acknowledgedAtInterference: boolean;
};

const selectedHost = () => {
  const snapshot = getSavedDevicesSnapshot();
  return snapshot.devices.find((device) => device.id === snapshot.selectedDeviceId)?.host ?? null;
};

const INTERFERENCES: Interference[] = [
  {
    name: "the user connects to another C64",
    act: async () => {
      world.machines.get(HOSTS.c)!.reachable = true;
      await user.hooks!.current.switchSaved("c");
    },
    expect: (report) => {
      const state = getConnectionSnapshot().state;
      if (state !== "REAL_CONNECTED")
        report.problems.push(`expected the C64 the user chose to be connected, got ${state}`);
      if (selectedHost() !== HOSTS.c) report.problems.push(`selected entry is ${selectedHost()}, not ${HOSTS.c}`);
      if (getC64APIConfigSnapshot().deviceHost !== HOSTS.c) {
        report.problems.push(`API target is ${getC64APIConfigSnapshot().deviceHost}, not ${HOSTS.c}`);
      }
    },
  },
  {
    name: "the user gives up the attempt",
    act: async () => {
      user.attempt.givenUp = true;
      user.attempt.controller.abort();
    },
    expect: (report) => {
      const last = world.mirrorStarts[world.mirrorStarts.length - 1];
      if (
        user.attempt.started &&
        world.mirrorStops > 0 &&
        getConnectionSnapshot().state === "REAL_CONNECTED" &&
        !last
      ) {
        report.problems.push("Live View was stopped for the attempt and stayed off after it was given up");
      }
    },
    afterwards: async (report) => {
      await pinDemoModeByUserChoice();
      await vi.advanceTimersByTimeAsync(10_000);
      if (getConnectionSnapshot().state !== "DEMO_ACTIVE") {
        report.problems.push(
          `Demo Mode did not start after the attempt was given up: ${getConnectionSnapshot().state}`,
        );
      }
      apiConsistentWithState(report);
    },
  },
  {
    name: "the user sends a command",
    act: async () => {
      await getC64API()
        .machinePause()
        .catch(() => undefined);
    },
    expect: (report) => {
      for (const command of world.commands) {
        if (command.host !== "127.0.0.1" && command.host !== command.selectedHost) {
          report.problems.push(`a command reached ${command.host} while ${command.selectedHost} was selected`);
        }
      }
    },
  },
  {
    name: "the user chooses a found C64 that does not answer",
    act: async () => {
      world.machines.get(HOSTS.c)!.reachable = false;
      selectSavedDevice("c");
      setSavedDeviceSwitchProbeWindow(true);
      try {
        await verifyCurrentConnectionTarget({ deviceHost: HOSTS.c });
      } finally {
        setSavedDeviceSwitchProbeWindow(false);
      }
    },
    expect: (report) => {
      const found = getDeviceDiscoveryState().candidates.map((candidate) => candidate.address);
      for (const address of report.candidatesAtInterference) {
        if (!found.includes(address)) report.problems.push(`the choice ${address} was lost from the picker`);
      }
    },
  },
  {
    name: "the user chooses Demo Mode",
    act: () => pinDemoModeByUserChoice(),
    expect: (report) => {
      const state = getConnectionSnapshot().state;
      if (state !== "DEMO_ACTIVE") report.problems.push(`expected Demo Mode, got ${state}`);
    },
  },
  {
    name: "the user chooses offline",
    act: () => transitionToOfflineNoDemo("manual"),
    expect: () => undefined,
  },
  {
    name: "the user starts a search",
    act: async () => {
      world.scanFinds = [HOSTS.d];
      await startDeviceDiscovery({ trigger: "settings", includeLanScan: true });
    },
    expect: (report) => {
      const found = getDeviceDiscoveryState().candidates.map((candidate) => candidate.address);
      if (!found.includes(HOSTS.d))
        report.problems.push(`the user's search results were lost (${found.join(",") || "none"})`);
    },
  },
  {
    name: "the user dismisses the picker",
    act: async () => acknowledgeDeviceDiscoveryResults(),
    expect: (report) => {
      const discovery = getDeviceDiscoveryState();
      const sameResult =
        discovery.candidates.map((candidate) => candidate.address).join() === report.candidatesAtInterference.join();
      if (discovery.candidates.length > 0 && sameResult && !discovery.acknowledged) {
        report.problems.push("a picker the user dismissed was opened again with the same result");
      }
    },
  },
  {
    name: "a background probe runs",
    act: async () => {
      await discoverConnection("background");
    },
    expect: () => undefined,
  },
  {
    name: "the network switches from Wi-Fi to mobile data and back",
    act: async () => {
      world.networkOnline = false;
      await noteDeviceUnreachable("network-lost");
      world.networkOnline = true;
      await discoverConnection("resume");
    },
    expect: () => undefined,
  },
  {
    name: "the user retries the connection",
    act: async () => {
      await discoverConnection("manual");
    },
    expect: () => undefined,
  },
  {
    name: "the network goes away",
    act: async () => {
      world.networkOnline = false;
      await noteDeviceUnreachable("network-lost");
    },
    expect: () => undefined,
  },
];

const OUTCOMES: Outcome[] = ["ok", "fail", "hang"];

const EXPECTED_AWAITS: Record<string, string[]> = {
  "startup: selected silent, another saved C64 of unknown identity answers": [
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "fetch:c64u",
    "fetch:10.0.0.2",
    "fetch:10.0.0.3",
    "network-status",
    "mirror-stop",
    "fetch:10.0.0.2",
    "demo-server-stop",
  ],
  "startup: selected answers": ["network-status", "password", "fetch:10.0.0.1", "demo-server-stop"],
  "resume: selected moved to a new address, another C64 answers and asks a question": [
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "fetch:c64u",
    "fetch:10.0.0.2",
    "fetch:10.0.0.3",
    "network-status",
    "scan",
    "password",
    "fetch:10.0.0.9",
    "password",
    "demo-server-stop",
  ],
  "manual: nothing saved answers, the search finds an unsaved C64": [
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "fetch:c64u",
    "fetch:10.0.0.2",
    "fetch:10.0.0.3",
    "network-status",
    "network-status",
    "network-status",
    "scan",
    "password",
    "demo-server-stop",
  ],
  "startup: nothing answers and the search finds nothing": [
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "fetch:c64u",
    "fetch:10.0.0.2",
    "fetch:10.0.0.3",
    "network-status",
    "network-status",
    "network-status",
    "scan",
    "network-status",
    "demo-server-start",
    "fetch:127.0.0.1",
    "network-status",
  ],
  "switch: the user connects to a saved C64": ["fetch:10.0.0.2", "demo-server-stop"],
  "tap: the user taps a saved C64 while connected, with Live View on and a saved password": [
    "password",
    "mirror-stop",
    "fetch:10.0.0.2",
    "demo-server-stop",
  ],
  "choose: the user uses a found C64 from the picker": [
    "fetch:10.0.0.4",
    "mirror-stop",
    "fetch:10.0.0.4",
    "demo-server-stop",
  ],
  "save: the user saves a typed address from the Demo Mode offer and a switch is needed": [
    "fetch:10.0.0.3",
    "mirror-stop",
    "fetch:10.0.0.3",
    "demo-server-stop",
  ],
  "manual: another caller's search is running when the run starts": [
    "scan",
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "fetch:c64u",
    "fetch:10.0.0.2",
    "fetch:10.0.0.3",
    "network-status",
    "network-status",
    "network-status",
    "password",
    "demo-server-stop",
  ],
  "background: connected, a background probe runs while the C64 answers": [
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "demo-server-stop",
    "network-status",
  ],
  "background: offline, the C64 comes back and a background probe runs": [
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "network-status",
    "fetch:c64u",
    "fetch:10.0.0.2",
    "fetch:10.0.0.3",
    "network-status",
    "network-status",
    "network-status",
    "scan",
    "network-status",
    "demo-server-start",
    "fetch:127.0.0.1",
    "network-status",
    "network-status",
    "password",
    "fetch:10.0.0.1",
    "password",
    "demo-server-stop",
  ],
};

const apiConsistentWithState = (report: Report) => {
  const state = getConnectionSnapshot().state;
  const config = getC64APIConfigSnapshot();
  if (state === "REAL_CONNECTED" || state === "OFFLINE_NO_DEMO") {
    if (config.deviceHost !== selectedHost()) {
      report.problems.push(
        `${state}: API target ${config.deviceHost} differs from the selected entry ${selectedHost()}`,
      );
    }
  }
  if (state === "DEMO_ACTIVE" && !config.baseUrl.startsWith(DEMO_URL)) {
    report.problems.push(`DEMO_ACTIVE: API target is ${config.baseUrl}, not the simulated device ${DEMO_URL}`);
  }
  if (state === "REAL_CONNECTED") {
    const identity = getConnectionSnapshot().deviceInfo?.hostname;
    const expected = world.machines.get(selectedHost() ?? "")?.hostname;
    if (identity && expected && identity !== expected) {
      report.problems.push(`REAL_CONNECTED: the connection reports ${identity}, the selected entry is ${expected}`);
    }
  }
  const lastStart = world.mirrorStarts[world.mirrorStarts.length - 1];
  if (state === "REAL_CONNECTED" && lastStart && lastStart.target !== config.deviceHost) {
    report.problems.push(`Live View was sent to ${lastStart.target}, the connection is ${config.deviceHost}`);
  }
};

const play = async (
  scenario: Scenario,
  pause: { index: number; interference: Interference; outcome: Outcome } | null,
  check: (report: Report) => void,
): Promise<{ calls: string[]; report: Report }> => {
  await setUpWorld();
  user.attempt = { started: false, givenUp: false, controller: new AbortController() };
  const mounted = mountUserHooks();
  user.hooks = mounted.result;
  await scenario.setup();
  clearLogs();
  const report: Report = { problems: [], candidatesAtInterference: [], acknowledgedAtInterference: false };
  world.calls = [];
  world.free = false;
  const hold = pause ? prepareHold(pause.index) : null;
  world.hold = hold;
  void scenario.start().catch(() => undefined);
  let reached = false;
  void hold?.reachedPromise.then(() => {
    reached = true;
  });
  for (let step = 0; step < 120 && !reached; step += 1) await vi.advanceTimersByTimeAsync(250);
  const calls = [...world.calls];
  if (pause && hold && reached) {
    world.free = true;
    const before = getDeviceDiscoveryState();
    report.candidatesAtInterference = before.candidates.map((candidate) => candidate.address);
    report.acknowledgedAtInterference = before.acknowledged;
    let actionDone = false;
    const acted = pause.interference.act().finally(() => {
      actionDone = true;
    });
    void acted.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1000);
    hold.release(pause.outcome);
    await vi.advanceTimersByTimeAsync(120_000);
    if (!actionDone) report.problems.push("the user's action still waits for a step that never finishes");
  } else if (pause) {
    report.problems.push(`pause point ${pause.index} was not reached`);
  }
  world.free = true;
  await vi.advanceTimersByTimeAsync(120_000);
  check(report);
  if (world.lateReleases.length > 0) {
    const settledProblems = report.problems.length;
    world.lateReleases.forEach((release) => release());
    await vi.advanceTimersByTimeAsync(120_000);
    const problemsBefore = report.problems.slice(0, settledProblems);
    report.problems.length = 0;
    check(report);
    const late = report.problems.filter((problem) => !problemsBefore.includes(problem));
    report.problems.splice(
      0,
      report.problems.length,
      ...problemsBefore,
      ...late.map((p) => `after the step finished late: ${p}`),
    );
  }
  if (pause?.interference.afterwards) await pause.interference.afterwards(report);
  mounted.unmount();
  return { calls, report };
};

type Pause = { name: string; outcome: Outcome } | null;

/** Rows with a different expected result: the simulated device did not start, or the automatic search failed. */
const settledChecks = (report: Report, interference: Interference | null, scenario: Scenario, pause: Pause) => {
  if (getConnectionSnapshot().state === "DISCOVERING") report.problems.push("the connection is still DISCOVERING");
  if (getDeviceDiscoveryState().phase === "scanning") report.problems.push("a search is still scanning");
  apiConsistentWithState(report);
  const sharedScanFailed = pause?.name === "scan" && pause.outcome !== "ok";
  if (sharedScanFailed) {
    // The user's search shares the failure of a network search that already runs. It waits for a failing automatic
    // search, which asks less, and then runs on its own.
    if (interference?.name === "the user starts a search") {
      const { phase } = getDeviceDiscoveryState();
      const expected = scenario.otherCallerFinds ? "error" : "complete";
      if (phase !== expected) report.problems.push(`the user's search after a failing one ended as ${phase}`);
      if (expected === "complete") interference.expect(report);
    }
  } else {
    interference?.expect(report);
    const found = getDeviceDiscoveryState().candidates.map((candidate) => candidate.address);
    for (const host of interference ? (scenario.otherCallerFinds ?? []) : []) {
      if (!found.includes(host)) report.problems.push(`the search of another caller lost its result ${host}`);
    }
  }
  if (vi.getTimerCount() > 0) report.problems.push(`${vi.getTimerCount()} timers are left`);
};

describe("connection races", () => {
  beforeEach(async () => {
    await preloadLazyModules();
    vi.useFakeTimers();
    vi.stubGlobal("fetch", fakeFetch);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))(
    "%s: every await, every interference, success and failure",
    async (_name, scenario) => {
      const baseline = await play(scenario, null, (report) => settledChecks(report, null, scenario, null));
      expect(baseline.report.problems).toEqual([]);
      expect(baseline.calls, "the awaits of this scenario changed: add the new ones to EXPECTED_AWAITS").toEqual(
        EXPECTED_AWAITS[scenario.name],
      );
      const failures: string[] = [];
      for (let index = 0; index < baseline.calls.length; index += 1) {
        for (const interference of INTERFERENCES) {
          for (const outcome of OUTCOMES) {
            const pause = { name: baseline.calls[index]!, outcome };
            const { report } = await play(scenario, { index, interference, outcome }, (current) =>
              settledChecks(current, interference, scenario, pause),
            );
            for (const problem of report.problems) {
              failures.push(`#${index} ${baseline.calls[index]} ${outcome} | ${interference.name} | ${problem}`);
            }
          }
        }
      }
      expect(failures, "a fixed combination must be removed from KNOWN_FAILURES").toEqual(
        KNOWN_FAILURES[scenario.name] ?? [],
      );
    },
    600_000,
  );
});
