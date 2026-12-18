/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { HostSaveOutcome } from "@/lib/connection/checkedHostSave";

/** What to tell the user when a typed address was not saved, or null when it was. */
export const describeHostSaveFailure = (outcome: HostSaveOutcome): string | null => {
  if (outcome.status === "no-answer") return `Nothing answered at ${outcome.host}.`;
  if (outcome.status === "refused") {
    return `${outcome.host} refused the connection. If that is your C64, remote control is probably off.`;
  }
  if (outcome.status === "busy") return `The C64 at ${outcome.host} is busy. Try again in a moment.`;
  if (outcome.status === "not-a-c64") return `Something answered at ${outcome.host}, but it is not a C64.`;
  return null;
};
