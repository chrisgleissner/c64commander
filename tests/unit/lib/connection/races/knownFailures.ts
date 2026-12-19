/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** Combinations the table still finds failing. A fix removes its entries; a new failure is not allowed in. */
export const KNOWN_FAILURES: Record<string, string[]> = {
  "startup: selected silent, another saved C64 of unknown identity answers": [],
  "startup: selected answers": [],
  "resume: selected moved to a new address, another C64 answers and asks a question": [],
  "manual: nothing saved answers, the search finds an unsaved C64": [],
  "startup: nothing answers and the search finds nothing": [],
  "switch: the user connects to a saved C64": [],
  "tap: the user taps a saved C64 while connected, with Live View on and a saved password": [],
  "choose: the user uses a found C64 from the picker": [],
  "save: the user saves a typed address from the Demo Mode offer and a switch is needed": [],
  "manual: another caller's search is running when the run starts": [],
  "background: connected, a background probe runs while the C64 answers": [],
  "background: offline, the C64 comes back and a background probe runs": [],
};
