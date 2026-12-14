/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/variant/keyLabels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/variant/keyLabels")>()),
  usesSoftKeyLayout: () => true,
}));

const { fitKeyPictures } = vi.hoisted(() => ({ fitKeyPictures: vi.fn(() => "row") }));
vi.mock("@/components/input/keyBarFit", () => ({ fitKeyPictures }));

import { FocusNavigationProvider } from "@/hooks/useFocusNavigation";

const renderBar = () =>
  render(
    <FocusNavigationProvider enabled>
      <button>Home</button>
    </FocusNavigationProvider>,
  );

const keyPosition = (bar: HTMLElement, slot: string) =>
  bar.querySelector(`[data-soft="${slot}"] [data-key-position]`)?.getAttribute("data-key-position") ?? null;

describe("guidance bar in the keypad edition", () => {
  it("is laid out as a soft-key row: the left key's action at the left edge, OK's in the middle, the right key's at the right edge", () => {
    const { getByTestId } = renderBar();
    expect(getByTestId("keypad-guidance-bar")).toHaveAttribute("data-layout", "soft-keys");
  });

  it("shows which physical key each action belongs to with a picture of the key row, not a key name", () => {
    const bar = renderBar().getByTestId("keypad-guidance-bar");
    expect(["left", "center", "right"].map((slot) => keyPosition(bar, slot))).toEqual(["left", "center", "right"]);
    const capText = Array.from(bar.querySelectorAll('[data-soft="left"], [data-soft="center"], [data-soft="right"]'))
      .map((slot) => slot.querySelector(".keypad-guidance-cap")?.textContent ?? "")
      .join("");
    expect(capText).toBe("");
  });

  it("keeps the action word even when it is the word the key cap used to say", () => {
    window.history.replaceState({ idx: 1 }, "");
    try {
      const bar = renderBar().getByTestId("keypad-guidance-bar");
      fireEvent.keyDown(document.body, { code: "ArrowDown" });

      expect(bar).toHaveAttribute("data-visible", "true");
      expect(bar.querySelector('[data-soft="left"] .keypad-guidance-action')?.textContent).toBe("Back");
    } finally {
      window.history.replaceState(null, "");
    }
  });

  it("fits the key pictures again once they have loaded, because the bar first measured its words beside an empty placeholder", async () => {
    const bar = renderBar().getByTestId("keypad-guidance-bar");
    fireEvent.keyDown(document.body, { code: "ArrowDown" });
    const fitsBeforeLoad = fitKeyPictures.mock.calls.length;

    await waitFor(() => expect(bar.querySelector('svg[data-part="key"]')).not.toBeNull());

    await waitFor(() => expect(fitKeyPictures.mock.calls.length).toBeGreaterThan(fitsBeforeLoad));
    expect(fitKeyPictures).toHaveBeenLastCalledWith(bar, expect.objectContaining({ center: "Open menu" }));
  });
});
