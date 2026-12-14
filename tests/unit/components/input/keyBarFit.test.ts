/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { fitKeyPictures } from "@/components/input/keyBarFit";

const PICTURE_PX = { row: 40, key: 25, none: 0 } as const;
const CHAR_PX = 8;
const WIDEST = { left: "Close", center: "Open menu", right: "Delete" };

/**
 * A key bar whose words get the room left after the pictures: the bar's width is shared equally by
 * the visible keys.
 */
const fakeBar = (barWidth: number | (() => number), words: { left: string; center: string; right: string | null }) => {
  const barPx = () => (typeof barWidth === "number" ? barWidth : barWidth());
  const root = document.createElement("div");
  root.style.fontSize = "16px";
  Object.defineProperty(root, "clientWidth", { get: barPx });
  for (const side of ["left", "center", "right"] as const) {
    const key = document.createElement("span");
    key.className = "keypad-guidance-key";
    key.dataset.soft = side;
    const action = document.createElement("span");
    action.className = "keypad-guidance-action";
    const word = side === "right" ? words.right : words[side];
    key.hidden = word === null;
    action.textContent = word ?? "";
    const shown = () => root.querySelectorAll(".keypad-guidance-key:not([hidden])").length;
    const picture = () => PICTURE_PX[(root.getAttribute("data-picture") ?? "row") as keyof typeof PICTURE_PX];
    action.getBoundingClientRect = () => new DOMRect(0, 0, Math.floor(barPx() / shown()) - picture(), 20);
    key.appendChild(action);
    root.appendChild(key);
  }
  document.body.appendChild(root);
  return root;
};

/** The width the text of a key's word needs, which jsdom does not lay out. */
const textWidthOf = (range: Range) => (range.startContainer.textContent ?? "").length * CHAR_PX;

beforeAll(() => {
  Range.prototype.getBoundingClientRect = function (this: Range) {
    return new DOMRect(0, 0, textWidthOf(this), 20);
  };
});

const words = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>(".keypad-guidance-key")).map((key) =>
    key.hidden ? null : key.textContent,
  );

describe("fitting the key pictures beside the key bar's words", () => {
  it("draws the whole key row when even the widest words fit beside it", () => {
    const root = fakeBar(400, { left: "Back", center: "Open", right: "Menu" });

    expect(fitKeyPictures(root, WIDEST)).toBe("row");
  });

  it("keeps the single key for short words when the widest words need it, so the picture does not change as the user moves", () => {
    const root = fakeBar(300, { left: "Back", center: "Open", right: null });

    expect(fitKeyPictures(root, WIDEST)).toBe("key");
    expect(root.getAttribute("data-picture")).toBe("key");
  });

  it("drops the picture rather than cut a word that does not fit beside even the single key", () => {
    const root = fakeBar(240, { left: "Close", center: "Open menu", right: "Delete" });

    expect(fitKeyPictures(root, WIDEST)).toBe("none");
    expect(root.getAttribute("data-picture")).toBe("none");
  });

  it("puts the words and the hidden right key back after sizing the bar for the widest words", () => {
    const root = fakeBar(300, { left: "Back", center: "Open", right: null });

    fitKeyPictures(root, WIDEST);

    expect(words(root)).toEqual(["Back", "Open", null]);
  });

  it("sizes the bar again when its width changes", () => {
    let width = 300;
    const root = fakeBar(() => width, { left: "Back", center: "Open", right: "Menu" });
    expect(fitKeyPictures(root, WIDEST)).toBe("key");

    width = 400;

    expect(fitKeyPictures(root, WIDEST)).toBe("row");
  });

  it("counts a word that overflows by a fraction of a pixel as cut, because the browser draws it with an ellipsis", () => {
    const root = fakeBar(300, { left: "Back", center: "Open", right: "Menu" });
    const back = root.querySelector<HTMLElement>('[data-soft="left"] .keypad-guidance-action')!;
    back.getBoundingClientRect = () => new DOMRect(0, 0, 4 * CHAR_PX - 0.06, 20);

    fitKeyPictures(root, { left: "Back", center: "Open", right: "Menu" });

    expect(root.getAttribute("data-picture")).toBe("none");
  });

  it("keeps a word whose width differs from its box only by floating-point noise, as measured on the keypad phone", () => {
    const root = fakeBar(300, { left: "Back", center: "Open", right: null });
    const open = root.querySelector<HTMLElement>('[data-soft="center"] .keypad-guidance-action')!;
    open.getBoundingClientRect = () => new DOMRect(0, 0, 4 * CHAR_PX - 0.00001, 20);
    const back = root.querySelector<HTMLElement>('[data-soft="left"] .keypad-guidance-action')!;
    back.getBoundingClientRect = () => new DOMRect(0, 0, 4 * CHAR_PX, 20);

    fitKeyPictures(root, { left: "Back", center: "Open", right: "Menu" });

    expect(root.getAttribute("data-picture")).not.toBe("none");
  });
});
