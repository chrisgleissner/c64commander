/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback, useContext, useSyncExternalStore } from "react";
import { UNSAFE_NavigationContext } from "react-router-dom";
import { ConnectionDoctorCard, type ConnectionDoctorCardProps } from "@/components/connection/ConnectionDoctorCard";
import { variant } from "@/generated/variant";
import { useConnectionDoctor, type ConnectionDoctorOptions } from "@/hooks/useConnectionDoctor";
import type { ConnectionFacts, SituationId } from "@/lib/connection/connectionDoctor";
import { runDoctorAction } from "@/lib/connection/connectionDoctorActions";
import { getDoctorCopy, SETUP_WATCH_WAITING, type DoctorActionId } from "@/lib/connection/connectionDoctorCopy";
import { getDoctorState, subscribeDoctorState } from "@/lib/connection/doctorState";
import { isSetupWatchSituation } from "@/hooks/useSetupWatch";

export type ConnectedDoctorCardProps = Pick<
  ConnectionDoctorCardProps,
  "waiting" | "testIdPrefix" | "showAllGood" | "showTitle" | "className"
> & {
  /** Shown in place of the diagnosed situation. */
  situation?: SituationId;
  options?: ConnectionDoctorOptions;
  /** Shown when nothing is diagnosed, for a surface that already knows the C64 did not answer. */
  fallback?: SituationId;
  /** The card renders only for these diagnosed situations. */
  only?: readonly SituationId[];
  close?: () => void;
  retry?: () => void | Promise<void>;
  enterAddress?: () => void;
};

const copyForSituation = (situation: SituationId, facts: ConnectionFacts) =>
  getDoctorCopy(situation, {
    variant: variant.appId,
    platform: facts.platform,
    family: facts.deviceFamily,
    address: facts.attemptedHost,
  });

/** The diagnosed situation and its words, or the words of `override` when a caller already knows what went wrong. */
export const useDoctorView = (override?: SituationId, options?: ConnectionDoctorOptions, fallback?: SituationId) => {
  const doctor = useConnectionDoctor(options);
  const situation = override ?? (doctor.diagnosis.id === "all-good" ? fallback : undefined) ?? doctor.diagnosis.id;
  const copy = situation === doctor.diagnosis.id ? doctor.copy : copyForSituation(situation, doctor.facts);
  return { diagnosed: doctor.diagnosis.id, situation, copy };
};

/** The card for the situation the app is in right now, wired to the shared action handler. */
export function ConnectedDoctorCard({
  situation: override,
  options,
  fallback,
  only,
  close,
  retry,
  enterAddress,
  ...cardProps
}: ConnectedDoctorCardProps) {
  const { diagnosed, situation, copy } = useDoctorView(override, options, fallback);
  const setupWatching = useSyncExternalStore(
    subscribeDoctorState,
    () => getDoctorState().setupWatching,
    () => getDoctorState().setupWatching,
  );
  const navigation = useContext(UNSAFE_NavigationContext);
  const navigate = useCallback((path: string) => navigation?.navigator.push(path), [navigation]);
  const onAction = useCallback(
    (actionId: DoctorActionId) => {
      void runDoctorAction(actionId, {
        situation,
        close,
        retry,
        enterAddress,
        navigate: navigation ? navigate : undefined,
      });
    },
    [situation, close, retry, enterAddress, navigate, navigation],
  );
  if (only && !only.includes(diagnosed)) return null;
  const waiting =
    cardProps.waiting ?? (setupWatching && isSetupWatchSituation(situation) ? SETUP_WATCH_WAITING : undefined);
  return (
    <ConnectionDoctorCard situation={situation} copy={copy} onAction={onAction} {...cardProps} waiting={waiting} />
  );
}
