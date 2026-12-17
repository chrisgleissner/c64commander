/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { discoverConnection, getConnectionSnapshot } from "@/lib/connection/connectionManager";
import { addLog } from "@/lib/logging";
import { waitForConnectionAttempt } from "@/lib/welcome/waitForConnectionAttempt";

export type ConnectCheckPhase = "idle" | "checking" | "no-answer";

/**
 * The welcome's own "check now": it runs one attempt, says so while it runs, and says what came of it
 * without leaving the step it was asked from.
 */
export function useWelcomeConnectCheck() {
  const [phase, setPhase] = useState<ConnectCheckPhase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** `start` may return what to say when the check ends without a connection, instead of the general answer. */
  const run = useCallback(async (start: () => unknown) => {
    setPhase("checking");
    setMessage(null);
    try {
      const reason = await start();
      if (mounted.current && typeof reason === "string") setMessage(reason);
      await waitForConnectionAttempt();
    } catch (error) {
      addLog("warn", "Welcome could not check for the C64", {
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
    } finally {
      if (mounted.current) setPhase(getConnectionSnapshot().state === "REAL_CONNECTED" ? "idle" : "no-answer");
    }
  }, []);

  const tryAgain = useCallback(() => run(() => discoverConnection("manual")), [run]);
  return { phase, message, tryAgain, run };
}
