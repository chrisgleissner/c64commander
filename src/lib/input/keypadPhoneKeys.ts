/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

export type PhoneKeyId =
  | "softLeft"
  | "softRight"
  | "up"
  | "down"
  | "left"
  | "right"
  | "ok"
  | "call"
  | "end"
  | "f1"
  | "commodore"
  | "f3"
  | "1"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | "star"
  | "0"
  | "hash";

/** A corner's horizontal and vertical radius; one number rounds it evenly. */
type Corner = number | readonly [horizontal: number, vertical: number];
type Corners = readonly [topLeft: Corner, topRight: Corner, bottomRight: Corner, bottomLeft: Corner];

const radii = (corner: Corner) => (typeof corner === "number" ? [corner, corner] : corner);

const roundedRect = (x: number, y: number, width: number, height: number, corners: Corners) => {
  const [[tlx, tly], [trx, try_], [brx, bry], [blx, bly]] = corners.map(radii);
  return (
    `M${x + tlx} ${y}H${x + width - trx}A${trx} ${try_} 0 0 1 ${x + width} ${y + try_}V${y + height - bry}` +
    `A${brx} ${bry} 0 0 1 ${x + width - brx} ${y + height}H${x + blx}A${blx} ${bly} 0 0 1 ${x} ${y + height - bly}` +
    `V${y + tly}A${tlx} ${tly} 0 0 1 ${x + tlx} ${y}Z`
  );
};

type Point = readonly [x: number, y: number];

const round1 = (value: number) => Math.round(value * 100) / 100;

/** A polygon whose corners are rounded by `radius`, each corner a quadratic curve through the vertex. */
const roundedPolygon = (points: readonly Point[], radius: number) => {
  const toward = ([x, y]: Point, [tx, ty]: Point): Point => {
    const length = Math.hypot(tx - x, ty - y);
    const step = Math.min(radius, length / 2) / length;
    return [round1(x + (tx - x) * step), round1(y + (ty - y) * step)];
  };
  return (
    points
      .map((vertex, index) => {
        const before = toward(vertex, points[(index + points.length - 1) % points.length]);
        const after = toward(vertex, points[(index + 1) % points.length]);
        return `${index === 0 ? "M" : "L"}${before[0]} ${before[1]}Q${vertex[0]} ${vertex[1]} ${after[0]} ${after[1]}`;
      })
      .join("") + "Z"
  );
};

const SMALL = 2.5;
const ROUND: Corners = [SMALL, SMALL, SMALL, SMALL];
const COLUMNS = [5.5, 52, 100] as const;
const COLUMN_WIDTH = 40;
const ROWS = [113, 145, 177.5, 210] as const;
const ROW_HEIGHT = 26;
const DIGIT_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "star", "0", "hash"] as const;

const digitCorners = (key: (typeof DIGIT_KEYS)[number]): Corners => {
  if (key === "star") return [SMALL, SMALL, SMALL, [22, 16]];
  if (key === "hash") return [SMALL, SMALL, [22, 16], SMALL];
  return ROUND;
};

export interface KeyBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const box = (x: number, y: number, width: number, height: number): KeyBox => ({ x, y, width, height });

/** The rectangular keys, measured off a photo of the keypad phone, one unit to ten photo pixels. */
export const PHONE_KEY_BOXES = {
  softLeft: box(5.5, 19, 35.5, 24),
  softRight: box(104, 19, 36, 24),
  ok: box(63, 36.5, 19.5, 19.5),
  call: box(5.5, 49.5, 35.5, 23.5),
  end: box(104, 49.5, 36, 23.5),
  f1: box(5.5, 79.5, 40, 26.5),
  commodore: box(52.5, 81, 40.5, 22),
  f3: box(100, 79.5, 40, 26.5),
  ...(Object.fromEntries(
    DIGIT_KEYS.map((key, index) => [
      key,
      box(COLUMNS[index % 3], ROWS[Math.floor(index / 3)], COLUMN_WIDTH, ROW_HEIGHT),
    ]),
  ) as Record<(typeof DIGIT_KEYS)[number], KeyBox>),
} satisfies Partial<Record<PhoneKeyId, KeyBox>>;

type BoxedKey = keyof typeof PHONE_KEY_BOXES;

const BOX_CORNERS: Readonly<Record<BoxedKey, Corners>> = {
  softLeft: [[15, 13], SMALL, SMALL, SMALL],
  softRight: [SMALL, [15, 13], SMALL, SMALL],
  ok: [5, 5, 5, 5],
  call: ROUND,
  end: ROUND,
  f1: ROUND,
  commodore: ROUND,
  f3: ROUND,
  ...(Object.fromEntries(DIGIT_KEYS.map((key) => [key, digitCorners(key)])) as Record<
    (typeof DIGIT_KEYS)[number],
    Corners
  >),
};

const boxPath = (key: BoxedKey) => {
  const { x, y, width, height } = PHONE_KEY_BOXES[key];
  return roundedRect(x, y, width, height, BOX_CORNERS[key]);
};

/**
 * Key outlines of the keypad phone. The soft keys round their outer top corner, and `*` and `#`
 * their outer bottom corner, as the real keys do; the arrow keys taper toward OK.
 */
export const PHONE_KEY_PATHS: Readonly<Record<PhoneKeyId, string>> = {
  ...(Object.fromEntries(Object.keys(PHONE_KEY_BOXES).map((key) => [key, boxPath(key as BoxedKey)])) as Record<
    BoxedKey,
    string
  >),
  up: roundedPolygon(
    [
      [57.5, 21.5],
      [88, 21.5],
      [84, 33],
      [61.5, 33],
    ],
    4,
  ),
  left: roundedPolygon(
    [
      [46.5, 31.5],
      [59, 36],
      [59, 57],
      [46.5, 61],
    ],
    4.5,
  ),
  right: roundedPolygon(
    [
      [86, 36],
      [99, 31.5],
      [99, 61],
      [86, 57],
    ],
    4.5,
  ),
  down: roundedPolygon(
    [
      [62, 60],
      [84, 60],
      [87.5, 72],
      [58, 72],
    ],
    4,
  ),
};
