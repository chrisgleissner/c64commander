/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Start of PSID tunes whose start code runs on from below $A000 into the memory under the BASIC ROM.
 *
 * libsidplayfp chooses the memory setting from the start address alone. Below $A000 it switches the BASIC ROM on, so
 * the processor leaves the tune at $A000 and executes the ROM. `MUSICIANS/B/Blues_Muz/Gallefoss_Glenn/Summer_Song.sid`
 * of HVSC 86, which starts at $9FFF, stays silent. VICE plays it.
 */
const BASIC_ROM = 0xa000;
const IO_AREA = 0xd000;
const ENDS_CODE = new Set([0x00, 0x40, 0x4c, 0x60, 0x6c]); // BRK, RTI, JMP, RTS, JMP ()

function instructionLength(opcode: number): number {
  if (opcode === 0x20) return 3;
  if (opcode === 0x00 || opcode === 0x40 || opcode === 0x60) return 1;
  const column = opcode & 0x1f;
  if (column === 0x02) return opcode >= 0x80 ? 2 : 1;
  if ([0x08, 0x0a, 0x12, 0x18, 0x1a].includes(column)) return 1;
  return column < 0x08 || column === 0x09 || column === 0x0b || (column >= 0x10 && column < 0x18) ? 2 : 3;
}

/**
 * The bytes to load into the engine. For a tune as described above, a jump to its start is added behind it and becomes
 * the start address, so that the engine leaves the BASIC ROM off. Every other file is returned as it is.
 */
export function withReachableStart(sid: Uint8Array): Uint8Array {
  if (sid.length < 0x7c || String.fromCharCode(...sid.subarray(0, 4)) !== "PSID") return sid;
  const word = (at: number): number => (sid[at] << 8) | sid[at + 1];
  let data = word(6);
  let load = word(8);
  if (load === 0) {
    load = sid[data] | (sid[data + 1] << 8);
    data += 2;
  }
  const start = word(10) || load;
  const end = load + sid.length - data;
  if (start < load || start >= BASIC_ROM || end <= BASIC_ROM || end + 3 > IO_AREA) return sid;

  let at = start;
  while (at < BASIC_ROM) {
    const opcode = sid[data + at - load];
    const next = at + instructionLength(opcode);
    if (ENDS_CODE.has(opcode) && next <= BASIC_ROM) return sid;
    at = next;
  }
  const result = new Uint8Array(sid.length + 3);
  result.set(sid);
  result.set([0x4c, start & 0xff, start >> 8], sid.length);
  result.set([end >> 8, end & 0xff], 10);
  return result;
}
