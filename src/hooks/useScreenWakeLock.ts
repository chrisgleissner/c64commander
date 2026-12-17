/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect } from "react";

import { addLog } from "@/lib/logging";

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
}

interface WakeLockApiLike {
  request: (type: "screen") => Promise<WakeLockSentinelLike>;
}

const getWakeLockApi = (): WakeLockApiLike | null => {
  if (typeof navigator === "undefined") return null;
  const api = (navigator as Navigator & { wakeLock?: WakeLockApiLike }).wakeLock;
  return api && typeof api.request === "function" ? api : null;
};

/**
 * Keep the screen awake while `active`.
 *
 * Watching Live View is the one thing the app does that produces no touch input at all: the user is
 * looking at a C64 screen being driven by something else. Android's display timeout does not know
 * that, so the screen dims and locks mid-picture, and unlocking is what interrupts the thing being
 * watched.
 *
 * The Screen Wake Lock API rather than a native `FLAG_KEEP_SCREEN_ON`, because it is available in
 * the Android WebView the app already runs in, applies to the web build for free, and releases
 * itself if the WebView goes away — a window flag would have to be cleared by hand on every exit
 * path, including a crash.
 *
 * Re-acquiring on `visibilitychange` is required, not defensive: the platform revokes the sentinel
 * whenever the document is hidden and never returns it, so without this the screen stays awake on
 * the first visit to Live View and sleeps on every one after it.
 *
 * `maxHoldMs` bounds a hold whose end nobody may ever signal: after it, the lock is released and not taken again.
 */
export const useScreenWakeLock = (active: boolean, maxHoldMs?: number): void => {
  useEffect(() => {
    if (!active) return;
    const api = getWakeLockApi();
    if (!api) return;

    let cancelled = false;
    let sentinel: WakeLockSentinelLike | null = null;
    let requesting = false;
    let retryAfterRequest = false;

    const isHeld = () => sentinel !== null && sentinel.released !== true;

    const release = (held: WakeLockSentinelLike, when: string) =>
      held.release().catch((error: unknown) => {
        addLog("warn", `Live View: failed to release the screen wake lock ${when}`, {
          service: "streams",
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        });
      });

    const acquire = async () => {
      if (cancelled || isHeld()) return;
      if (requesting) {
        retryAfterRequest = true;
        return;
      }
      requesting = true;
      try {
        const next = await api.request("screen");
        if (cancelled) {
          void release(next, "after the hook was torn down");
          return;
        }
        sentinel = next;
      } catch (error) {
        // Denied by the platform (battery saver, no user activation). Live View still works; the
        // screen just times out as it did before.
        addLog("debug", "Live View: screen wake lock unavailable", {
          service: "streams",
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        requesting = false;
        const retry = retryAfterRequest && document.visibilityState === "visible" && !isHeld();
        retryAfterRequest = false;
        if (retry && !cancelled) void acquire();
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") {
        // Already revoked by the platform — drop our reference so the next return re-requests.
        sentinel = null;
        return;
      }
      void acquire();
    };

    const stop = () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      const held = sentinel;
      sentinel = null;
      if (held) void release(held, "on cleanup");
    };

    void acquire();
    document.addEventListener("visibilitychange", onVisibilityChange);
    const expiry = maxHoldMs === undefined ? null : globalThis.setTimeout(stop, maxHoldMs);
    return () => {
      if (expiry !== null) globalThis.clearTimeout(expiry);
      stop();
    };
  }, [active, maxHoldMs]);
};
