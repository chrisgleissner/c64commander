/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { Page } from "@playwright/test";

const CLOCK_MARK = "main-thread-delay-clock";
const TASK_EVENT = "ThreadControllerImpl::RunTask";
const TRACE_CATEGORIES = ["toplevel", "blink.user_timing"];

/** The fields read from a Chromium trace event. `ts`, `dur` and `tdur` are microseconds; `tdur` is thread CPU time. */
export type ChromiumTraceEvent = {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  ts: number;
  dur?: number;
  tdur?: number;
  args?: { data?: { startTime?: number } };
};

/** An interval in the page's own `performance.now()` milliseconds. */
export type PageInterval = { startMs: number; endMs: number };

/**
 * The part of each interval that the page itself caused, in milliseconds. Time inside a main-thread task counts as the
 * CPU time the task used, so time spent waiting for a processor that other processes occupy is left out. Time
 * between tasks counts in full, so a timer that the app sets too long still shows. A task for which Chromium recorded
 * no CPU time counts in full too.
 */
export const pageCausedDelaysMs = (events: readonly ChromiumTraceEvent[], intervals: readonly PageInterval[]) => {
  const clock = events.find((event) => event.name === CLOCK_MARK);
  const clockMs = clock?.args?.data?.startTime;
  if (!clock || clockMs === undefined) throw new Error(`Trace has no ${CLOCK_MARK} mark`);

  const tasks = events
    .filter((e) => e.name === TASK_EVENT && e.ph === "X" && e.pid === clock.pid && e.tid === clock.tid)
    .map(({ ts, dur = 0, tdur = dur }) => ({
      startUs: ts,
      endUs: ts + dur,
      waitingShare: dur > 0 ? Math.max(0, 1 - tdur / dur) : 0,
    }))
    .sort((a, b) => a.startUs - b.startUs || b.endUs - a.endUs);
  if (tasks.length === 0) throw new Error("Trace has no main-thread tasks");
  if (!events.some((e) => e.name === TASK_EVENT && e.tdur !== undefined)) {
    throw new Error("Trace has no main-thread task with a CPU time");
  }

  let coveredUntilUs = -Infinity;
  const outermostTasks = tasks.filter((task) => {
    if (task.startUs < coveredUntilUs) return false;
    coveredUntilUs = task.endUs;
    return true;
  });

  return intervals.map(({ startMs, endMs }) => {
    const startUs = clock.ts + (startMs - clockMs) * 1000;
    const endUs = clock.ts + (endMs - clockMs) * 1000;
    const waitingUs = outermostTasks.reduce((total, task) => {
      const overlapUs = Math.min(endUs, task.endUs) - Math.max(startUs, task.startUs);
      return overlapUs > 0 ? total + overlapUs * task.waitingShare : total;
    }, 0);
    return (endUs - startUs - waitingUs) / 1000;
  });
};

/** Records the main thread of `page` while `action` runs. Chromium only. */
export const recordMainThread = async (page: Page, action: () => Promise<void>): Promise<ChromiumTraceEvent[]> => {
  const browser = page.context().browser();
  if (!browser) throw new Error("Recording the main thread needs a page that belongs to a launched browser");
  await browser.startTracing(page, { categories: TRACE_CATEGORIES });
  let trace: Buffer;
  try {
    await page.evaluate((name) => performance.mark(name), CLOCK_MARK);
    await action();
  } finally {
    trace = await browser.stopTracing();
  }
  return (JSON.parse(trace.toString("utf8")) as { traceEvents: ChromiumTraceEvent[] }).traceEvents;
};
