/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FocusNavigationProvider } from "@/hooks/useFocusNavigation";
import { resetInputModality } from "@/lib/input";

const leftKey = () => screen.getByTestId("keypad-guidance-left");
const leftAction = () => leftKey().querySelector(".keypad-guidance-action")?.textContent ?? "";
const centerAction = () =>
  screen.getByTestId("keypad-guidance-center").querySelector(".keypad-guidance-action")?.textContent;

/** The cap already reads "Back", so the key bar drops the word when it would only repeat it. */
const leftWord = () => (leftKey().hasAttribute("data-unused") ? null : leftAction() || "Back");

const renderBar = (children: React.ReactNode) => {
  render(
    <FocusNavigationProvider enabled>
      <button>Home</button>
      {children}
    </FocusNavigationProvider>,
  );
  fireEvent.keyDown(document.body, { code: "ArrowDown" });
};

const addToCloseButton = (state = "open") => {
  const toast = document.createElement("li");
  toast.setAttribute("data-testid", "app-toast");
  toast.setAttribute("data-state", state);
  const close = document.createElement("button");
  close.setAttribute("data-testid", "app-toast-close");
  toast.append(close);
  document.body.append(toast);
  return toast;
};

const addOverlay = (backAction: string | null) => {
  const overlay = document.createElement("div");
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("data-test-overlay", "");
  if (backAction) overlay.setAttribute("data-back-action", backAction);
  const inside = document.createElement("button");
  inside.textContent = "Inside";
  overlay.append(inside);
  document.body.append(overlay);
  return { overlay, inside };
};

beforeEach(() => {
  window.history.replaceState({ idx: 1 }, "");
});

afterEach(() => {
  document.querySelectorAll("[data-test-overlay], [data-testid='app-toast']").forEach((node) => node.remove());
  window.history.replaceState(null, "");
  resetInputModality();
});

describe("the key bar's left word follows data-back-action", () => {
  it("says Cancel while focus is inside an element that declares data-back-action cancel", async () => {
    renderBar(
      <div data-back-action="cancel">
        <button>Stop capture</button>
      </div>,
    );

    act(() => screen.getByRole("button", { name: "Stop capture" }).focus());

    await waitFor(() => expect(leftWord()).toBe("Cancel"));
  });

  it("says Cancel for the topmost open overlay that declares it while focus is on the page", async () => {
    renderBar(null);
    expect(leftWord()).toBe("Back");

    addOverlay("cancel");

    await waitFor(() => expect(leftWord()).toBe("Cancel"));
  });

  it("follows the topmost overlay, not one beneath it, when the topmost declares nothing", async () => {
    renderBar(null);
    addOverlay("cancel");
    addOverlay(null);

    await waitFor(() => expect(leftWord()).toBe("Close"));
  });

  it("lets the nearest declaration around the focused element win over the overlay's", async () => {
    renderBar(null);
    const { overlay, inside } = addOverlay("back");
    const nested = document.createElement("div");
    nested.setAttribute("data-back-action", "done");
    nested.append(inside);
    overlay.append(nested);

    act(() => inside.focus());

    await waitFor(() => expect(leftWord()).toBe("Done"));
  });

  it("leaves the left key unused and wordless where an overlay vetoes Back", async () => {
    renderBar(null);
    const { inside } = addOverlay("none");

    act(() => inside.focus());

    await waitFor(() => expect(leftKey()).toHaveAttribute("data-unused"));
    expect(leftAction()).toBe("");
    expect(leftWord()).toBeNull();
  });

  it("gives the key its word back once the veto is gone", async () => {
    renderBar(null);
    const { overlay, inside } = addOverlay("none");
    act(() => inside.focus());
    await waitFor(() => expect(leftKey()).toHaveAttribute("data-unused"));

    overlay.setAttribute("data-back-action", "back");

    await waitFor(() => expect(leftKey()).not.toHaveAttribute("data-unused"));
    expect(leftWord()).toBe("Back");
  });
});

describe("the key bar's left word while a notification is open", () => {
  it("says Close while a notification with a close button is open, and Back again once it is gone", async () => {
    renderBar(null);
    expect(leftWord()).toBe("Back");

    const toast = addToCloseButton();
    await waitFor(() => expect(leftWord()).toBe("Close"));

    toast.remove();
    await waitFor(() => expect(leftWord()).toBe("Back"));
  });

  it("stops saying Close when the notification starts closing", async () => {
    renderBar(null);
    const toast = addToCloseButton();
    await waitFor(() => expect(leftWord()).toBe("Close"));

    toast.setAttribute("data-state", "closed");

    await waitFor(() => expect(leftWord()).toBe("Back"));
  });

  it("says Close, not Done, while a page field is focused, because Back closes the notification first", async () => {
    renderBar(<input aria-label="Filter" />);
    act(() => screen.getByLabelText("Filter").focus());
    await waitFor(() => expect(leftWord()).toBe("Done"));

    addToCloseButton();

    await waitFor(() => expect(leftWord()).toBe("Close"));
  });

  it("says Cancel, not Close for the notification, while an overlay is open, because Back reaches the overlay", async () => {
    renderBar(null);
    const { inside } = addOverlay("cancel");
    act(() => inside.focus());

    addToCloseButton();

    await waitFor(() => expect(leftWord()).toBe("Cancel"));
  });

  it("ignores a notification without a close button, which Back cannot close", async () => {
    renderBar(null);
    const toast = document.createElement("li");
    toast.setAttribute("data-testid", "app-toast");
    toast.setAttribute("data-state", "open");
    document.body.append(toast);
    act(() => screen.getByRole("button", { name: "Home" }).focus());

    await waitFor(() => expect(leftWord()).toBe("Back"));
  });
});

describe("the key bar's left word in a field frame inside a dialog", () => {
  it("says Done on the left and center keys while the frame's input is being edited, because Back returns to the frame", async () => {
    renderBar(
      <div role="dialog" aria-label="New disk">
        <div data-field-frame="" tabIndex={-1}>
          <input aria-label="Tracks" />
        </div>
      </div>,
    );

    act(() => screen.getByLabelText("Tracks").focus());

    await waitFor(() => expect(leftWord()).toBe("Done"));
    expect(centerAction()).toBe("Done");
  });

  it("says Close while the frame itself is selected, because Back then closes the dialog", async () => {
    renderBar(
      <div role="dialog" aria-label="New disk">
        <div data-field-frame="" tabIndex={-1} aria-label="Tracks frame">
          <input aria-label="Tracks" />
        </div>
      </div>,
    );

    act(() => screen.getByLabelText("Tracks frame").focus());

    await waitFor(() => expect(leftWord()).toBe("Close"));
  });
});

describe("the key bar's left word on the first route", () => {
  it("leaves the left key unused where there is no previous route and the app does not leave", async () => {
    window.history.replaceState({ idx: 0 }, "");
    renderBar(null);

    await waitFor(() => expect(leftKey()).toHaveAttribute("data-unused"));
    expect(leftWord()).toBeNull();
  });

  it("says Back at the top of a page that has a previous route", async () => {
    renderBar(null);

    await waitFor(() => expect(leftWord()).toBe("Back"));
    expect(leftKey()).not.toHaveAttribute("data-unused");
  });
});
