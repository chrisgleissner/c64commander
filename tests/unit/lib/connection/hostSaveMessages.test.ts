/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { describeHostSaveFailure } from "@/lib/connection/hostSaveMessages";

describe("describeHostSaveFailure", () => {
  it.each([
    [{ status: "no-answer", host: "192.0.2.9" }, "Nothing answered at 192.0.2.9."],
    [
      { status: "refused", host: "192.0.2.9" },
      "192.0.2.9 refused the connection. If that is your C64, remote control is probably off.",
    ],
    [{ status: "busy", host: "192.0.2.9" }, "The C64 at 192.0.2.9 is busy. Try again in a moment."],
    [{ status: "not-a-c64", host: "192.0.2.9" }, "Something answered at 192.0.2.9, but it is not a C64."],
  ] as const)("says what happened for %j", (outcome, words) => {
    expect(describeHostSaveFailure(outcome)).toBe(words);
  });

  it("says nothing for an address that was saved or whose check was canceled", () => {
    expect(
      describeHostSaveFailure({ status: "saved", host: "192.0.2.9", deviceId: "d", switchRequired: false }),
    ).toBeNull();
    expect(describeHostSaveFailure({ status: "cancelled", host: "192.0.2.9" })).toBeNull();
  });
});
