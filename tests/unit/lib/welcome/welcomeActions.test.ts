/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  state: "OFFLINE_NO_DEMO",
  enterSidPlayer: vi.fn(async () => undefined),
  switchToFullApp: vi.fn(async () => undefined),
  pinDemoModeByUserChoice: vi.fn(async () => undefined),
  transitionToOfflineNoDemo: vi.fn(async () => undefined),
  acknowledge: vi.fn(),
  discard: vi.fn(),
  discardUserStarted: vi.fn(),
  requestTourStart: vi.fn(),
}));

vi.mock("@/lib/appMode/appModeTransitions", () => ({
  enterSidPlayer: mocks.enterSidPlayer,
  switchToFullApp: mocks.switchToFullApp,
}));
vi.mock("@/lib/connection/connectionManager", () => ({
  getConnectionSnapshot: () => ({ state: mocks.state }),
  pinDemoModeByUserChoice: mocks.pinDemoModeByUserChoice,
  transitionToOfflineNoDemo: mocks.transitionToOfflineNoDemo,
}));
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  acknowledgeDeviceDiscoveryResults: mocks.acknowledge,
  discardDeviceDiscovery: mocks.discard,
  discardUserStartedDeviceDiscovery: mocks.discardUserStarted,
}));
vi.mock("@/lib/tour/tourState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tour/tourState")>()),
  requestTourStart: mocks.requestTourStart,
}));

import { loadStartupMode, saveStartupModeByUser } from "@/lib/appMode/appModeStore";
import { EMPTY_TOUR_STATE, loadTourState, saveTourState } from "@/lib/tour/tourState";
import { tourStepsFor } from "@/lib/tour/steps";
import {
  chooseDemo,
  chooseSidPlayer,
  finishWelcome,
  leaveStartupModeForConnectedC64,
  leaveWelcome,
  tourStepAfterGreeting,
  undoChoice,
} from "@/lib/welcome/welcomeActions";
import { isWelcomeActive, openWelcome, resetWelcomeSessionForTests } from "@/lib/welcome/welcomeSession";
import { loadWelcomeState } from "@/lib/welcome/welcomeState";

describe("welcome actions", () => {
  beforeEach(() => {
    localStorage.clear();
    resetWelcomeSessionForTests();
    saveStartupModeByUser("default");
    mocks.state = "OFFLINE_NO_DEMO";
    Object.values(mocks).forEach((mock) => typeof mock === "function" && "mockClear" in mock && mock.mockClear());
  });

  it("choosing SID Player records the choice and enters SID Player", async () => {
    await chooseSidPlayer();
    expect(loadWelcomeState().choice).toBe("sid-player");
    expect(mocks.enterSidPlayer).toHaveBeenCalledTimes(1);
    expect(mocks.pinDemoModeByUserChoice).not.toHaveBeenCalled();
  });

  it("choosing Demo Mode records the choice, saves the start-up mode and pins the simulated device", async () => {
    await chooseDemo();
    expect(loadWelcomeState().choice).toBe("demo");
    expect(loadStartupMode()).toBe("demo");
    expect(mocks.pinDemoModeByUserChoice).toHaveBeenCalledTimes(1);
    expect(mocks.enterSidPlayer).not.toHaveBeenCalled();
  });

  it.each(["sid-player", "demo"] as const)("going back from %s returns to the full app", async (choice) => {
    await undoChoice(choice);
    expect(mocks.switchToFullApp).toHaveBeenCalledTimes(1);
  });

  it.each(["c64", null] as const)("going back from %s changes nothing", async (choice) => {
    await undoChoice(choice);
    expect(mocks.switchToFullApp).not.toHaveBeenCalled();
  });

  it("the tour opens on its second step, never on its own greeting", () => {
    expect(tourStepAfterGreeting("full")).toBe(tourStepsFor("full")[1].id);
    expect(tourStepAfterGreeting("full")).not.toBe(tourStepsFor("full")[0].id);
    expect(tourStepAfterGreeting("sid-player")).toBe(tourStepsFor("sid-player")[1].id);
  });

  it("finishing marks the welcome completed, acknowledges the search results and starts the tour at once", () => {
    finishWelcome();
    expect(loadWelcomeState().completedAt).not.toBeNull();
    expect(mocks.acknowledge).toHaveBeenCalledTimes(1);
    expect(mocks.requestTourStart).toHaveBeenCalledWith({ fromStepId: tourStepsFor("full")[1].id });
  });

  it("finishing an updated installation's welcome completes it and starts no tour", () => {
    finishWelcome("update");
    expect(loadWelcomeState().completedAt).not.toBeNull();
    expect(mocks.acknowledge).toHaveBeenCalledTimes(1);
    expect(mocks.requestTourStart).not.toHaveBeenCalled();
  });

  it("finishing in SID Player starts the tour from the SID Player steps", () => {
    saveStartupModeByUser("sid-player");
    finishWelcome();
    expect(mocks.requestTourStart).toHaveBeenCalledWith({ fromStepId: tourStepsFor("sid-player")[1].id });
  });

  it("skipping marks the welcome and the tour skipped and starts no tour", async () => {
    await leaveWelcome();
    expect(loadWelcomeState().skippedAt).not.toBeNull();
    expect(loadTourState().skippedAt).not.toBeNull();
    expect(mocks.requestTourStart).not.toHaveBeenCalled();
    expect(mocks.transitionToOfflineNoDemo).not.toHaveBeenCalled();
  });

  it("skipping after an update leaves the finished tour record as it was", async () => {
    saveTourState({ ...EMPTY_TOUR_STATE, completedAt: 5 });
    await leaveWelcome();
    expect(loadTourState()).toEqual({ ...EMPTY_TOUR_STATE, completedAt: 5 });
  });

  it.each([
    ["demo", "DEMO_ACTIVE"],
    ["sid-player", "OFFLINE_NO_DEMO"],
    ["default", "REAL_CONNECTED"],
  ] as const)("skipping from %s in %s ends the welcome offline in Full App", async (mode, state) => {
    saveStartupModeByUser(mode);
    mocks.state = state;
    await leaveWelcome();
    expect(loadStartupMode()).toBe("default");
    expect(mocks.discard).toHaveBeenCalledTimes(1);
    expect(mocks.transitionToOfflineNoDemo).toHaveBeenCalledTimes(state === "OFFLINE_NO_DEMO" ? 0 : 1);
  });

  it.each(["UNKNOWN", "DISCOVERING"])("skipping while the connection is %s ends the search offline", async (state) => {
    mocks.state = state;
    await leaveWelcome();
    expect(mocks.transitionToOfflineNoDemo).toHaveBeenCalledTimes(1);
  });

  describe("opened by hand", () => {
    beforeEach(() => {
      saveStartupModeByUser("demo");
      saveTourState({ ...EMPTY_TOUR_STATE, skippedAt: 5 });
      mocks.state = "DEMO_ACTIVE";
      openWelcome({ mode: "manual" });
    });

    it("Close changes nothing: not the connection, the start-up mode, the tour or the wizard record", async () => {
      await leaveWelcome("manual");

      expect(isWelcomeActive()).toBe(false);
      expect(mocks.transitionToOfflineNoDemo).not.toHaveBeenCalled();
      expect(mocks.discard).not.toHaveBeenCalled();
      expect(mocks.requestTourStart).not.toHaveBeenCalled();
      expect(loadStartupMode()).toBe("demo");
      expect(loadTourState()).toEqual({ ...EMPTY_TOUR_STATE, skippedAt: 5 });
      expect(loadWelcomeState()).toEqual({ completedAt: null, skippedAt: null, choice: null });
    });

    it("Close ends the search the wizard started, so no result or failure is left to open anything", async () => {
      await leaveWelcome("manual");

      expect(mocks.discardUserStarted).toHaveBeenCalledTimes(1);
    });

    it("finishing ends the search the wizard started too", () => {
      finishWelcome("manual");

      expect(mocks.discardUserStarted).toHaveBeenCalledTimes(1);
    });

    it("finishing closes it without a tour and without recording that the wizard was answered", () => {
      finishWelcome("manual");

      expect(isWelcomeActive()).toBe(false);
      expect(mocks.requestTourStart).not.toHaveBeenCalled();
      expect(loadWelcomeState()).toEqual({ completedAt: null, skippedAt: null, choice: null });
      expect(loadStartupMode()).toBe("demo");
    });

    it.each(["demo", "sid-player"] as const)("a C64 that connects ends the %s start-up mode", (mode) => {
      saveStartupModeByUser(mode);
      leaveStartupModeForConnectedC64();
      expect(loadStartupMode()).toBe("default");
    });

    it("leaves the default start-up mode as it is", () => {
      saveStartupModeByUser("default");
      leaveStartupModeForConnectedC64();
      expect(loadStartupMode()).toBe("default");
    });
  });
});
