/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, test } from "vitest";
import { withReachableStart } from "@/lib/playback/sidRenderer/reachableStart";

/** A PSID file with a load address of its own in the header. */
function psid(load: number, start: number, code: number[], size: number): Uint8Array {
  const file = new Uint8Array(0x7c + size);
  file.set(new TextEncoder().encode("PSID"));
  file.set([0, 2, 0, 0x7c, load >> 8, load & 0xff, start >> 8, start & 0xff], 4);
  file.set(code, 0x7c + start - load);
  return file;
}

describe("withReachableStart", () => {
  test("adds a jump when the start code runs on into $A000", () => {
    const sid = psid(0x9fff, 0x9fff, [0xaa, 0x4c, 0x16, 0xa9], 0x167c);
    const cured = withReachableStart(sid);
    expect([...cured.subarray(10, 12)]).toEqual([0xb6, 0x7b]);
    expect([...cured.subarray(-3)]).toEqual([0x4c, 0xff, 0x9f]);
    expect(cured.subarray(12, -3)).toEqual(sid.subarray(12));
  });

  test("treats a jump whose operand crosses $A000 the same way", () => {
    expect(withReachableStart(psid(0x9ffe, 0x9ffe, [0x4c, 0x00, 0xb0], 0x1000)).length).toBe(0x7c + 0x1003);
  });

  test("follows instructions of every length", () => {
    // Every operand is $60, the opcode of RTS: a wrong length would end the walk before $A000.
    const code = [0x20, 0x60, 0x60, 0xa2, 0x60, 0xad, 0x60, 0x60, 0x91, 0x60, 0x09, 0x60, 0x0b, 0x60, 0x08, 0x02, 0xea];
    const start = 0xa000 - code.length;
    expect(withReachableStart(psid(start, start, code, 0x1000)).length).toBe(0x7c + 0x1003);
    for (const end of [0x00, 0x40, 0x60]) {
      const sid = psid(start, start, [...code.slice(0, -1), end], 0x1000);
      expect(withReachableStart(sid)).toBe(sid);
    }
  });

  test("reads the load address from the data, and starts there when the header names no start", () => {
    const sid = psid(0, 0, [0xff, 0x9f, 0xaa], 0x1002);
    const cured = withReachableStart(sid);
    expect([...cured.subarray(10, 12)]).toEqual([0xaf, 0xff]);
    expect([...cured.subarray(-3)]).toEqual([0x4c, 0xff, 0x9f]);
  });

  test("returns every other file as it is", () => {
    const leavesBefore = psid(0x9ffa, 0x9ffa, [0xa9, 0x00, 0x4c, 0x00, 0xb0], 0x1000);
    const startsAbove = psid(0xa000, 0xa000, [0xaa], 0x1000);
    const endsBelow = psid(0x9000, 0x9000, [0xaa], 0x1000);
    const reachesIo = psid(0x9fff, 0x9fff, [0xaa], 0x3000);
    const rsid = psid(0x9fff, 0x9fff, [0xaa], 0x1000);
    rsid[0] = 0x52;
    for (const sid of [leavesBefore, startsAbove, endsBelow, reachesIo, rsid, new Uint8Array(10)]) {
      expect(withReachableStart(sid)).toBe(sid);
    }
  });
});
