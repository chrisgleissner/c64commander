/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import {
  WELCOME_STEP_COUNT,
  backActionOf,
  choiceOfStep,
  resolveStep,
  stepBefore,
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
    expect(STEPS.map(stepNumber)).toEqual([1, 2, 3, 3, 3, 3]);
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
});
