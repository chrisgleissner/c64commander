/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, describe, expect, it } from "vitest";
import { SEARCH_OVERLAY_ATTR } from "@/lib/input/guidance";
import { focusRingElement } from "@/lib/input/ringDom";

const mountSearchOverlay = () => {
  const overlay = document.createElement("div");
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute(SEARCH_OVERLAY_ATTR, "true");
  const field = document.createElement("input");
  overlay.appendChild(field);
  document.body.appendChild(overlay);
  field.focus();
  return field;
};

const mountPageStop = () => {
  const stop = document.createElement("button");
  document.body.appendChild(stop);
  return stop;
};

afterEach(() => {
  document.body.replaceChildren();
});

describe("focusRingElement with the search overlay open", () => {
  it("does not take focus from the overlay's field for a stop on the page beneath", () => {
    const field = mountSearchOverlay();
    const stop = mountPageStop();

    focusRingElement(stop);

    expect(document.activeElement).toBe(field);
  });

  it("still focuses a stop when no search overlay is open", () => {
    const stop = mountPageStop();

    focusRingElement(stop);

    expect(document.activeElement).toBe(stop);
  });
});
