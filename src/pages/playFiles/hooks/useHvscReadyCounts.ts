/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useState } from "react";
import { exportHvscSonglengthsSnapshot } from "@/lib/hvsc/hvscSongLengthService";
import type { HvscStatus } from "@/lib/hvsc/hvscTypes";
import { addErrorLog } from "@/lib/logging";

export const useHvscReadyCounts = (status: HvscStatus | null) => {
  const version = status?.ingestionState === "ready" ? status.installedVersion : 0;
  const completedAt = status?.ingestionSummary?.completedAt;
  const [counts, setCounts] = useState<{ version: number; completedAt?: string; files: number; tunes: number }>();

  useEffect(() => {
    if (!version) {
      setCounts(undefined);
      return;
    }
    let stale = false;
    void exportHvscSonglengthsSnapshot()
      .then(({ pathToSeconds }) => {
        if (stale) return;
        let tunes = 0;
        for (const durations of pathToSeconds.values()) tunes += durations.length;
        setCounts({ version, completedAt, files: pathToSeconds.size, tunes });
      })
      .catch((error: Error) => {
        addErrorLog("HVSC library counts could not be loaded", { version, error: error.message, stack: error.stack });
      });
    return () => {
      stale = true;
    };
  }, [version, completedAt]);

  return counts?.version === version && counts.completedAt === completedAt ? counts : undefined;
};
