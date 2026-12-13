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

export const SETUP_HINT = { text: "New C64? It needs one setting switched on first.", action: "Show me how" } as const;

export const SETUP_WATCH_WAITING = "Leave this open. The app connects by itself as soon as your C64 is ready.";

export const SETUP_FOUND = "Found your C64. You're all set.";

export type RepairService = "ftp" | "telnet";

export const REPAIR_SUCCESS = "Done. File and menu access are on, and your C64 keeps them.";

export const REPAIR_SUCCESS_FILES = "Done. File access is on, and your C64 keeps it.";

export const REPAIR_SUCCESS_MENU = "Done. Menu access is on, and your C64 keeps it.";

export const MANUAL_ADDRESS_NO_ANSWER = "Your C64 didn't answer at that address. See below for what to check.";

export const REPAIR_FAILED = "That didn't work. Your C64 did not accept the change.";

export const REPAIR_SAVE_FAILED = "It could not be saved, so it stays on until your C64 is switched off.";

export const REPAIR_DEVICE_CHANGED = "A different C64 is connected now, so the app stopped. Try again on this one.";

export const REPAIR_NOT_SAVED =
  "It stays on until your C64 is switched off. The app did not save it, so other changes you have not saved stay unsaved.";

export const GUARD_COPY = {
  warn: {
    message: "The app talks to your C64 through this setting. If you change it, the app may lose its connection.",
    confirm: "Change anyway",
  },
  strong: {
    message: "The app will lose its connection until you switch this back on at your C64.",
    confirm: "Switch off anyway",
  },
} as const;

export const BADGE_EXPLANATION =
  "Green: everything works. Yellow: something needs a look. Red: something is wrong. Gray: your C64 isn't answering, or has not been checked yet. Diagnostics shows what to do.";
