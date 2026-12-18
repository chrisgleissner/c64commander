/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { SEARCH_OVERLAY_ATTR } from "@/lib/input/guidance";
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

/**
 * True while the search overlay is on screen and `target` lies outside it, that is, on the page beneath.
 * The overlay is modal and handles its own keys, so nothing on the page may take focus or be steered.
 */
export const isOutsideSearchOverlay = (target: EventTarget | null): boolean => {
  const overlay = openSearchOverlay();
  return overlay !== null && !(target instanceof Node && overlay.contains(target));
};

/** Puts DOM focus back in the overlay's field; false when there is no overlay or no field. */
export const returnFocusToSearchOverlay = (): boolean => {
  const field = openSearchOverlay()?.querySelector<HTMLInputElement>("input");
  if (!field) return false;
  field.focus({ preventScroll: true });
  return document.activeElement === field;
};

const hasShortcutModifier = (event: KeyboardEvent): boolean => event.ctrlKey || event.metaKey || event.altKey;

/** A character that is typed into a field, as opposed to a command; `key` is one character long for these. */
const isTextCharacter = (event: KeyboardEvent): boolean => event.key.length === 1 && !hasShortcutModifier(event);

const isBrowserShortcut = (event: KeyboardEvent): boolean => hasShortcutModifier(event) || /^F\d{1,2}$/.test(event.key);

/**
 * Takes a key that reached the page while the search overlay is open.
 *
 * The page does not see the key. Back closes the overlay, which is what Back means there. Any other key brings
 * focus back to the field. A typed character keeps its default action, so the browser types it into the field
 * that now has focus instead of losing it; browser shortcuts keep theirs too. Every other key, such as a
 * direction key or Enter, is stopped so it cannot scroll the page or press a button beneath. Returns whether
 * the key was taken.
 */
export const claimKeyForSearchOverlay = (event: KeyboardEvent, isBack: boolean): boolean => {
  if (!isOutsideSearchOverlay(event.target)) return false;
  event.stopPropagation();
  if (isBack) {
    event.preventDefault();
    requestSearchClose();
    return true;
  }
  if (!isTextCharacter(event) && !isBrowserShortcut(event)) event.preventDefault();
  returnFocusToSearchOverlay();
  return true;
};
