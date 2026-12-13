/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** Short connection help messages, kept apart from the situation copy so the startup bundle stays small. */

export const PASSWORD_NEEDED_LEAD = "Enter the network password set on your C64.";

export const NEEDS_NEWER_FIRMWARE_LEAD = "Your C64 does not offer this yet. Updating its firmware adds it.";

export const MANUAL_ADDRESS_NO_ANSWER = "Your C64 didn't answer at that address. See below for what to check.";

export const BADGE_EXPLANATION =
  "Green: everything works. Yellow: something needs a look. Red: something is wrong. Gray: your C64 isn't answering, or has not been checked yet. Diagnostics shows what to do.";
