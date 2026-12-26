/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * The picture code of the video stream over Wi-Fi, see docs/c64/c64u-stream-spec.md.
 *
 * A picture is coded as one piece, so a decoder starts afresh with every picture and always yields 272 lines.
 * `WifiPictureDecoder.kt` is the same decoder for the native receive path.
 */

import { VIC_BYTES_PER_FRAME, VIC_FRAME_WIDTH, VIC_PAL_HEIGHT } from "./vicDecode";

const TABLE_SIZE = 4096;
/** Pictures are decoded with a border of colour 0 above, to the left and to the right. */
const STRIDE = VIC_FRAME_WIDTH + 2;

const rotate = (value: number, by: number): number => ((value << by) | (value >> (12 - by))) & (TABLE_SIZE - 1);

/** The value of an unused entry, from the colour above, the colour to the left and the bits decoded so far. */
const startValue = (above: number, left: number, node: number): number => {
  const bit = Math.clz32(node) - 28;
  const aboveAgrees = (16 | above) >> (bit + 1) === node;
  const leftAgrees = (16 | left) >> (bit + 1) === node;
  const aboveBit = (above >> bit) & 1;
  const leftBit = (left >> bit) & 1;
  if (aboveAgrees && leftAgrees && aboveBit !== leftBit) return aboveBit ? 300 : 212;
  if (aboveAgrees) return aboveBit ? 480 : 32;
  if (leftAgrees) return leftBit ? 480 : 32;
  return 256;
};

export class WifiPictureDecoder {
  private readonly first = new Uint16Array(TABLE_SIZE);
  private readonly second = new Uint16Array(TABLE_SIZE);
  private readonly firstAddress = new Uint16Array(TABLE_SIZE);
  private readonly secondAddress = new Uint16Array(TABLE_SIZE);
  private readonly start = new Uint16Array(TABLE_SIZE);
  private readonly picture = new Uint8Array(STRIDE * (VIC_PAL_HEIGHT + 1));

  constructor() {
    for (let context = 0; context < TABLE_SIZE; context++) {
      this.firstAddress[context] = context ^ rotate(context, 1) ^ rotate(context, 9);
      this.secondAddress[context] = context ^ rotate(context, 3) ^ rotate(context, 11);
      const node = context & 15;
      if (node > 0) this.start[context] = startValue(context >> 8, (context >> 4) & 15, node);
    }
  }

  /** Decodes the code of a complete picture into the 4 bit frame layout of the Ethernet stream. */
  decode(code: Uint8Array): Uint8Array {
    const { first, second, firstAddress, secondAddress, start, picture } = this;
    const end = code.length;
    first.fill(256);
    second.fill(256);
    let at = 3;
    let range = 0xffffff;
    let value = ((code[0] ?? 0) << 16) | ((code[1] ?? 0) << 8) | (code[2] ?? 0);
    const frame = new Uint8Array(VIC_BYTES_PER_FRAME);
    let out = 0;
    for (let y = 1; y <= VIC_PAL_HEIGHT; y++) {
      let position = y * STRIDE + 1;
      let left = 0;
      for (let x = 0; x < VIC_FRAME_WIDTH; x++, position++) {
        const above = picture[position - STRIDE];
        const near = left | (above << 4);
        const a = firstAddress[near | (picture[position - STRIDE - 1] << 8)];
        const b = secondAddress[near | (picture[position - STRIDE + 1] << 8)];
        const startAt = (above << 8) | (left << 4);
        let node = 1;
        while (node < 16) {
          const ai = a ^ node;
          const bi = b ^ node;
          let p = first[ai];
          let q = second[bi];
          if (p === 256) p = start[startAt | node];
          if (q === 256) q = start[startAt | node];
          const bound = (range >>> 9) * ((p + q) >> 1);
          if (value < bound) {
            range = bound;
            node = (node << 1) | 1;
            if (p !== 511) p += (511 - p) >> 3 || 1;
            if (q !== 511) q += (511 - q) >> 3 || 1;
          } else {
            value -= bound;
            range -= bound;
            node <<= 1;
            if (p !== 1) p -= p >> 3 || 1;
            if (q !== 1) q -= q >> 3 || 1;
          }
          first[ai] = p;
          second[bi] = q;
          while (range < 0x10000) {
            value = (value << 8) | (at < end ? code[at] : 0);
            at++;
            range <<= 8;
          }
        }
        left = node & 15;
        picture[position] = left;
        if (x & 1) frame[out++] |= left << 4;
        else frame[out] = left;
      }
    }
    return frame;
  }
}
