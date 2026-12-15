/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { KeypadGuidanceBar } from "@/components/input/KeypadGuidanceBar";
import { FocusNavigationProvider } from "@/hooks/useFocusNavigation";
import { resetInputModality, setInputModality } from "@/lib/input";
import { TOUR_ACTIVE_ATTRIBUTE } from "@/lib/tour/tourState";

/**
 * Integration coverage for the guidance bar — the keypad-first device's soft-key +
 * breadcrumb strip and its only modality-gated discoverability affordance.
 *
 * The PURE label policy lives in `@/lib/input/guidance` (unit-tested in isolation);
 * THIS suite proves the React adapter wires that policy onto the DOM imperatively:
 * visibility follows the same flag+modality gate as the highlight, the breadcrumb /
 * soft-key text mirror the resolved labels, the Menu slot shows/hides with a context
 * menu, the empty-scope fallback reads "Navigation", and the bar is a harmless no-op
 * outside a provider. The provider renders the bar itself, so most cases just drive
 * keys at the provider and read the bar back; only the no-provider case renders it
 * standalone.
 */

/** The contextual action text written into a soft-key slot (excludes the static `<kbd>` cap). */
const actionText = (slotTestId: string): string =>
  screen.getByTestId(slotTestId).querySelector(".keypad-guidance-action")?.textContent ?? "";

const bar = () => screen.getByTestId("keypad-guidance-bar");
const breadcrumb = () => screen.getByTestId("keypad-guidance-breadcrumb");

describe("KeypadGuidanceBar", () => {
  afterEach(() => resetInputModality());

  it("renders nothing and stays inert with no provider (null context)", () => {
    // No FocusNavigationContext → the bar must not render or throw (mirrors the
    // "useFocusItem with no provider is harmless" contract).
    expect(() => render(<KeypadGuidanceBar />)).not.toThrow();
    expect(screen.queryByTestId("keypad-guidance-bar")).toBeNull();
  });

  it("stays hidden in pointer modality (no recognized key yet)", () => {
    render(
      <FocusNavigationProvider enabled>
        <button>Home</button>
        <button>Settings</button>
      </FocusNavigationProvider>,
    );

    // Default modality is pointer → the bar is mounted but not shown.
    expect(bar()).toHaveAttribute("data-visible", "false");
  });

  it("stays hidden while the keypad flag is off even after a key", () => {
    render(
      <FocusNavigationProvider enabled={false}>
        <button>Home</button>
        <button>Settings</button>
      </FocusNavigationProvider>,
    );

    fireEvent.keyDown(document.body, { code: "ArrowDown" });
    expect(bar()).toHaveAttribute("data-visible", "false");
  });

  it("shows with the focused item's label and OK action after a nav key", () => {
    render(
      <FocusNavigationProvider enabled>
        <button>Home</button>
        <button>Settings</button>
      </FocusNavigationProvider>,
    );

    // ArrowDown flips modality to key-navigation and moves the ring onto Settings.
    fireEvent.keyDown(document.body, { code: "ArrowDown" });

    expect(bar()).toHaveAttribute("data-visible", "true");
    expect(breadcrumb()).toHaveTextContent("Settings");
    // A plain button → OK activates it; at the page root the left soft key is Back;
    // no context menu → the Menu slot is hidden.
    expect(actionText("keypad-guidance-center")).toBe("Press");
    // The left cap already reads "Back", so the word beside it is dropped rather than repeated —
    // on a 320 px screen "Back Back" pushed the row past the viewport and truncated the next word.
    expect(screen.getByTestId("keypad-guidance-left")).toHaveTextContent("Back");
    expect(actionText("keypad-guidance-left")).toBe("");
    expect(screen.getByTestId("keypad-guidance-right")).toHaveAttribute("hidden");
  });

  it("names the right soft key Menu where it opens the Quick menu, so the key is never a hidden action", () => {
    render(
      <FocusNavigationProvider enabled shortcuts={{ openQuickMenu: () => undefined }}>
        <button>Home</button>
        <button>Settings</button>
      </FocusNavigationProvider>,
    );

    fireEvent.keyDown(document.body, { code: "ArrowDown" });

    expect(screen.getByTestId("keypad-guidance-right")).not.toHaveAttribute("hidden");
    expect(screen.getByTestId("keypad-guidance-right")).toHaveTextContent("Menu");
  });

  it("offers no Menu inside an open dialog, where the right soft key does not open the Quick menu", () => {
    render(
      <FocusNavigationProvider enabled shortcuts={{ openQuickMenu: () => undefined }}>
        <div role="dialog" aria-label="Diagnostics">
          <button>Run health check</button>
          <button>Close</button>
        </div>
      </FocusNavigationProvider>,
    );

    fireEvent.keyDown(document.body, { code: "ArrowDown" });

    expect(screen.getByTestId("keypad-guidance-right")).toHaveAttribute("hidden");
  });

  it("shows a control's own verb on the OK key", () => {
    render(
      <FocusNavigationProvider enabled>
        <button>Home</button>
        <button data-key-nav-verb="Seek">Seek within the tune</button>
      </FocusNavigationProvider>,
    );

    fireEvent.keyDown(document.body, { code: "ArrowDown" });

    expect(actionText("keypad-guidance-center")).toBe("Seek");
  });

  it("names what OK does on a card whose only control is its header: collapse, not open", () => {
    render(
      <FocusNavigationProvider enabled>
        <button>Home</button>
        <section data-section-label="Spectrum">
          <button aria-expanded="true">Spectrum</button>
          <p>Available for sound played on this phone.</p>
        </section>
      </FocusNavigationProvider>,
    );

    fireEvent.keyDown(document.body, { code: "ArrowDown" });

    expect(breadcrumb()).toHaveTextContent("Spectrum");
    expect(actionText("keypad-guidance-center")).toBe("Collapse");
  });

  it("still names Open on a card with several controls, where OK goes into the card", () => {
    render(
      <FocusNavigationProvider enabled>
        <button>Home</button>
        <section data-section-label="Drives">
          <button aria-expanded="true">Drives</button>
          <button>Mount</button>
        </section>
      </FocusNavigationProvider>,
    );

    fireEvent.keyDown(document.body, { code: "ArrowDown" });

    expect(actionText("keypad-guidance-center")).toBe("Open");
  });

  it("names a control by its short guidance label, and keeps the OK word on the compact screen", () => {
    render(
      <FocusNavigationProvider enabled>
        <button>Home</button>
        <button aria-label="Connected to c64u, system healthy" data-guidance-label="c64u: healthy">
          c64u
        </button>
      </FocusNavigationProvider>,
    );
    fireEvent.keyDown(document.body, { code: "ArrowDown" });
    expect(breadcrumb()).toHaveTextContent("c64u: healthy");
    expect(actionText("keypad-guidance-center")).toBe("Press");

    document.documentElement.dataset.displayProfile = "compact";
    try {
      fireEvent.keyDown(document.body, { code: "ArrowUp" });
      fireEvent.keyDown(document.body, { code: "ArrowDown" });
      expect(actionText("keypad-guidance-center")).toBe("Press");
      expect(screen.getByTestId("keypad-guidance-center")).not.toHaveAttribute("hidden");
    } finally {
      delete document.documentElement.dataset.displayProfile;
    }
  });

  /*
   * The tour owns the keys while it runs, so this bar advertises actions that do not happen — and
   * on a 320 x 427 screen it is drawn over the tour's own caption, covering the title of the step
   * being explained. Seen on the Pixel 4 at that geometry.
   */
  it("keeps out of the way while the tour is running", () => {
    render(
      <FocusNavigationProvider enabled>
        <button>Home</button>
        <button>Settings</button>
      </FocusNavigationProvider>,
    );
    fireEvent.keyDown(document.body, { code: "ArrowDown" });
    expect(bar()).toHaveAttribute("data-visible", "true");

    document.documentElement.setAttribute(TOUR_ACTIVE_ATTRIBUTE, "true");
    try {
      fireEvent.keyDown(document.body, { code: "ArrowDown" });
      expect(bar()).toHaveAttribute("data-visible", "false");
    } finally {
      document.documentElement.removeAttribute(TOUR_ACTIVE_ATTRIBUTE);
    }

    fireEvent.keyDown(document.body, { code: "ArrowDown" });
    expect(bar()).toHaveAttribute("data-visible", "true");
  });

  it("keeps out of the way while search, which drives its own keys, is open", () => {
    render(
      <FocusNavigationProvider enabled>
        <button>Home</button>
        <button>Settings</button>
        <div role="dialog" aria-label="Search" data-key-nav-skip="true">
          <input aria-label="Search the app" />
        </div>
      </FocusNavigationProvider>,
    );

    fireEvent.keyDown(document.body, { code: "ArrowDown" });

    expect(bar()).toHaveAttribute("data-visible", "false");
  });

  it("names Close and Open while the search overlay has focus in its field", () => {
    render(
      <FocusNavigationProvider enabled>
        <button>Home</button>
        <div role="dialog" aria-label="Search" data-key-nav-skip="true" data-key-nav-search-overlay="true">
          <input data-testid="search-field" aria-label="Search the app" />
        </div>
      </FocusNavigationProvider>,
    );
    setInputModality("key-navigation");

    act(() => screen.getByTestId("search-field").focus());

    expect(bar()).toHaveAttribute("data-visible", "true");
    expect(breadcrumb()).toHaveTextContent("Search");
    expect(actionText("keypad-guidance-left")).toBe("Close");
    expect(actionText("keypad-guidance-center")).toBe("Open");
    expect(screen.getByTestId("keypad-guidance-right")).toHaveAttribute("hidden");
  });

  it("names Close and Menu, and no OK action, while a dialog that drives its own keys offers a menu", () => {
    render(
      <FocusNavigationProvider enabled>
        <button>Home</button>
        <div role="dialog" aria-labelledby="driving-title" data-key-nav-skip="" data-key-nav-soft-key-menu="">
          <h2 id="driving-title">Remote Input</h2>
          <button data-testid="driving-focus">Joystick</button>
        </div>
      </FocusNavigationProvider>,
    );
    setInputModality("key-navigation");

    act(() => screen.getByTestId("driving-focus").focus());

    expect(bar()).toHaveAttribute("data-visible", "true");
    expect(breadcrumb()).toHaveTextContent("Remote Input");
    expect(actionText("keypad-guidance-left")).toBe("Close");
    expect(screen.getByTestId("keypad-guidance-center")).toHaveAttribute("hidden");
    expect(screen.getByTestId("keypad-guidance-right")).not.toHaveAttribute("hidden");
  });

  it("names Menu, Return and Delete while a dialog that types with the keypad opens its menu on Back", () => {
    render(
      <FocusNavigationProvider enabled>
        <div role="dialog" aria-labelledby="typing-title" data-key-nav-skip="" data-key-nav-soft-key-menu="back">
          <h2 id="typing-title">Remote Input</h2>
          <button data-testid="typing-focus">Keys</button>
        </div>
      </FocusNavigationProvider>,
    );
    setInputModality("key-navigation");

    act(() => screen.getByTestId("typing-focus").focus());

    expect(bar()).toHaveAttribute("data-visible", "true");
    expect(actionText("keypad-guidance-left")).toBe("Menu");
    expect(actionText("keypad-guidance-center")).toBe("Return");
    expect(actionText("keypad-guidance-right")).toBe("Delete");
  });

  it("names Close and Select while that dialog's own menu has focus, though the dialog behind drives its keys", () => {
    render(
      <FocusNavigationProvider enabled>
        <div role="dialog" aria-label="Remote Input" data-key-nav-skip="" data-key-nav-soft-key-menu="softRight" />
        <div role="dialog" aria-labelledby="menu-title" data-key-nav-soft-key-menu-panel="">
          <h2 id="menu-title">Remote Input</h2>
          <button data-testid="menu-item">Keys</button>
        </div>
      </FocusNavigationProvider>,
    );
    setInputModality("key-navigation");

    act(() => screen.getByTestId("menu-item").focus());

    expect(bar()).toHaveAttribute("data-visible", "true");
    expect(breadcrumb()).toHaveTextContent("Remote Input");
    expect(actionText("keypad-guidance-left")).toBe("Close");
    expect(actionText("keypad-guidance-center")).toBe("Select");
    expect(screen.getByTestId("keypad-guidance-right")).toHaveAttribute("hidden");
  });

  it("names the selected entry of that menu, and on the compact screen shows the entry alone", () => {
    render(
      <FocusNavigationProvider enabled>
        <div role="dialog" aria-label="Remote Input" data-key-nav-skip="" data-key-nav-soft-key-menu="softRight" />
        <div role="dialog" aria-labelledby="entry-menu-title" data-key-nav-soft-key-menu-panel="">
          <h2 id="entry-menu-title">Remote Input</h2>
          <button data-testid="entry-keys">Keys</button>
          <button data-testid="entry-close">Close Remote Input</button>
        </div>
      </FocusNavigationProvider>,
    );
    setInputModality("key-navigation");

    act(() => screen.getByTestId("entry-keys").focus());
    expect(breadcrumb()).toHaveTextContent("Remote Input › Keys");

    document.documentElement.dataset.displayProfile = "compact";
    try {
      act(() => screen.getByTestId("entry-close").focus());
      expect(breadcrumb().textContent?.trim()).toBe("Close Remote Input");
    } finally {
      delete document.documentElement.dataset.displayProfile;
    }
  });

  it("drops 'Select' beside OK in that menu on the compact screen", () => {
    render(
      <FocusNavigationProvider enabled>
        <div role="dialog" aria-label="Remote Input" data-key-nav-skip="" data-key-nav-soft-key-menu="softRight" />
        <div role="dialog" aria-labelledby="compact-menu-title" data-key-nav-soft-key-menu-panel="">
          <h2 id="compact-menu-title">Remote Input</h2>
          <button data-testid="compact-close">Close Remote Input</button>
        </div>
      </FocusNavigationProvider>,
    );
    setInputModality("key-navigation");
    document.documentElement.dataset.displayProfile = "compact";
    try {
      act(() => screen.getByTestId("compact-close").focus());
      expect(actionText("keypad-guidance-center")).toBe("");
      expect(screen.getByTestId("keypad-guidance-center")).not.toHaveAttribute("hidden");
      expect(breadcrumb().textContent?.trim()).toBe("Close Remote Input");
    } finally {
      delete document.documentElement.dataset.displayProfile;
    }
  });

  it("keeps 'Select' beside OK on a page's select on the compact screen", () => {
    render(
      <FocusNavigationProvider enabled>
        <button>Home</button>
        <button role="combobox" aria-haspopup="listbox">
          Mode
        </button>
      </FocusNavigationProvider>,
    );
    document.documentElement.dataset.displayProfile = "compact";
    try {
      fireEvent.keyDown(document.body, { code: "ArrowDown" });
      expect(actionText("keypad-guidance-center")).toBe("Select");
    } finally {
      delete document.documentElement.dataset.displayProfile;
    }
  });

  it("names the Menu soft key while the keypad walks the controls of a dialog that offers a menu", () => {
    render(
      <FocusNavigationProvider enabled>
        <div role="dialog" aria-label="Remote Input" data-key-nav-soft-key-menu="softRight">
          <button data-testid="sheet-control">Joystick</button>
        </div>
      </FocusNavigationProvider>,
    );
    setInputModality("key-navigation");

    act(() => screen.getByTestId("sheet-control").focus());

    expect(bar()).toHaveAttribute("data-visible", "true");
    expect(screen.getByTestId("keypad-guidance-right")).not.toHaveAttribute("hidden");
  });

  it("falls back to 'Navigation' for a dialog that drives its own keys and has no title", () => {
    render(
      <FocusNavigationProvider enabled>
        <div role="dialog" data-key-nav-skip="" data-key-nav-soft-key-menu="">
          <button data-testid="untitled-focus">Fire</button>
        </div>
      </FocusNavigationProvider>,
    );
    setInputModality("key-navigation");

    act(() => screen.getByTestId("untitled-focus").focus());

    expect(bar()).toHaveAttribute("data-visible", "true");
    expect(breadcrumb()).toHaveTextContent("Navigation");
  });

  it("exposes the Menu soft key when the focused item has a context menu", () => {
    render(
      <FocusNavigationProvider enabled>
        <button>Home</button>
        <button aria-haspopup="menu">Actions</button>
      </FocusNavigationProvider>,
    );

    fireEvent.keyDown(document.body, { code: "ArrowDown" });

    expect(bar()).toHaveAttribute("data-visible", "true");
    expect(breadcrumb()).toHaveTextContent("Actions");
    // hasContextMenu(current) → the right slot is revealed. Its cap already reads "Menu", so the
    // action word beside it is dropped rather than repeating it.
    expect(screen.getByTestId("keypad-guidance-right")).not.toHaveAttribute("hidden");
    expect(screen.getByTestId("keypad-guidance-right")).toHaveTextContent("Menu");
    expect(actionText("keypad-guidance-right")).toBe("");
  });

  it("falls back to 'Navigation' when the visible ring item has no readable label", () => {
    // Two label-less (icon-only) buttons: the ring still moves and flips modality,
    // but the current item resolves to no accessible name and sits at the page root,
    // so the breadcrumb has no segments and the bar shows its generic fallback.
    render(
      <FocusNavigationProvider enabled>
        <button aria-hidden={false} />
        <button aria-hidden={false} />
      </FocusNavigationProvider>,
    );

    fireEvent.keyDown(document.body, { code: "ArrowDown" });

    expect(bar()).toHaveAttribute("data-visible", "true");
    expect(breadcrumb()).toHaveTextContent("Navigation");
  });
});
