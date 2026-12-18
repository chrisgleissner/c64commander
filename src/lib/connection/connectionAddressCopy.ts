/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** The wording for the address of the C64, shared by the app and the manual build, which cannot resolve the @ alias. */
export const connectionAddressCopy = {
  label: "Address of your C64",
  hint: "The address shown on your C64.",
  placeholder: "Address",
  invalid: "Enter a valid address (optionally with :port)",
  numberOutOfRange: "Each number in the address must be from 0 to 255",
  checkAddress: "Check the address and confirm your C64 is powered on.",
  useFoundOne: "Use that address instead.",
  enterItInstead: ", or enter its address",
};
