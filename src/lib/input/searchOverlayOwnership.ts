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

/**
 * Takes a key that reached the page while the search overlay is open.
 *
 * The key does nothing on the page. Back closes the overlay, which is what Back means there; any other key
 * brings focus back to the field, so the next key goes where the user is looking. Returns whether the key
 * was taken.
 */
export const claimKeyForSearchOverlay = (event: KeyboardEvent, isBack: boolean): boolean => {
  if (!isOutsideSearchOverlay(event.target)) return false;
  event.preventDefault();
  event.stopPropagation();
  if (isBack) requestSearchClose();
  else returnFocusToSearchOverlay();
  return true;
};
