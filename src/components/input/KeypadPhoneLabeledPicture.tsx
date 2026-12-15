/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Phone, Power } from "lucide-react";
import type { ReactNode } from "react";
import { KeypadPhonePicture, ORIGIN_X, ORIGIN_Y, SPAN_X, SPAN_Y } from "@/components/input/KeypadPhonePicture";
import { PHONE_KEY_BOXES } from "@/lib/input/keypadPhoneKeys";
import { cn } from "@/lib/utils";

type LabeledKey = keyof typeof PHONE_KEY_BOXES;

const DIGIT_LETTERS: ReadonlyArray<readonly [LabeledKey, string, string]> = [
  ["1", "1", "./@"],
  ["2", "2", "abc"],
  ["3", "3", "def"],
  ["4", "4", "ghi"],
  ["5", "5", "jkl"],
  ["6", "6", "mno"],
  ["7", "7", "pqrs"],
  ["8", "8", "tuv"],
  ["9", "9", "wxyz"],
  ["star", "*", "+"],
  ["0", "0", "␣"],
  ["hash", "#", "Abc"],
];

const digitLabel = (digit: string, letters: string) => (
  <>
    <span className="text-base font-semibold leading-none">{digit}</span>
    <span className="text-sm leading-none">{letters}</span>
  </>
);

/** What is printed on each key, so the picture can be matched to the keys in front of the reader. */
const KEY_LABELS: Readonly<Partial<Record<LabeledKey, ReactNode>>> = {
  softLeft: <span className="keypad-phone-dash" />,
  softRight: <span className="keypad-phone-dash" />,
  call: <Phone className="keypad-phone-icon h-4 w-4" />,
  end: (
    <span className="flex flex-col items-center">
      <Phone className="keypad-phone-icon h-4 w-4 rotate-[135deg]" />
      <Power className="h-3 w-3 opacity-70" />
    </span>
  ),
  f1: <span className="text-sm font-semibold">F1</span>,
  commodore: <span className="text-base font-bold text-white">C=</span>,
  f3: <span className="text-sm font-semibold">F3</span>,
  ...Object.fromEntries(DIGIT_LETTERS.map(([key, digit, letters]) => [key, digitLabel(digit, letters)])),
};

const percent = (value: number) => `${(value * 100).toFixed(2)}%`;

/** The whole keypad with each key's printing on it, for the help. Its labels are page text, not SVG. */
export const KeypadPhoneLabeledPicture = ({ className }: { className?: string }) => (
  <div className={cn("keypad-phone-labeled relative", className)} data-testid="keypad-phone-labeled" aria-hidden="true">
    <KeypadPhonePicture highlight={[]} className="absolute inset-0 h-full w-full" />
    {(Object.entries(KEY_LABELS) as Array<[LabeledKey, ReactNode]>).map(([key, label]) => {
      const { x, y, width, height } = PHONE_KEY_BOXES[key];
      return (
        <span
          key={key}
          data-key-label={key}
          className="absolute flex items-center justify-center gap-1"
          style={{
            left: percent((x - ORIGIN_X) / SPAN_X),
            top: percent((y - ORIGIN_Y) / SPAN_Y),
            width: percent(width / SPAN_X),
            height: percent(height / SPAN_Y),
          }}
        >
          {label}
        </span>
      );
    })}
  </div>
);
