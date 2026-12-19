/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ConnectAttempt } from "@/hooks/useConnectDiscoveredDevice";

/**
 * Connection attempts that belong to one screen. Starting an attempt ends the one before it, and `cancel` (also
 * run when the screen goes away) ends the current one, so it stops before it saves or switches anything more.
 */
export function useOwnedAttempt() {
  const owner = useRef<object | null>(null);
  const begin = useCallback((): ConnectAttempt => {
    const mine = {};
    owner.current = mine;
    return { isCurrent: () => owner.current === mine };
  }, []);
  const cancel = useCallback(() => {
    owner.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);
  return useMemo(() => ({ begin, cancel }), [begin, cancel]);
}
