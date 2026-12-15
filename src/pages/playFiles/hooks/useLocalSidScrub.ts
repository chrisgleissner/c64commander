/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback, useRef, useState, type MutableRefObject } from "react";
import { addLog } from "@/lib/logging";
import type { LocalSidPlaybackController } from "@/lib/playback/localSidPlaybackController";
import type { PlaylistItem } from "@/pages/playFiles/types";

/**
 * How long the scrub release waits for a catch-up seek that is still in flight
 * before landing anyway. Generous next to a normal seek (a pre-rendered tune
 * seeks in well under a second) and short enough that a wedged engine costs the
 * user a moment rather than the rest of the session.
 */
const SCRUB_RELEASE_WAIT_MS = 3000;

/** How long after the last drag movement the bar commits to that position. */
const DRAG_SETTLE_MS = 220;

type LocalSidScrubInput = {
  getLocalSidPlayback: () => LocalSidPlaybackController;
  /** Moves the progress clocks to a position the engine has been sent to. */
  rebasePlaybackPosition: (positionMs: number) => void;
  playlistRef: MutableRefObject<PlaylistItem[]>;
  currentIndexRef: MutableRefObject<number>;
};

/** Hold-to-seek, the progress bar's drag and the keypad's seek by a step, for a tune played on this phone. */
export const useLocalSidScrub = ({
  getLocalSidPlayback,
  rebasePlaybackPosition,
  playlistRef,
  currentIndexRef,
}: LocalSidScrubInput) => {
  /**
   * Scrubbing (hold-to-seek) state.
   *
   * The engine is deliberately NOT driven once per repeat tick. Seeking
   * backwards reloads the tune and re-renders up to the target, so issuing one
   * seek every 200 ms queues work far faster than it completes and the UI ends
   * up chasing a seek from seconds ago. Instead the *target* moves instantly —
   * that is what the progress bar follows, so the feedback is immediate — and
   * the engine is sent to wherever the finger is NOW, at most one seek in
   * flight at a time.
   *
   * Letting the engine play between those seeks is what produces the
   * CD-player-style preview: each catch-up lands at a new position and a short
   * burst of the tune is heard there before the next one.
   */
  const scrubTargetMsRef = useRef<number | null>(null);
  const [scrubTargetMs, setScrubTargetMs] = useState<number | null>(null);
  const scrubTimerRef = useRef<number | null>(null);
  const scrubDurationMsRef = useRef<number | undefined>(undefined);
  const scrubEndingRef = useRef(false);
  const dragSettleRef = useRef<number | null>(null);

  const beginScrub = useCallback(
    (durationMs?: number) => {
      const controller = getLocalSidPlayback();
      if (!controller) return;
      scrubDurationMsRef.current = durationMs;
      const startMs = Math.max(0, controller.positionSeconds() * 1000);
      scrubTargetMsRef.current = startMs;
      setScrubTargetMs(startMs);
      if (scrubTimerRef.current === null) {
        // No repeating seek while the gesture is held, for the same reason the drag does not: each one
        // re-renders the tune from the start, so a held gesture queued far more work than it completed
        // and playback stayed silent. The release seeks once, to where the listener actually stopped.
        scrubTimerRef.current = null;
      }
    },
    [getLocalSidPlayback],
  );

  const scrubBy = useCallback((deltaSeconds: number) => {
    if (scrubTargetMsRef.current === null) return;
    const max = scrubDurationMsRef.current;
    const next = Math.max(0, Math.min(max ?? Number.MAX_SAFE_INTEGER, scrubTargetMsRef.current + deltaSeconds * 1000));
    scrubTargetMsRef.current = next;
    setScrubTargetMs(next);
  }, []);

  const endScrub = useCallback(async () => {
    // The gesture ends on pointerup, pointerleave AND pointercancel, so this can
    // be called more than once for one release. Without this guard the second
    // call found the target already taken and cleared the display immediately,
    // showing the pre-scrub position for as long as the real seek took to land
    // (~1.4 s on a rewind) before jumping to where the user actually let go.
    if (scrubEndingRef.current) return;
    scrubEndingRef.current = true;
    if (scrubTimerRef.current !== null) {
      window.clearInterval(scrubTimerRef.current);
      scrubTimerRef.current = null;
    }
    const controller = getLocalSidPlayback();
    const target = scrubTargetMsRef.current;
    scrubTargetMsRef.current = null;
    if (!controller || target === null) {
      setScrubTargetMs(null);
      scrubEndingRef.current = false;
      return;
    }
    // Rebase the clocks to the TARGET before awaiting the seek: a read-back after seekTo is stale, and
    // clearing after the await showed the drifted position (1:25 after scrubbing to 0:33) for a rewind.
    const positionMs = Math.max(0, target);
    rebasePlaybackPosition(positionMs);
    try {
      // Raced, not just guarded. A `try/finally` only covers a seek that *rejects*; one that never
      // settles never returns from the await, so the `finally` would not run either and the scrub
      // would latch exactly as before. The release has to be able to happen without the engine.
      await Promise.race([
        controller.seekTo(target / 1000),
        new Promise<void>((resolve) => setTimeout(resolve, SCRUB_RELEASE_WAIT_MS)),
      ]);
    } catch (error) {
      addLog("warn", "Local SID scrub seek failed on release", {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        toSeconds: positionMs / 1000,
        itemId: playlistRef.current[currentIndexRef.current]?.id,
      });
    } finally {
      // Always leave the scrub, whatever the seek did.
      //
      // These two lines used to sit after a bare await, so a seek that rejected —
      // or never settled — left `scrubEndingRef` latched true and the scrub
      // target on screen. That is not one lost gesture: the latch makes
      // every later `endScrub` return at its re-entry guard, so hold-to-seek is
      // dead for the rest of the session and the timer keeps showing a position
      // playback has left. Releasing the gesture must not depend on the engine.
      //
      // Clearing the target last is still deliberate: releasing it before the
      // engine lands makes the timer snap back to the pre-scrub position for a
      // frame (0:15 after scrubbing to 1:09) before jumping forward, which reads
      // as the seek having failed and corrected itself.
      setScrubTargetMs(null);
      scrubEndingRef.current = false;
    }
    addLog("debug", "Local SID scrub ended", { toSeconds: positionMs / 1000 });
  }, [rebasePlaybackPosition]);

  /**
   * Jump to a fraction of the tune (tapping/dragging the progress bar).
   *
   * Coalesced through the same one-in-flight path as a scrub, because dragging
   * emits a position per pointermove and seeking backwards re-renders the tune
   * from the start — issuing one seek per move would queue work far faster than
   * it completes.
   */
  const seekToFraction = useCallback(
    (fraction: number, durationMs?: number) => {
      const controller = getLocalSidPlayback();
      if (!controller || !durationMs) return;
      const target = Math.max(0, Math.min(durationMs, fraction * durationMs));
      scrubDurationMsRef.current = durationMs;
      scrubTargetMsRef.current = target;
      setScrubTargetMs(target);
      // NO seek while the finger is down — only the bar moves. Every seek costs a full re-render from
      // the start of the tune, because libsidplayfp cannot rewind: on a Pixel 4 that is ten to twenty
      // seconds for a position deep into a tune. Issuing one per settle interval queued minutes of work
      // for positions the listener had already dragged past, and playback stayed silent throughout —
      // reproduced on the device as a drag that never resumed. Only where the finger is lifted matters.
      // Land shortly after the finger stops moving; another move restarts it.
      if (dragSettleRef.current !== null) window.clearTimeout(dragSettleRef.current);
      dragSettleRef.current = window.setTimeout(() => {
        dragSettleRef.current = null;
        void endScrub();
      }, DRAG_SETTLE_MS);
    },
    [endScrub, getLocalSidPlayback],
  );

  const handleSeekBy = useCallback(
    async (deltaSeconds: number) => {
      const controller = getLocalSidPlayback();
      if (!controller) {
        addLog("debug", "Local SID seek ignored: no on-device controller", { deltaSeconds });
        return;
      }
      const fromSeconds = controller.positionSeconds();
      await controller.seekBy(deltaSeconds);
      const positionMs = Math.max(0, controller.positionSeconds() * 1000);
      rebasePlaybackPosition(positionMs);
      addLog("debug", "Local SID seek", { deltaSeconds, fromSeconds, toSeconds: positionMs / 1000 });
    },
    [rebasePlaybackPosition],
  );

  return { beginScrub, scrubBy, endScrub, seekToFraction, scrubTargetMs, handleSeekBy };
};
