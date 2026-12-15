/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/navigation/navigateBack", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/navigation/navigateBack")>()),
  backLeavesApp: () => true,
}));

import { FocusNavigationProvider } from "@/hooks/useFocusNavigation";

const leftWord = (bar: HTMLElement) =>
  bar.querySelector('[data-soft="left"] .keypad-guidance-action, [data-key="left"] .keypad-guidance-action')
    ?.textContent ?? null;

const renderBarOnFirstPage = () => {
  const view = render(
    <FocusNavigationProvider enabled>
      <button>Home</button>
    </FocusNavigationProvider>,
  );
  const bar = view.getByTestId("keypad-guidance-bar");
  fireEvent.keyDown(document.body, { code: "ArrowDown" });
  return bar;
};

afterEach(() => {
  document.querySelectorAll("[data-test-overlay]").forEach((overlay) => overlay.remove());
});

describe("the key bar's Back word on the first page", () => {
  it("says Leave app where Back sends the app to the background", () => {
    expect(leftWord(renderBarOnFirstPage())).toBe("Leave app");
  });

  it("says Close while an overlay that closes on Back itself is open, such as the Quick menu", async () => {
    const bar = renderBarOnFirstPage();
    const overlay = document.createElement("div");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("data-test-overlay", "");
    const item = document.createElement("button");
    item.textContent = "Quick menu item";
    overlay.append(item);
    document.body.append(overlay);

    item.focus();

    await waitFor(() => expect(leftWord(bar)).toBe("Close"));
  });
});
