/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

export type ConnectionCriticalLevel = "none" | "warn" | "strong";

export const isConnectionCriticalConfigWrite = (
  category: string,
  item: string,
  nextValue: string,
): ConnectionCriticalLevel => {
  if (category === "Network Settings" && item === "Web Remote Control Service" && nextValue === "Disabled") {
    return "strong";
  }

  if (category === "Network Settings" && (item === "Network Password" || item === "Host Name")) {
    return "warn";
  }

  if (category === "Ethernet Settings" || category === "WiFi settings") {
    return "warn";
  }

  return "none";
};
