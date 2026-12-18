/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import {
  MANUAL_STEP_COUNT,
  SINGLE_PATH_STEP_COUNT,
  WELCOME_STEP_COUNT,
  backActionOf,
  choiceOfStep,
  firstStepOf,
  isSinglePath,
  resolveStep,
  stepBefore,
  stepCountOf,
  stepForChoice,
  stepNumber,
  type WelcomeStep,
} from "@/lib/welcome/welcomeFlow";

const STEPS: WelcomeStep[] = ["intro", "choose", "connect", "connected", "sid-player", "demo"];

describe("welcome flow", () => {
  it("maps each choice to the step it opens", () => {
    expect(stepForChoice("c64")).toBe("connect");
    expect(stepForChoice("sid-player")).toBe("sid-player");
    expect(stepForChoice("demo")).toBe("demo");
  });

  it("turns the connect step into the connected step when the C64 answers, and no other step", () => {
    expect(resolveStep("connect", true)).toBe("connected");
    expect(resolveStep("connect", false)).toBe("connect");
    for (const step of STEPS.filter((candidate) => candidate !== "connect")) {
      expect(resolveStep(step, true)).toBe(step);
    }
  });

  it("goes back to the choices from each choice's step, to the greeting from the choices, and stays on the first step", () => {
    expect(stepBefore("intro")).toBe("intro");
    expect(stepBefore("choose")).toBe("intro");
    for (const step of ["connect", "connected", "sid-player", "demo"] as const) {
      expect(stepBefore(step)).toBe("choose");
    }
  });

  it("says the left soft key does nothing on the first step and goes back everywhere else", () => {
    expect(backActionOf("intro")).toBe("none");
    for (const step of STEPS.filter((candidate) => candidate !== "intro")) expect(backActionOf(step)).toBe("back");
  });

  it("numbers the steps within the same total on every path", () => {
    expect(STEPS.map((step) => stepNumber(step))).toEqual([1, 2, 3, 3, 3, 3]);
    expect(WELCOME_STEP_COUNT).toBe(3);
  });

  it("names the choice an answer step belongs to", () => {
    expect(choiceOfStep("connect")).toBe("c64");
    expect(choiceOfStep("connected")).toBe("c64");
    expect(choiceOfStep("sid-player")).toBe("sid-player");
    expect(choiceOfStep("demo")).toBe("demo");
    expect(choiceOfStep("intro")).toBeNull();
    expect(choiceOfStep("choose")).toBeNull();
  });

  it("starts an updated installation on the connect step and a new one on the greeting", () => {
    expect(firstStepOf("first-run")).toBe("intro");
    expect(firstStepOf("update")).toBe("connect");
    expect(isSinglePath("first-run")).toBe(false);
    expect(isSinglePath("update")).toBe(true);
  });

  it("counts two steps on an updated installation's path, connect and connected", () => {
    expect(stepCountOf("first-run")).toBe(WELCOME_STEP_COUNT);
    expect(stepCountOf("update")).toBe(SINGLE_PATH_STEP_COUNT);
    expect((["connect", "connected"] as const).map((step) => stepNumber(step, "update"))).toEqual([1, 2]);
  });

  it("gives an updated installation no step to go back to, unless an address form is open", () => {
    for (const step of ["connect", "connected"] as const) {
      expect(backActionOf(step, "update")).toBe("none");
    }
    expect(backActionOf("connect", "update", true)).toBe("back");
    expect(backActionOf("connect", "first-run")).toBe("back");
  });

  it("shows a connected C64 as the current one in the wizard opened by hand, and never as Connected", () => {
    expect(resolveStep("connect", true, "manual")).toBe("current");
    expect(resolveStep("connect", true, "manual", true)).toBe("another");
    expect(resolveStep("connect", false, "manual", true)).toBe("another");
    expect(resolveStep("connect", false, "manual")).toBe("connect");
    expect(resolveStep("connect", true, "update")).toBe("connected");
    expect(resolveStep("connect", true)).toBe("connected");
  });

  it("starts the wizard opened by hand on the connect step and counts a single screen", () => {
    expect(firstStepOf("manual")).toBe("connect");
    expect(stepCountOf("manual")).toBe(MANUAL_STEP_COUNT);
    expect((["connect", "current", "another"] as const).map((step) => stepNumber(step, "manual"))).toEqual([1, 1, 1]);
  });

  it("closes on the left soft key on the first screen of the wizard opened by hand, and goes back from the others", () => {
    expect(backActionOf("connect", "manual")).toBe("close");
    expect(backActionOf("current", "manual")).toBe("close");
    expect(backActionOf("another", "manual")).toBe("back");
    expect(backActionOf("connect", "manual", true)).toBe("back");
  });
});
