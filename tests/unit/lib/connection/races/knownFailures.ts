/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** Combinations the table still finds failing. A fix removes its entries; a new failure is not allowed in. */
/** Combinations the table still finds failing. A fix removes its entries; a new failure is not allowed in. */
/** Combinations the table still finds failing. A fix removes its entries; a new failure is not allowed in. */
/** Combinations the table still finds failing. A fix removes its entries; a new failure is not allowed in. */
/** Combinations the table still finds failing. A fix removes its entries; a new failure is not allowed in. */
/** Combinations the table still finds failing. A fix removes its entries; a new failure is not allowed in. */
/** Combinations the table still finds failing. A fix removes its entries; a new failure is not allowed in. */
/** Combinations the table still finds failing. A fix removes its entries; a new failure is not allowed in. */
/** Combinations the table still finds failing. A fix removes its entries; a new failure is not allowed in. */
export const KNOWN_FAILURES: Record<string, string[]> = {
  "startup: selected silent, another saved C64 of unknown identity answers": [],
  "startup: selected answers": [],
  "resume: selected moved to a new address, another C64 answers and asks a question": [
    "#14 scan ok | the user chooses a found C64 that does not answer | the choice 10.0.0.9 was lost from the picker",
    "#14 scan hang | the user chooses a found C64 that does not answer | the choice 10.0.0.9 was lost from the picker",
    "#14 scan hang | the user starts a search | the user's search results were lost (10.0.0.9)",
  ],
  "manual: nothing saved answers, the search finds an unsaved C64": [
    "#10 scan ok | the user chooses a found C64 that does not answer | the choice 10.0.0.4 was lost from the picker",
    "#10 scan hang | the user chooses a found C64 that does not answer | the choice 10.0.0.4 was lost from the picker",
  ],
  "startup: nothing answers and the search finds nothing": [
    "#22 scan hang | the user starts a search | the user's search results were lost (none)",
  ],
  "switch: the user connects to a saved C64": [],
  "manual: another caller's search is running when the run starts": [
    "#0 scan ok | the user connects to another C64 | the search of another caller lost its result 10.0.0.4",
    "#0 scan hang | the user connects to another C64 | the search of another caller lost its result 10.0.0.4",
    "#0 scan ok | the user chooses a found C64 that does not answer | the choice 10.0.0.4 was lost from the picker",
    "#0 scan ok | the user chooses a found C64 that does not answer | the search of another caller lost its result 10.0.0.4",
    "#0 scan hang | the user chooses a found C64 that does not answer | the choice 10.0.0.4 was lost from the picker",
    "#0 scan hang | the user chooses a found C64 that does not answer | the search of another caller lost its result 10.0.0.4",
    "#0 scan ok | the user chooses Demo Mode | the search of another caller lost its result 10.0.0.4",
    "#0 scan hang | the user chooses Demo Mode | the search of another caller lost its result 10.0.0.4",
    "#0 scan ok | the user chooses offline | the search of another caller lost its result 10.0.0.4",
    "#0 scan hang | the user chooses offline | the search of another caller lost its result 10.0.0.4",
    "#11 network-status ok | the user dismisses the picker | a picker the user dismissed was opened again with the same result",
    "#11 network-status fail | the user dismisses the picker | a picker the user dismissed was opened again with the same result",
    "#11 network-status hang | the user dismisses the picker | a picker the user dismissed was opened again with the same result",
    "#12 demo-server-start ok | the user dismisses the picker | a picker the user dismissed was opened again with the same result",
    "#12 demo-server-start fail | the user dismisses the picker | a picker the user dismissed was opened again with the same result",
    "#12 demo-server-start hang | the user dismisses the picker | a picker the user dismissed was opened again with the same result",
    "#13 fetch:127.0.0.1 ok | the user dismisses the picker | a picker the user dismissed was opened again with the same result",
    "#13 fetch:127.0.0.1 fail | the user dismisses the picker | a picker the user dismissed was opened again with the same result",
    "#13 fetch:127.0.0.1 hang | the user dismisses the picker | a picker the user dismissed was opened again with the same result",
    "#14 network-status ok | the user dismisses the picker | a picker the user dismissed was opened again with the same result",
    "#14 network-status fail | the user dismisses the picker | a picker the user dismissed was opened again with the same result",
    "#14 network-status hang | the user dismisses the picker | a picker the user dismissed was opened again with the same result",
  ],
};
