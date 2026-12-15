/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useSyncExternalStore } from "react";
import type { SituationId } from "@/lib/connection/connectionHelp";

export type ConnectionHelpSheetState = Readonly<{
  open: boolean;
  /** Shown instead of the diagnosed situation, for callers that already know what went wrong. */
  situation: SituationId | null;
  /** Shown when nothing is diagnosed, for callers that know something is wrong but not what. */
  fallback: SituationId | null;
}>;

const CLOSED: ConnectionHelpSheetState = { open: false, situation: null, fallback: null };

let state: ConnectionHelpSheetState = CLOSED;
const listeners = new Set<() => void>();

const publish = (next: ConnectionHelpSheetState) => {
  state = next;
  listeners.forEach((listener) => listener());
};

export const getConnectionHelpSheet = () => state;

export const subscribeConnectionHelpSheet = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const openConnectionHelp = (situationOverride?: SituationId, fallback?: SituationId) =>
  publish({ open: true, situation: situationOverride ?? null, fallback: fallback ?? null });

export const closeConnectionHelp = () => {
  if (state.open) publish(CLOSED);
};

export const useConnectionHelpSheet = () =>
  useSyncExternalStore(subscribeConnectionHelpSheet, getConnectionHelpSheet, getConnectionHelpSheet);

export const resetConnectionHelpSheetForTests = () => {
  state = CLOSED;
  listeners.clear();
};
