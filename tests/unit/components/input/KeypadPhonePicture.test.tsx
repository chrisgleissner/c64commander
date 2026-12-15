/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { KeypadPhonePicture } from "@/components/input/KeypadPhonePicture";
import { PHONE_KEY_BOXES } from "@/lib/input/keypadPhoneKeys";

const singleKey = (key: "softLeft" | "softRight" | "ok") =>
  render(<KeypadPhonePicture highlight={[key]} part="key" />).container.querySelector("svg")!;

const viewBox = (svg: SVGSVGElement) => svg.getAttribute("viewBox")!.split(" ").map(Number);

describe("the picture of a single key in the key bar", () => {
  it("draws a soft key's printed line about three quarters of the key wide and thick, as on the phone", () => {
    const box = PHONE_KEY_BOXES.softLeft;
    const line = singleKey("softLeft").querySelector('[data-mark="line"]')!;
    const [x, y, width, height] = ["x", "y", "width", "height"].map((name) => Number(line.getAttribute(name)));

    expect(width / box.width).toBeGreaterThanOrEqual(0.7);
    expect(width / box.width).toBeLessThanOrEqual(0.8);
    expect(height / box.height).toBeCloseTo(0.12, 1);
    expect(x + width / 2).toBeCloseTo(box.x + box.width / 2);
    expect(y + height / 2).toBeCloseTo(box.y + box.height / 2);
  });

  it("keeps a clear margin at both ends of the line, so the key does not look cut in two", () => {
    for (const key of ["softLeft", "softRight"] as const) {
      const box = PHONE_KEY_BOXES[key];
      const line = singleKey(key).querySelector('[data-mark="line"]')!;
      const x = Number(line.getAttribute("x"));
      const width = Number(line.getAttribute("width"));

      expect(x - box.x).toBeGreaterThanOrEqual(box.width * 0.1);
      expect(box.x + box.width - (x + width)).toBeGreaterThanOrEqual(box.width * 0.1);
    }
  });

  it("prints the line on both soft keys and nothing on OK, as on the phone", () => {
    expect(singleKey("softRight").querySelector('[data-mark="line"]')).not.toBeNull();
    expect(singleKey("ok").querySelector("[data-mark]")).toBeNull();
  });

  it("gives the key a thin edge below it, inside the picture, and no glossy shading", () => {
    const svg = singleKey("ok");
    const [, top, , height] = viewBox(svg);
    const box = PHONE_KEY_BOXES.ok;

    expect(svg.querySelector('[data-depth="edge"]')).not.toBeNull();
    expect(svg.querySelector("linearGradient, radialGradient")).toBeNull();
    expect(top + height).toBeGreaterThan(box.y + box.height + 1);
  });
});
