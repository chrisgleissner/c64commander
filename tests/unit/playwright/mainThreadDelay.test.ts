/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { pageCausedDelaysMs, type ChromiumTraceEvent } from "../../../playwright/mainThreadDelay";

const MAIN = { pid: 7, tid: 7 };
const CLOCK_TS_US = 5_000_000;
const CLOCK_MS = 1000;

const clock: ChromiumTraceEvent = {
  ...MAIN,
  name: "main-thread-delay-clock",
  ph: "I",
  ts: CLOCK_TS_US,
  args: { data: { startTime: CLOCK_MS } },
};

const task = (startMs: number, wallMs: number, cpuMs: number, thread = MAIN): ChromiumTraceEvent => ({
  ...thread,
  name: "ThreadControllerImpl::RunTask",
  ph: "X",
  ts: CLOCK_TS_US + (startMs - CLOCK_MS) * 1000,
  dur: wallMs * 1000,
  tdur: cpuMs * 1000,
});

const press = { startMs: 1100, endMs: 1130 };

describe("pageCausedDelaysMs", () => {
  it("leaves out the time a task waited for a processor", () => {
    const [delay] = pageCausedDelaysMs([clock, task(1100, 30, 10)], [press]);
    expect(delay).toBeCloseTo(10);
  });

  it("counts all of a task that had the processor throughout", () => {
    const [delay] = pageCausedDelaysMs([clock, task(1100, 30, 30)], [press]);
    expect(delay).toBeCloseTo(30);
  });

  it("counts time in which the main thread was idle, such as a timer the app set", () => {
    const [delay] = pageCausedDelaysMs([clock, task(1100, 4, 2), task(1126, 4, 2)], [press]);
    expect(delay).toBeCloseTo(26);
  });

  it("counts only the part of a task inside the interval", () => {
    const [delay] = pageCausedDelaysMs([clock, task(1080, 40, 20), task(1120, 40, 40)], [press]);
    expect(delay).toBeCloseTo(20);
  });

  it("does not subtract a nested task a second time", () => {
    const [delay] = pageCausedDelaysMs([clock, task(1100, 30, 10), task(1105, 10, 2)], [press]);
    expect(delay).toBeCloseTo(10);
  });

  it("ignores tasks of other threads", () => {
    const events = [clock, task(1100, 30, 30), task(1100, 30, 1, { pid: 7, tid: 9 })];
    expect(pageCausedDelaysMs(events, [press])[0]).toBeCloseTo(30);
  });

  it("counts all of a task for which the trace has no CPU time", () => {
    const events = [clock, { ...task(1100, 20, 0), tdur: undefined }, task(1120, 10, 5)];
    expect(pageCausedDelaysMs(events, [press])[0]).toBeCloseTo(25);
  });

  it("rejects a trace that cannot be graded", () => {
    expect(() => pageCausedDelaysMs([task(1100, 30, 10)], [press])).toThrow("no main-thread-delay-clock mark");
    expect(() => pageCausedDelaysMs([clock], [press])).toThrow("no main-thread tasks");
    expect(() => pageCausedDelaysMs([clock, { ...task(1100, 30, 10), tdur: undefined }], [press])).toThrow(
      "no main-thread task with a CPU time",
    );
  });
});
