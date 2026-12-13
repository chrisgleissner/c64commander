/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useSyncExternalStore } from "react";
import type { SituationId } from "@/lib/connection/connectionDoctor";

export type ConnectionDoctorSheetState = Readonly<{
  open: boolean;
  /** Shown instead of the diagnosed situation, for callers that already know what went wrong. */
  situation: SituationId | null;
}>;

const CLOSED: ConnectionDoctorSheetState = { open: false, situation: null };

let state: ConnectionDoctorSheetState = CLOSED;
const listeners = new Set<() => void>();

const publish = (next: ConnectionDoctorSheetState) => {
  state = next;
  listeners.forEach((listener) => listener());
};

export const getConnectionDoctorSheet = () => state;

export const subscribeConnectionDoctorSheet = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const openConnectionDoctor = (situationOverride?: SituationId) =>
  publish({ open: true, situation: situationOverride ?? null });

export const closeConnectionDoctor = () => {
  if (state.open) publish(CLOSED);
};

export const useConnectionDoctorSheet = () =>
  useSyncExternalStore(subscribeConnectionDoctorSheet, getConnectionDoctorSheet, getConnectionDoctorSheet);

export const resetConnectionDoctorSheetForTests = () => {
  state = CLOSED;
  listeners.clear();
};
