/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
import { useEffect, useState } from "react";
import { getLifecycleState } from "@/lib/appLifecycle";
import { addLog } from "@/lib/logging";

/**
 * True once the app has been in the foreground for budgetMs since the start or the last restart. Going to the
 * background stops the count, and coming back to the foreground restarts it, as does anything that
 * subscribeRestart reports.
 */
export function useForegroundBudget(
  enabled: boolean,
  budgetMs: number,
  subscribeRestart: (restart: () => void) => () => void,
): boolean {
  const [exhausted, setExhausted] = useState(false);
  useEffect(() => {
    if (!enabled) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const pause = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const restart = () => {
      pause();
      setExhausted(false);
      if (getLifecycleState() === "background") return;
      timer = setTimeout(() => {
        timer = null;
        addLog("info", "A background search for the C64 stopped after its foreground time ran out", { budgetMs });
        setExhausted(true);
      }, budgetMs);
    };
    const onVisibilityChange = () => {
      if (getLifecycleState() === "background") pause();
      else restart();
    };

    restart();
    document.addEventListener("visibilitychange", onVisibilityChange);
    const unsubscribeRestart = subscribeRestart(restart);
    return () => {
      pause();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      unsubscribeRestart();
      setExhausted(false);
    };
  }, [enabled, budgetMs, subscribeRestart]);
  return exhausted;
}
