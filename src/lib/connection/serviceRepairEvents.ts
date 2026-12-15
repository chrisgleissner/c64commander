/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { RepairService } from "@/lib/connection/connectionHelpActionMessages";
import { addLog } from "@/lib/logging";

type RepairListener = (services: readonly RepairService[]) => void;

const listeners = new Set<RepairListener>();

export const onServicesRepaired = (listener: RepairListener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const announceServicesRepaired = (services: readonly RepairService[]) => {
  listeners.forEach((listener) => {
    try {
      listener(services);
    } catch (error) {
      addLog("warn", "A listener for a finished repair failed", {
        services,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    }
  });
};
