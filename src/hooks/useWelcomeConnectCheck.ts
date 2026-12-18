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
  const current = useRef<AbortController | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      current.current?.abort();
    };
  }, []);

  /** Ends the check in progress: its result is neither shown nor saved. */
  const cancel = useCallback(() => {
    current.current?.abort();
    current.current = null;
    setPhase("idle");
    setMessage(null);
  }, []);

  /**
   * `start` may return what to say when the check ends without a connection, instead of the general answer.
   * It receives a signal that is aborted when the check is canceled, replaced by a newer one or unmounted.
   */
  const run = useCallback(async (start: (signal: AbortSignal) => unknown) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setPhase("checking");
    setMessage(null);
    let failure: string | null = null;
    try {
      const reason = await start(controller.signal);
      if (controller.signal.aborted) return;
      if (typeof reason === "string") failure = reason;
      if (mounted.current && failure !== null) setMessage(failure);
      await waitForConnectionAttempt();
    } catch (error) {
      addLog("warn", "Welcome could not check for the C64", {
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
    } finally {
      const connectedWithoutFailure = failure === null && getConnectionSnapshot().state === "REAL_CONNECTED";
      if (mounted.current && !controller.signal.aborted) setPhase(connectedWithoutFailure ? "idle" : "no-answer");
    }
  }, []);

  const tryAgain = useCallback(() => run(() => discoverConnection("manual")), [run]);
  return { phase, message, tryAgain, run, cancel };
}
