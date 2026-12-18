/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

let heldBackClosedOverlay = false;

/**
 * Holding Back repeats its keydown. One press closes at most one overlay, and once it has, its repeats must not close
 * the next overlay or leave the page. The closing keydown is the first one, or the first repeat that finds an overlay
 * that opened during the hold. Every fresh press decides again, so a lost key release cannot stick.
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
  if (heldBackClosedOverlay) return true;
  heldBackClosedOverlay = overlayOpen;
  return false;
};

export const resetHeldBackGuardForTests = () => {
  heldBackClosedOverlay = false;
};
