/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { PHONE_KEY_BOXES, PHONE_KEY_PATHS, type PhoneKeyId } from "@/lib/input/keypadPhoneKeys";
import { cn } from "@/lib/utils";

export const ORIGIN_X = 4;
export const ORIGIN_Y = 17;
export const SPAN_X = 137;
export const SPAN_Y = 223;
const WHOLE_PHONE = `${ORIGIN_X} ${ORIGIN_Y} ${SPAN_X} ${SPAN_Y}`;
/** The soft keys and the arrow keys: the part of the keypad the key bar talks about. */
const TOP_KEYS = "4 17 137 58";
const TOP_KEY_IDS: readonly PhoneKeyId[] = [
  "softLeft",
  "up",
  "softRight",
  "left",
  "ok",
  "right",
  "call",
  "end",
  "down",
];

const KEY_MARGIN = 1;
/** How far the key's darker edge shows below it: a flat hint that the picture is a key, not a box. */
const KEY_DEPTH = 1.2;
/**
 * The soft keys carry a printed bar, measured on a photo of the phone at 75 to 77% of the key's width
 * and 12% of its height. Its rounded ends stay clear of the key's edges, so the key reads as one key.
 */
const LINE_WIDTH_SHARE = 0.76;
const LINE_HEIGHT_SHARE = 0.12;
const KEYS_WITH_LINE: ReadonlySet<PhoneKeyId> = new Set(["softLeft", "softRight"]);

const boxOf = (key: PhoneKeyId | undefined) => {
  const box = key && key in PHONE_KEY_BOXES ? PHONE_KEY_BOXES[key as keyof typeof PHONE_KEY_BOXES] : null;
  if (!box) throw new Error(`No outline box for the key ${String(key)}`);
  return box;
};

const singleKeyViewBox = (key: PhoneKeyId | undefined) => {
  const box = boxOf(key);
  return `${box.x - KEY_MARGIN} ${box.y - KEY_MARGIN} ${box.width + 2 * KEY_MARGIN} ${box.height + 2 * KEY_MARGIN + KEY_DEPTH}`;
};

/** One key with a thin darker edge below it and what is printed on it. */
const SingleKey = ({ keyId }: { keyId: PhoneKeyId }) => {
  const box = boxOf(keyId);
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  const lineWidth = box.width * LINE_WIDTH_SHARE;
  const lineHeight = box.height * LINE_HEIGHT_SHARE;
  return (
    <>
      <path d={PHONE_KEY_PATHS[keyId]} transform={`translate(0 ${KEY_DEPTH})`} data-depth="edge" />
      <path d={PHONE_KEY_PATHS[keyId]} data-key={keyId} data-filled="true" />
      {KEYS_WITH_LINE.has(keyId) ? (
        <rect
          x={centerX - lineWidth / 2}
          y={centerY - lineHeight / 2}
          width={lineWidth}
          height={lineHeight}
          rx={lineHeight / 2}
          data-mark="line"
        />
      ) : null}
    </>
  );
};

interface KeypadPhonePictureProps {
  readonly highlight: readonly PhoneKeyId[];
  /** `key` draws only the first highlighted key, which must be one of the rectangular keys. */
  readonly part?: "whole" | "top" | "key";
  readonly className?: string;
}

export const KeypadPhonePicture = ({ highlight, part = "whole", className }: KeypadPhonePictureProps) => {
  const keys = part === "top" ? TOP_KEY_IDS : (Object.keys(PHONE_KEY_PATHS) as PhoneKeyId[]);
  return (
    <svg
      viewBox={part === "key" ? singleKeyViewBox(highlight[0]) : part === "top" ? TOP_KEYS : WHOLE_PHONE}
      className={cn("keypad-phone-picture", className)}
      data-part={part}
      aria-hidden="true"
      focusable="false"
    >
      {part === "key" ? (
        <SingleKey keyId={highlight[0]} />
      ) : (
        keys.map((key) => (
          <path key={key} d={PHONE_KEY_PATHS[key]} data-key={key} data-filled={highlight.includes(key)} />
        ))
      )}
    </svg>
  );
};
