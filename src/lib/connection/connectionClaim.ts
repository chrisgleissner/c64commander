/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * The claim a person's action takes on the connection when they make it: tapping a saved C64, choosing a found one,
 * saving a typed address or choosing Demo Mode. The latest claim wins. An older action stops after its next await
 * and changes nothing more, so a slow earlier action never overrides a later one. Automatic work such as a
 * background probe or the run's own state transitions takes no claim and never ends one.
 */
export type ConnectionClaim = { isCurrent: () => boolean };

let latestClaim = 0;

export const claimConnection = (): ConnectionClaim => {
  latestClaim += 1;
  const mine = latestClaim;
  return { isCurrent: () => mine === latestClaim };
};
