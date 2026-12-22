/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { gradeRoomOutput, ROOM_MAX_BURSTS, roomVerdict } from "../../../tools/hil/merge_gate.mjs";

describe("the room check before the audible stages", () => {
  it("counts the ladder tones and not the other sounds the probe lists", () => {
    expect(gradeRoomOutput("ROOM            2 ladder tones, 1 other sounds at or above -60 dBFS, 9 below it")).toBe(2);
  });

  it("does not take the clarity report's burst count for the room's", () => {
    expect(() => gradeRoomOutput("bursts read     81  sequence errors 0\nVERDICT         clean")).toThrow(
      /could not tell how many tones/,
    );
  });

  it("refuses to guess when the probe printed no room line", () => {
    expect(() => gradeRoomOutput("Traceback (most recent call last):\n  OSError: no such device")).toThrow(
      /could not tell how many tones/,
    );
  });

  it("accepts up to three tones", () => {
    expect(roomVerdict(0)).toBeNull();
    expect(roomVerdict(ROOM_MAX_BURSTS)).toBeNull();
  });

  it("names a loudspeaker on the Ultimate and a phone still playing when a ladder is heard with both phones idle", () => {
    const verdict = roomVerdict(ROOM_MAX_BURSTS + 1);
    expect(verdict).toMatch(/loudspeaker wired to the Ultimate/);
    expect(verdict).toMatch(/a phone still playing/);
    expect(verdict).toMatch(/heard 4 of the probe's tones/);
  });
});
