/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useRef } from "react";
import { onServicesRepaired } from "@/lib/connection/serviceRepairEvents";

export const useRefreshAfterFileAccessRepair = (
  usesFileAccess: boolean,
  browseError: string | null,
  refresh: () => void,
) => {
  const latest = useRef({ browseError, refresh });
  latest.current = { browseError, refresh };

  useEffect(() => {
    if (!usesFileAccess) return undefined;
    return onServicesRepaired((services) => {
      if (services.includes("ftp") && latest.current.browseError) latest.current.refresh();
    });
  }, [usesFileAccess]);
};
