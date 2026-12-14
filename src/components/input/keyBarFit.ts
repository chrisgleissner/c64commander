/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * How much of the keypad the bar draws beside each word, largest first. The word says what a key
 * does and the picture only which key, so the picture gives way before any word is cut.
 */
export const KEY_PICTURE_LEVELS = ["row", "key", "none"] as const;

export type KeyPictureLevel = (typeof KEY_PICTURE_LEVELS)[number];

export interface WidestWords {
  readonly left: string;
  readonly center: string;
  readonly right: string;
}

const SIDES = ["left", "center", "right"] as const;

/**
 * The browser cuts a word that overflows by any fraction of a pixel, which whole-pixel `scrollWidth`
 * and `clientWidth` cannot show: "Back" measured 38.39 px in a 38.33 px box, both read 38, and the
 * bar showed "Ba...". A range gives the text's exact width. Layout works in 1/64 px units, so a
 * difference below one unit is floating-point noise: the keypad phone measured "Open" at 32.885422 px
 * in a 32.885418 px box and drew it whole.
 */
const LAYOUT_NOISE_PX = 0.01;

const textWidth = (element: HTMLElement) => {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect().width;
};

const keyAt = (root: HTMLElement, side: string) =>
  root.querySelector<HTMLElement>(`.keypad-guidance-key[data-soft="${side}"]`);
const actionIn = (key: HTMLElement | null) => key?.querySelector<HTMLElement>(".keypad-guidance-action") ?? null;

const wordsFit = (root: HTMLElement) =>
  SIDES.every((side) => {
    const key = keyAt(root, side);
    const action = actionIn(key);
    return !key || key.hidden || !action || textWidth(action) - action.getBoundingClientRect().width < LAYOUT_NOISE_PX;
  });

const setLevel = (root: HTMLElement, level: KeyPictureLevel) => {
  if (root.getAttribute("data-picture") !== level) root.setAttribute("data-picture", level);
};

/** The largest picture with which the widest words fit, found once per bar width and text size. */
const steadyLevels = new WeakMap<HTMLElement, { readonly size: string; readonly level: KeyPictureLevel }>();

const steadyLevel = (root: HTMLElement, widest: WidestWords): KeyPictureLevel => {
  const size = `${root.clientWidth}:${getComputedStyle(root).fontSize}`;
  const known = steadyLevels.get(root);
  if (known?.size === size) return known.level;
  const saved = SIDES.map((side) => {
    const key = keyAt(root, side);
    return { key, action: actionIn(key), hidden: key?.hidden ?? true, text: actionIn(key)?.textContent ?? "" };
  });
  saved.forEach(({ key, action }, index) => {
    if (!key || !action) return;
    key.hidden = false;
    action.textContent = widest[SIDES[index]];
  });
  let level: KeyPictureLevel = "key";
  for (const candidate of ["row", "key"] as const) {
    setLevel(root, candidate);
    if (wordsFit(root)) {
      level = candidate;
      break;
    }
  }
  saved.forEach(({ key, action, hidden, text }) => {
    if (!key || !action) return;
    key.hidden = hidden;
    action.textContent = text;
  });
  steadyLevels.set(root, { size, level });
  return level;
};

/**
 * Sets the picture the bar draws and returns it. The bar keeps one picture while the user moves
 * around, the largest the widest words leave room for, and goes smaller only for words that would
 * otherwise be cut.
 */
export const fitKeyPictures = (root: HTMLElement, widest: WidestWords): KeyPictureLevel => {
  const levels = KEY_PICTURE_LEVELS.slice(KEY_PICTURE_LEVELS.indexOf(steadyLevel(root, widest)));
  for (const level of levels) {
    setLevel(root, level);
    if (wordsFit(root)) return level;
  }
  return "none";
};
