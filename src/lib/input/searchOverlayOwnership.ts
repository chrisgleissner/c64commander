/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { SEARCH_OVERLAY_ATTR } from "@/lib/input/guidance";
import type { SemanticAction } from "@/lib/input/keyEvent";
import { T9_DELETE_ACTION } from "@/lib/input/t9FieldComposer";
import { selectorPresence } from "@/lib/input/selectorPresence";
import { requestSearchClose } from "@/lib/search/overlayState";

const SEARCH_OVERLAY_SELECTOR = `[role="dialog"][${SEARCH_OVERLAY_ATTR}]`;

const SEARCH_OVERLAY_ATTRIBUTES = ["role", SEARCH_OVERLAY_ATTR];

/** Checked on every key press, so a missing overlay is answered from the observer, not a document search. */
const openSearchOverlay = (): HTMLElement | null => {
  if (typeof document === "undefined") return null;
  if (!selectorPresence(document, SEARCH_OVERLAY_SELECTOR, SEARCH_OVERLAY_ATTRIBUTES).isPresent()) return null;
  return document.querySelector<HTMLElement>(SEARCH_OVERLAY_SELECTOR);
};

const MODAL_SELECTOR = '[role="dialog"],[role="alertdialog"]';

/** The z-index of the nearest element at or above `element` that sets one; 0 when none does. */
const stackingLevelOf = (element: Element): number => {
  for (let current: Element | null = element; current; current = current.parentElement) {
    const level = Number.parseInt(getComputedStyle(current).zIndex, 10);
    if (Number.isFinite(level)) return level;
  }
  return 0;
};

/** A dialog that opened above the search, such as a question raised by an automatic connection. */
const isModalAbove = (modal: Element, overlay: HTMLElement): boolean => {
  if (overlay.contains(modal)) return false;
  const modalLevel = stackingLevelOf(modal);
  const overlayLevel = stackingLevelOf(overlay);
  return modalLevel > overlayLevel || (modalLevel === overlayLevel && isFollowing(overlay, modal));
};

/** Whether any dialog stacks above the overlay, wherever focus or a key press happens to be. */
export const hasModalAboveSearchOverlay = (): boolean => {
  const overlay = openSearchOverlay();
  return (
    overlay !== null &&
    Array.from(document.querySelectorAll(MODAL_SELECTOR)).some((modal) => isModalAbove(modal, overlay))
  );
};

const isFollowing = (reference: Node, node: Node): boolean =>
  Boolean(reference.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);

/**
 * True while the search overlay is on screen, is the foremost dialog and `target` lies on the page beneath it. The
 * overlay is modal and handles its own keys, so nothing on the page may take focus or be steered. While a dialog
 * stands above the overlay, that dialog owns the keys, whatever element a key press is aimed at.
 */
export const isOutsideSearchOverlay = (target: EventTarget | null): boolean => {
  const overlay = openSearchOverlay();
  if (overlay === null) return false;
  if (target instanceof Node && overlay.contains(target)) return false;
  return !hasModalAboveSearchOverlay();
};

/** Puts DOM focus back in the overlay's field and returns it; null when there is no overlay or no field. */
export const returnFocusToSearchOverlay = (): HTMLInputElement | null => {
  const field = openSearchOverlay()?.querySelector<HTMLInputElement>("input");
  if (!field) return null;
  field.focus({ preventScroll: true });
  return document.activeElement === field ? field : null;
};

const hasShortcutModifier = (event: KeyboardEvent): boolean => event.ctrlKey || event.metaKey || event.altKey;

/** A character that is typed into a field, as opposed to a command; `key` is one character long for these. */
const isTextCharacter = (event: KeyboardEvent): boolean => event.key.length === 1 && !hasShortcutModifier(event);

/**
 * Backspace is how any field deletes, and the T9 delete action is how the keypad's right soft key clears a T9 field,
 * so both belong to the field like a character.
 */
const isClearKey = (event: KeyboardEvent, action: SemanticAction | null): boolean =>
  (event.key === "Backspace" && !hasShortcutModifier(event)) || action === T9_DELETE_ACTION;

const COMPOSING_KEYS: ReadonlySet<string> = new Set(["Process", "Unidentified", "Dead"]);

const keepsDefaultAction = (event: KeyboardEvent, action: SemanticAction | null): boolean =>
  isTextCharacter(event) ||
  isClearKey(event, action) ||
  hasShortcutModifier(event) ||
  /^F\d{1,2}$/.test(event.key) ||
  COMPOSING_KEYS.has(event.key);

/** The T9 listener composes only a key aimed at the field, so a key claimed from the page is re-sent to it. */
const forwardToField = (event: KeyboardEvent, field: HTMLInputElement): boolean => {
  const forwarded = new KeyboardEvent("keydown", {
    key: event.key,
    code: event.code,
    keyCode: event.keyCode,
    location: event.location,
    repeat: event.repeat,
    shiftKey: event.shiftKey,
    bubbles: true,
    cancelable: true,
  });
  field.dispatchEvent(forwarded);
  return forwarded.defaultPrevented;
};

/**
 * Takes a key that reached the page while the search overlay is open: Back closes the overlay, any other key
 * returns focus to the field. Typed characters and Backspace go through the field's own key path; shortcuts and the keys of
 * an input method or a dead accent keep their default action; everything else is stopped.
 */
export const claimKeyForSearchOverlay = (
  event: KeyboardEvent,
  isBack: boolean,
  action: SemanticAction | null = null,
): boolean => {
  if (!isOutsideSearchOverlay(event.target)) return false;
  event.stopPropagation();
  if (isBack) {
    event.preventDefault();
    requestSearchClose();
    return true;
  }
  const field = returnFocusToSearchOverlay();
  if (field && (isTextCharacter(event) || isClearKey(event, action)) && forwardToField(event, field)) {
    event.preventDefault();
  } else if (!keepsDefaultAction(event, action)) event.preventDefault();
  return true;
};
