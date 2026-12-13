/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { withDiagnosticsTraceOverrideSync } from "@/lib/diagnostics/diagnosticsOverlayState";
import { addLog, type LogLevel } from "@/lib/logging";

/**
 * Records one step of the connection journey. A repair is often started from a sheet opened over
 * Diagnostics, which holds back every log below error while it is open; these steps are what a
 * shared report needs, so they are recorded anyway, and nothing else is let through with them.
 */
export const logSetupJourney = (level: LogLevel, message: string, details?: unknown) => {
  withDiagnosticsTraceOverrideSync(() => addLog(level, message, details));
};
