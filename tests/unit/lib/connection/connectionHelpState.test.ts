/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const addLog = vi.fn();
vi.mock("@/lib/logging", () => ({ addLog: (...args: unknown[]) => addLog(...args) }));

import {
  getConnectionHelpState,
  recordDiscoveryResult,
  recordStreamStopped,
  resetConnectionHelpStateForTests,
  subscribeConnectionHelpState,
} from "@/lib/connection/connectionHelpState";

describe("recordDiscoveryResult", () => {
  beforeEach(() => {
    addLog.mockReset();
    resetConnectionHelpStateForTests();
  });

  it("logs the count of a search as a setup journey step, and a repeated count only once", () => {
    recordDiscoveryResult(0);
    recordDiscoveryResult(0);
    recordDiscoveryResult(2);

    expect(addLog.mock.calls).toEqual([
      ["info", "Connection setup", { step: "discovery", count: 0 }],
      ["info", "Connection setup", { step: "discovery", count: 2 }],
    ]);
    expect(getConnectionHelpState().discovery).toEqual({ ran: true, count: 2 });
  });
});

describe("recordStreamStopped", () => {
  beforeEach(() => resetConnectionHelpStateForTests());

  it("keeps the two streams apart and reads as stopped while either has stopped", () => {
    recordStreamStopped("video", true);
    expect(getConnectionHelpState().streamStopped).toBe(true);

    recordStreamStopped("audio", true);
    recordStreamStopped("video", false);
    expect(getConnectionHelpState().streamStopped).toBe(true);

    recordStreamStopped("audio", false);
    expect(getConnectionHelpState().streamStopped).toBe(false);
  });

  it("does not notify listeners when nothing changed", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeConnectionHelpState(listener);
    recordStreamStopped("video", false);
    recordStreamStopped("video", true);
    recordStreamStopped("video", true);
    unsubscribe();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
