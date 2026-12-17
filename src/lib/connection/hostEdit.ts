/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { normalizeDeviceHost, resolveDeviceHostFromStorage } from "@/lib/c64api";
import { addLog } from "@/lib/logging";

export const normalizeConfiguredHost = (input: string, fallbackHost: string) =>
  normalizeDeviceHost(input.trim() || fallbackHost);
export const getConfiguredHost = () => {
  if (typeof window === "undefined") return "c64u";
  try {
    return resolveDeviceHostFromStorage();
  } catch (error) {
    const resolvedError = error instanceof Error ? error : new Error(String(error));
    addLog("warn", "Failed to read configured host from storage", {
      error: resolvedError.message,
      stack: resolvedError.stack,
    });
    return "c64u";
  }
};
