/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const memory = vi.hoisted(() => ({ neverConnected: true }));
vi.mock("@/lib/connection/demoOfferMemory", () => ({ hasNeverConnectedDevice: () => memory.neverConnected }));

import { saveStartupModeByUser } from "@/lib/appMode/appModeStore";
import { EMPTY_TOUR_STATE, TOUR_STATE_KEY, loadTourState, saveTourState } from "@/lib/tour/tourState";
import {
  beginWelcomeIfDue,
  closeWelcome,
  completeWelcome,
  getWelcomeMode,
  isWelcomeActive,
  isWelcomeDue,
  openWelcome,
  recordWelcomeChoice,
  resetWelcomeSessionForTests,
  skipWelcome,
  subscribeWelcome,
  welcomeChoiceWithholdsDemoOffer,
  welcomeModeFor,
} from "@/lib/welcome/welcomeSession";
import { EMPTY_WELCOME_STATE, WELCOME_STATE_KEY, loadWelcomeState, saveWelcomeState } from "@/lib/welcome/welcomeState";

const newInstall = {
  state: EMPTY_WELCOME_STATE,
  startupMode: "default" as const,
  neverConnected: true,
};

describe("isWelcomeDue", () => {
  it("is due on a new installation", () => {
    expect(isWelcomeDue(newInstall)).toBe(true);
  });

  it.each([
    ["the welcome was completed", { state: { ...EMPTY_WELCOME_STATE, completedAt: 1 } }],
    ["the welcome was skipped", { state: { ...EMPTY_WELCOME_STATE, skippedAt: 1 } }],
    ["the start-up mode is Demo Mode", { startupMode: "demo" as const }],
    ["the start-up mode is SID Player", { startupMode: "sid-player" as const }],
    ["a device was reached before", { neverConnected: false }],
  ])("is not due when %s", (_name, override) => {
    expect(isWelcomeDue({ ...newInstall, ...override })).toBe(false);
  });
});

describe("welcomeModeFor", () => {
  it("is the full welcome when no tour was ever answered", () => {
    expect(welcomeModeFor(EMPTY_TOUR_STATE)).toBe("first-run");
  });

  it.each([
    ["completed", { completedAt: 1 }],
    ["skipped", { skippedAt: 1 }],
  ])("goes straight to the C64 when the tour was %s", (_name, answer) => {
    expect(welcomeModeFor({ ...EMPTY_TOUR_STATE, ...answer })).toBe("update");
  });
});

describe("the welcome session", () => {
  beforeEach(() => {
    localStorage.clear();
    memory.neverConnected = true;
    saveStartupModeByUser("default");
    resetWelcomeSessionForTests();
  });

  it("opens on a new installation and tells subscribers", () => {
    const listener = vi.fn();
    subscribeWelcome(listener);

    expect(beginWelcomeIfDue()).toBe(true);

    expect(isWelcomeActive()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("opens once, in update mode, for an installation whose tour was finished and that never connected", () => {
    localStorage.setItem(TOUR_STATE_KEY, JSON.stringify({ ...EMPTY_TOUR_STATE, completedAt: 5 }));

    expect(beginWelcomeIfDue()).toBe(true);
    expect(isWelcomeActive()).toBe(true);
    expect(getWelcomeMode()).toBe("update");
  });

  it("opens in update mode when the tour was skipped, and in first-run mode when it has no record", () => {
    saveTourState({ ...EMPTY_TOUR_STATE, skippedAt: 5 });
    beginWelcomeIfDue();
    expect(getWelcomeMode()).toBe("update");

    localStorage.clear();
    resetWelcomeSessionForTests();
    beginWelcomeIfDue();
    expect(getWelcomeMode()).toBe("first-run");
  });

  it("never opens again after an update's welcome was skipped, and leaves the tour record as it was", () => {
    saveTourState({ ...EMPTY_TOUR_STATE, completedAt: 5 });
    beginWelcomeIfDue();
    skipWelcome(777);
    resetWelcomeSessionForTests();

    expect(beginWelcomeIfDue()).toBe(false);
    expect(loadTourState()).toEqual({ ...EMPTY_TOUR_STATE, completedAt: 5 });
  });

  it("stays closed for an installation that connected, whatever its tour says", () => {
    memory.neverConnected = false;
    saveTourState({ ...EMPTY_TOUR_STATE, completedAt: 5 });

    expect(beginWelcomeIfDue()).toBe(false);
    expect(isWelcomeActive()).toBe(false);
  });

  it("stays open after choosing Demo Mode changes the start-up mode", () => {
    beginWelcomeIfDue();

    saveStartupModeByUser("demo");

    expect(isWelcomeActive()).toBe(true);
  });

  it("closes and records the time when it is completed", () => {
    beginWelcomeIfDue();

    completeWelcome(1234);

    expect(isWelcomeActive()).toBe(false);
    expect(loadWelcomeState().completedAt).toBe(1234);
  });

  it("closes on Skip, marks the tour skipped too and keeps the choice made so far", () => {
    beginWelcomeIfDue();
    recordWelcomeChoice("c64");

    skipWelcome(777);

    expect(isWelcomeActive()).toBe(false);
    expect(loadWelcomeState()).toEqual({ completedAt: null, skippedAt: 777, choice: "c64" });
    expect(loadTourState().skippedAt).toBe(777);
  });

  it("does not open again once it was completed", () => {
    beginWelcomeIfDue();
    completeWelcome(1);
    resetWelcomeSessionForTests();

    expect(beginWelcomeIfDue()).toBe(false);
  });
});

describe("the wizard opened by hand", () => {
  beforeEach(() => {
    localStorage.clear();
    memory.neverConnected = false;
    saveStartupModeByUser("demo");
    resetWelcomeSessionForTests();
  });

  it("opens in manual mode on a connected install, whatever its start-up mode, and tells subscribers", () => {
    const listener = vi.fn();
    subscribeWelcome(listener);

    openWelcome({ mode: "manual" });

    expect(isWelcomeActive()).toBe(true);
    expect(getWelcomeMode()).toBe("manual");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("keeps a wizard that is already open as it is", () => {
    memory.neverConnected = true;
    saveStartupModeByUser("default");
    beginWelcomeIfDue();
    const listener = vi.fn();
    subscribeWelcome(listener);

    openWelcome({ mode: "manual" });

    expect(getWelcomeMode()).toBe("first-run");
    expect(listener).not.toHaveBeenCalled();
  });

  it("writes nothing when it opens or closes: not the wizard record, the tour record or the start-up mode", () => {
    saveTourState({ ...EMPTY_TOUR_STATE, completedAt: 5 });
    const before = { ...localStorage };

    openWelcome({ mode: "manual" });
    closeWelcome();

    expect(isWelcomeActive()).toBe(false);
    expect({ ...localStorage }).toEqual(before);
    expect(loadWelcomeState()).toEqual(EMPTY_WELCOME_STATE);
    expect(loadTourState()).toEqual({ ...EMPTY_TOUR_STATE, completedAt: 5 });
  });

  it("can be opened again after it was closed, and a later launch is still decided by the stored answers", () => {
    openWelcome({ mode: "manual" });
    closeWelcome();
    openWelcome({ mode: "manual" });
    expect(isWelcomeActive()).toBe(true);

    closeWelcome();
    resetWelcomeSessionForTests();
    memory.neverConnected = true;
    saveStartupModeByUser("default");
    expect(beginWelcomeIfDue()).toBe(true);
    expect(getWelcomeMode()).toBe("first-run");
  });
});

describe("the later-launch Demo Mode rule", () => {
  beforeEach(() => {
    localStorage.clear();
    memory.neverConnected = true;
  });

  it("withholds the Demo Mode offer from a C64 owner who has never connected", () => {
    saveWelcomeState({ completedAt: null, skippedAt: 1, choice: "c64" });
    expect(welcomeChoiceWithholdsDemoOffer()).toBe(true);
  });

  it("leaves the offer for everybody else", () => {
    saveWelcomeState({ completedAt: null, skippedAt: 1, choice: null });
    expect(welcomeChoiceWithholdsDemoOffer()).toBe(false);
    saveWelcomeState({ completedAt: 1, skippedAt: null, choice: "demo" });
    expect(welcomeChoiceWithholdsDemoOffer()).toBe(false);
  });

  it("leaves the offer once a device has been reached", () => {
    saveWelcomeState({ completedAt: 1, skippedAt: null, choice: "c64" });
    memory.neverConnected = false;
    expect(welcomeChoiceWithholdsDemoOffer()).toBe(false);
  });

  it("reads a stored state with unknown fields as empty values", () => {
    localStorage.setItem(WELCOME_STATE_KEY, JSON.stringify({ completedAt: "x", choice: "other" }));
    expect(loadWelcomeState()).toEqual(EMPTY_WELCOME_STATE);
  });
});
