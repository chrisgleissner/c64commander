/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { SEARCH_OVERLAY_ATTR } from "@/lib/input/guidance";
import {
  claimKeyForSearchOverlay,
  isOutsideSearchOverlay,
  returnFocusToSearchOverlay,
} from "@/lib/input/searchOverlayOwnership";
import { requestSearchClose, subscribeSearchClose } from "@/lib/search/overlayState";

const mountPageButton = () => {
  const button = document.createElement("button");
  document.body.appendChild(button);
  return button;
};

const mountOverlay = () => {
  const overlay = document.createElement("div");
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute(SEARCH_OVERLAY_ATTR, "true");
  const field = document.createElement("input");
  overlay.appendChild(field);
  document.body.appendChild(overlay);
  return { overlay, field };
};

const keyDownOn = (target: HTMLElement, key: string, modifiers: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
  Object.defineProperty(event, "target", { value: target });
  return event;
};

afterEach(() => {
  document.body.replaceChildren();
});

describe("search overlay ownership", () => {
  it("treats the page as outside only while the overlay is open", () => {
    const page = mountPageButton();
    expect(isOutsideSearchOverlay(page)).toBe(false);

    const { field } = mountOverlay();

    expect(isOutsideSearchOverlay(page)).toBe(true);
    expect(isOutsideSearchOverlay(field)).toBe(false);
    expect(isOutsideSearchOverlay(null)).toBe(true);
  });

  const mountDialog = (zIndex: string, role = "alertdialog") => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", role);
    dialog.style.zIndex = zIndex;
    dialog.style.position = "fixed";
    dialog.tabIndex = -1;
    const button = document.createElement("button");
    dialog.appendChild(button);
    document.body.appendChild(dialog);
    return button;
  };

  it("does not treat a dialog that opened above the overlay as the page beneath it", () => {
    const { overlay } = mountOverlay();
    overlay.style.zIndex = "70";
    overlay.style.position = "fixed";
    const confirm = mountDialog("210");
    confirm.focus();

    expect(isOutsideSearchOverlay(confirm)).toBe(false);
    const event = keyDownOn(confirm, "ArrowDown");
    expect(claimKeyForSearchOverlay(event, false)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(confirm);
  });

  it("lets a dialog that sets no stacking level but comes later in the document keep its keys", () => {
    mountOverlay();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "alertdialog");
    const button = document.createElement("button");
    dialog.appendChild(button);
    document.body.appendChild(dialog);

    expect(isOutsideSearchOverlay(button)).toBe(false);
  });

  it("still treats a dialog that lies below the overlay as the page beneath it", () => {
    const { overlay } = mountOverlay();
    overlay.style.zIndex = "70";
    overlay.style.position = "fixed";
    const beneath = mountDialog("50", "dialog");

    expect(isOutsideSearchOverlay(beneath)).toBe(true);
  });

  it("returns focus to the overlay's field", () => {
    const page = mountPageButton();
    const { field } = mountOverlay();
    page.focus();

    expect(returnFocusToSearchOverlay()).toBe(field);

    expect(document.activeElement).toBe(field);
  });

  it("reports that it could not return focus when there is no overlay", () => {
    expect(returnFocusToSearchOverlay()).toBeNull();
  });

  it("takes a direction key aimed at the page, brings focus back to the field and stops the key", () => {
    const page = mountPageButton();
    const { field } = mountOverlay();
    page.focus();
    const event = keyDownOn(page, "ArrowDown");
    const stop = vi.spyOn(event, "stopPropagation");

    expect(claimKeyForSearchOverlay(event, false)).toBe(true);

    expect(event.defaultPrevented).toBe(true);
    expect(stop).toHaveBeenCalled();
    expect(document.activeElement).toBe(field);
  });

  it("moves focus to the field for a typed character and leaves the key's default action so the browser types it", () => {
    const page = mountPageButton();
    const { field } = mountOverlay();
    page.focus();
    const event = keyDownOn(page, "x");

    expect(claimKeyForSearchOverlay(event, false)).toBe(true);

    expect(document.activeElement).toBe(field);
    expect(event.defaultPrevented).toBe(false);
  });

  it("moves focus to the field for Backspace and leaves its default action so the field deletes a character", () => {
    const page = mountPageButton();
    const { field } = mountOverlay();
    page.focus();
    const event = keyDownOn(page, "Backspace");

    expect(claimKeyForSearchOverlay(event, false)).toBe(true);

    expect(document.activeElement).toBe(field);
    expect(event.defaultPrevented).toBe(false);
  });

  it("sends Backspace to the field as a key, so a T9 field clears, and stops the original", () => {
    const page = mountPageButton();
    const { field } = mountOverlay();
    const seen: string[] = [];
    field.addEventListener("keydown", (forwarded) => {
      seen.push(forwarded.key);
      forwarded.preventDefault();
    });
    page.focus();
    const event = keyDownOn(page, "Backspace");

    claimKeyForSearchOverlay(event, false);

    expect(seen).toEqual(["Backspace"]);
    expect(event.defaultPrevented).toBe(true);
  });

  it("leaves a browser shortcut its default action while keeping it from the page", () => {
    const page = mountPageButton();
    mountOverlay();
    const reload = keyDownOn(page, "r", { ctrlKey: true });
    const functionKey = keyDownOn(page, "F5");
    const stop = vi.spyOn(reload, "stopPropagation");

    expect(claimKeyForSearchOverlay(reload, false)).toBe(true);
    expect(claimKeyForSearchOverlay(functionKey, false)).toBe(true);

    expect(reload.defaultPrevented).toBe(false);
    expect(functionKey.defaultPrevented).toBe(false);
    expect(stop).toHaveBeenCalled();
  });

  it("leaves the keys of an input method and a dead accent their default action", () => {
    const page = mountPageButton();
    const { field } = mountOverlay();
    page.focus();
    const events = ["Process", "Unidentified", "Dead"].map((key) => keyDownOn(page, key));

    for (const event of events) expect(claimKeyForSearchOverlay(event, false)).toBe(true);

    expect(events.map((event) => event.defaultPrevented)).toEqual([false, false, false]);
    expect(document.activeElement).toBe(field);
  });

  it("sends a typed character to the field as a key, and stops the original when the field's listeners took it", () => {
    const page = mountPageButton();
    const { field } = mountOverlay();
    const seen: string[] = [];
    field.addEventListener("keydown", (forwarded) => {
      seen.push(`${forwarded.key}:${forwarded.code}`);
      forwarded.preventDefault();
    });
    page.focus();
    const event = new KeyboardEvent("keydown", { key: "2", code: "Digit2", bubbles: true, cancelable: true });
    Object.defineProperty(event, "target", { value: page });

    claimKeyForSearchOverlay(event, false);

    expect(seen).toEqual(["2:Digit2"]);
    expect(event.defaultPrevented).toBe(true);
  });

  it("stops Enter so it cannot press the button it was aimed at", () => {
    const page = mountPageButton();
    mountOverlay();
    const event = keyDownOn(page, "Enter");

    claimKeyForSearchOverlay(event, false);

    expect(event.defaultPrevented).toBe(true);
  });

  it("closes the overlay on a Back key aimed at the page instead of leaving the page", () => {
    const page = mountPageButton();
    mountOverlay();
    const closed = vi.fn();
    const unsubscribe = subscribeSearchClose(closed);
    const event = keyDownOn(page, "Escape");

    expect(claimKeyForSearchOverlay(event, true)).toBe(true);

    expect(closed).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    unsubscribe();
    requestSearchClose();
  });

  it("sends the keypad's clear key to the field as a key, so a T9 field clears, and stops the original", () => {
    const page = mountPageButton();
    const { field } = mountOverlay();
    const seen: string[] = [];
    field.addEventListener("keydown", (forwarded) => {
      seen.push(`${forwarded.key}:${forwarded.code}`);
      forwarded.preventDefault();
    });
    page.focus();
    const event = new KeyboardEvent("keydown", {
      key: "SoftRight",
      code: "SoftRight",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "target", { value: page });

    claimKeyForSearchOverlay(event, false, "softRight");

    expect(seen).toEqual(["SoftRight:SoftRight"]);
    expect(event.defaultPrevented).toBe(true);
  });

  describe("while a dialog stands above the overlay", () => {
    const openOverlayBelowAQuestion = () => {
      const { overlay, field } = mountOverlay();
      overlay.style.zIndex = "70";
      overlay.style.position = "fixed";
      const confirm = mountDialog("210");
      return { field, confirm };
    };

    it("keeps Back from closing the search when the key is aimed at the page behind both", () => {
      openOverlayBelowAQuestion();
      const closed = vi.fn();
      const unsubscribe = subscribeSearchClose(closed);
      const event = keyDownOn(document.body, "Escape");

      expect(claimKeyForSearchOverlay(event, true)).toBe(false);

      expect(closed).not.toHaveBeenCalled();
      unsubscribe();
    });

    it("stops a direction key aimed at the search field and moves focus to the dialog above", () => {
      const { field, confirm } = openOverlayBelowAQuestion();
      field.focus();
      const event = keyDownOn(field, "ArrowDown");
      const stop = vi.spyOn(event, "stopPropagation");

      expect(claimKeyForSearchOverlay(event, false)).toBe(true);

      expect(stop).toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(confirm.closest('[role="alertdialog"]'));
    });

    it("stops a digit aimed at the page so it cannot reach a global shortcut", () => {
      const page = mountPageButton();
      openOverlayBelowAQuestion();
      const event = keyDownOn(page, "3");
      const stop = vi.spyOn(event, "stopPropagation");

      expect(claimKeyForSearchOverlay(event, false)).toBe(true);

      expect(stop).toHaveBeenCalled();
    });

    it("moves focus to the topmost of three stacked dialogs, not the first one in the document", () => {
      const { overlay, field } = mountOverlay();
      overlay.style.zIndex = "70";
      overlay.style.position = "fixed";
      const lower = mountDialog("210");
      const topmost = mountDialog("260");
      const middle = mountDialog("230");
      field.focus();
      const event = keyDownOn(field, "ArrowDown");

      expect(claimKeyForSearchOverlay(event, false)).toBe(true);

      expect(document.activeElement).toBe(topmost.closest('[role="alertdialog"]'));
      expect(document.activeElement).not.toBe(lower.closest('[role="alertdialog"]'));
      expect(document.activeElement).not.toBe(middle.closest('[role="alertdialog"]'));
    });

    it("ignores a dialog that is closing when it decides who owns the keys", () => {
      const page = mountPageButton();
      const { overlay } = mountOverlay();
      overlay.style.zIndex = "70";
      overlay.style.position = "fixed";
      const closing = mountDialog("210").closest('[role="alertdialog"]')!;
      closing.setAttribute("data-state", "closed");

      expect(isOutsideSearchOverlay(page)).toBe(true);
    });

    it("takes the keys of the page again once the dialog is gone", () => {
      const page = mountPageButton();
      const { confirm } = openOverlayBelowAQuestion();
      expect(isOutsideSearchOverlay(page)).toBe(false);

      confirm.parentElement?.remove();

      expect(isOutsideSearchOverlay(page)).toBe(true);
    });
  });

  it("leaves a key alone that is aimed at the overlay or when no overlay is open", () => {
    const page = mountPageButton();
    expect(claimKeyForSearchOverlay(keyDownOn(page, "ArrowDown"), false)).toBe(false);

    const { field } = mountOverlay();
    const inside = keyDownOn(field, "ArrowDown");
    expect(claimKeyForSearchOverlay(inside, false)).toBe(false);
    expect(inside.defaultPrevented).toBe(false);
  });
});
