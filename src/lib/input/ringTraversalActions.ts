/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

const FORWARD_ACTIONS: readonly string[] = ["dpadDown", "dpadRight", "nextField"];
const BACKWARD_ACTIONS: readonly string[] = ["dpadUp", "dpadLeft", "previousField"];
const TRAVERSAL_ACTIONS: ReadonlySet<string> = new Set([
  ...FORWARD_ACTIONS,
  ...BACKWARD_ACTIONS,
  "center",
  "enter",
  "activate",
]);

/** Whether a key action moves the focus ring or activates its stop, so the ring must be current first. */
export const isRingTraversalAction = (action: string): boolean => TRAVERSAL_ACTIONS.has(action);

/** 1 when the action steps the ring forward, -1 when it steps back, 0 for any other action. */
export const ringStepOf = (action: string): 1 | -1 | 0 =>
  FORWARD_ACTIONS.includes(action) ? 1 : BACKWARD_ACTIONS.includes(action) ? -1 : 0;
