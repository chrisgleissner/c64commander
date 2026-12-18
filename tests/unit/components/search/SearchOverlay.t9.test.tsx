/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

import { T9FieldListener } from "@/components/input/T9FieldListener";
import { FocusNavigationProvider } from "@/hooks/useFocusNavigation";
import { resetHardwareKeypadUseForTests } from "@/lib/input/hardwareKeypadInputMethod";
import { SEARCH_OVERLAY_ATTR } from "@/lib/input/guidance";

vi.mock("@/hooks/useFeatureFlags", () => ({
  useFeatureFlags: () => ({ flags: { keypad_input_enabled: true } }),
  useFeatureFlag: () => ({ value: true }),
  useFeatureFlagValue: () => true,
}));
vi.mock("@/lib/input/t9Defaults", () => ({ isDefaultT9InputEnabled: () => true }));

const renderPageBehindOverlay = () =>
  render(
    <MemoryRouter>
      <FocusNavigationProvider enabled>
        <T9FieldListener />
        <button type="button" data-testid="page-stop">
          Page stop
        </button>
        <div role="dialog" aria-modal="true" {...{ [SEARCH_OVERLAY_ATTR]: "true" }}>
          <input type="search" data-testid="search-input" />
        </div>
      </FocusNavigationProvider>
    </MemoryRouter>,
  );

describe("a digit claimed for the search overlay with the keypad's T9 input", () => {
  afterEach(() => {
    cleanup();
    resetHardwareKeypadUseForTests();
  });

  it("gives the first letter of the key to the field, not the raw digit, when focus was on the page", () => {
    renderPageBehindOverlay();
    const pageStop = screen.getByTestId("page-stop");
    pageStop.focus();

    const notCancelled = fireEvent.keyDown(pageStop, { key: "2", code: "Digit2", keyCode: 50 });

    const field = screen.getByTestId("search-input") as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("a");
    expect(notCancelled).toBe(false);
  });

  it("cycles to the next letter on a second press of the same key", () => {
    renderPageBehindOverlay();
    const pageStop = screen.getByTestId("page-stop");
    pageStop.focus();
    fireEvent.keyDown(pageStop, { key: "2", code: "Digit2", keyCode: 50 });

    const field = screen.getByTestId("search-input") as HTMLInputElement;
    fireEvent.keyDown(field, { key: "2", code: "Digit2", keyCode: 50 });

    expect(field.value).toBe("b");
  });
});
