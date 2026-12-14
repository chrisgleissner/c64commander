/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { dispatchDeviceBackKey } from "@/lib/input/deviceBackButton";
import { findClosableToastButton } from "@/lib/input/eventTargets";
import { BACK_ACTION_ATTR } from "@/lib/input/guidance";

const SELF_HANDLED_BACK_SELECTOR = `[${BACK_ACTION_ATTR}="done"],[${BACK_ACTION_ATTR}="cancel"]`;

/** Presses the close button of the newest closable notification, and reports whether there was one. */
export const closeNewestToast = (): boolean => {
  const closeButton = findClosableToastButton();
  closeButton?.click();
  return closeButton !== null;
};

/**
 * Leaves a Back press to the element that declares `data-back-action` done or cancel, instead of
 * running the ring's back chain, which would climb or navigate before the element saw the key. The
 * element listens for Escape, so any other Back key is sent to it as one. Returns true when the
 * press was handed over.
 */
export const handBackToDeclaringElement = (event: KeyboardEvent): boolean => {
  const target = event.target;
  if (!(target instanceof Element) || target.closest(SELF_HANDLED_BACK_SELECTOR) === null) return false;
  if (event.key !== "Escape") {
    event.preventDefault();
    if (!event.repeat) dispatchDeviceBackKey(target);
  }
  return true;
};
