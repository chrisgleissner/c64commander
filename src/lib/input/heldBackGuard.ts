/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

let heldBackClosedOverlay = false;

/**
 * Holding Back repeats its keydown. Once a keydown of the press closes an overlay, the repeats that follow must not
 * go on to leave the page beneath it. The closing keydown is the first one, or a repeat that arrives after an
 * overlay opened during the hold. Every fresh press decides again, so a lost key release cannot stick.
 */
export const swallowRepeatOfBackThatClosedOverlay = (
  event: Pick<KeyboardEvent, "repeat">,
  isBack: boolean,
  overlayOpen: boolean,
): boolean => {
  if (!isBack) return false;
  if (!event.repeat) {
    heldBackClosedOverlay = overlayOpen;
    return false;
  }
  if (overlayOpen) {
    heldBackClosedOverlay = true;
    return false;
  }
  return heldBackClosedOverlay;
};

export const resetHeldBackGuardForTests = () => {
  heldBackClosedOverlay = false;
};
