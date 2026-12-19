/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * The one state that says a person is working in the picker or the connection step: a focused or filled address
 * field, an open password field, a running check. While it holds, nothing the search reports may remove or replace
 * that part, and the app does not connect to a found C64 by itself.
 *
 * A surface sets it when the person engages (focus, typing, opening a password field) and clears it only when the
 * interaction ends by submit, cancel or close.
 */
type Engagement = { pinnedCandidateIds: readonly string[] };

const engagements = new Map<string, Engagement>();
const listeners = new Set<() => void>();
let version = 0;

const publish = () => {
  version += 1;
  listeners.forEach((listener) => listener());
};

const sameIds = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((id, index) => id === right[index]);

export const setCandidateInteraction = (
  source: string,
  active: boolean,
  pinnedCandidateIds: readonly string[] = [],
): void => {
  const current = engagements.get(source);
  if (!active) {
    if (engagements.delete(source)) publish();
    return;
  }
  if (current && sameIds(current.pinnedCandidateIds, pinnedCandidateIds)) return;
  engagements.set(source, { pinnedCandidateIds });
  publish();
};

export const isCandidateInteractionActive = (): boolean => engagements.size > 0;

/** The C64s a person is working with, whose cards must keep their identity whatever the search reports. */
export const pinnedCandidateIds = (): ReadonlySet<string> =>
  new Set([...engagements.values()].flatMap((engagement) => engagement.pinnedCandidateIds));

export const subscribeCandidateInteraction = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const getCandidateInteractionVersion = () => version;

export const resetCandidateInteractionForTests = () => {
  engagements.clear();
  publish();
};
