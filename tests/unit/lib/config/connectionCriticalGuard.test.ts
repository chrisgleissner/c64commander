/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import {
  answerGuard,
  confirmConnectionCriticalWrite,
  getPendingGuard,
  resetGuardForTests,
  subscribeGuard,
} from "@/lib/config/connectionCriticalGuard";

const CRITICAL = ["Network Settings", "Web Remote Control Service", "Disabled"] as const;

describe("confirmConnectionCriticalWrite", () => {
  afterEach(() => resetGuardForTests());

  it("resolves true when the user confirms in the open dialog", async () => {
    subscribeGuard(() => undefined);
    const answer = confirmConnectionCriticalWrite(...CRITICAL);
    expect(getPendingGuard()).toMatchObject({ item: "Web Remote Control Service", level: "strong" });
    answerGuard(true);
    await expect(answer).resolves.toBe(true);
  });

  it("answers the open request with false when the dialog goes away, so the write does not wait forever", async () => {
    const unsubscribe = subscribeGuard(() => undefined);
    const answer = confirmConnectionCriticalWrite(...CRITICAL);

    unsubscribe();

    await expect(answer).resolves.toBe(false);
    expect(getPendingGuard()).toBeNull();
  });
});
