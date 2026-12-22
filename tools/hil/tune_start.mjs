/* C64 Commander — GPL-3.0-or-later, Copyright (C) 2026 Christian Gleissner. */

/**
 * Decides, from successive clock readings, when the tune just started is the one being timed.
 *
 * `staleSeconds` is what the clock read before the click. The previous tune's clock stays on screen, and
 * can keep running, for a second or two after it. Measured on a Pixel 4: 0:27, 0:28, then 0:00 for two
 * seconds, then 0:01 and counting. So a tune has started once the clock has gone back to a lower reading
 * and has then advanced.
 *
 * Going back is remembered instead of requiring each later reading to be below `staleSeconds`. A clock
 * left at 0:01 has no counting reading below it, so that rule never accepted the new tune and the gate
 * reported that a playing tune's clock had not started.
 *
 * From 0:00 the first advance counts, so no other tune may be launching; `pick_output.mjs` ensures that.
 *
 * Returns a function that takes each reading, in seconds or null, and answers whether the tune has started.
 */
export const createTuneStartDetector = (staleSeconds) => {
  let previous = staleSeconds;
  let restarted = staleSeconds === 0;
  return (seconds) => {
    if (seconds === null) return false;
    const counting = restarted && seconds > previous;
    restarted ||= seconds < previous;
    previous = seconds;
    return counting;
  };
};
