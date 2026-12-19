/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

export const BOUNDED_STEP_TIMEOUT_MS = 8000;

/** Rejects when a step that may never answer (secure storage, a native call) has not finished in time. */
export const boundedStep = async <Result>(
  label: string,
  step: Promise<Result>,
  timeoutMs: number = BOUNDED_STEP_TIMEOUT_MS,
): Promise<Result> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not finish within ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    return await Promise.race([step, expired]);
  } finally {
    clearTimeout(timer);
  }
};
