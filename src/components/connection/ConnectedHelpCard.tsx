/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback, useContext, useSyncExternalStore, type ReactNode } from "react";
import { UNSAFE_NavigationContext } from "react-router-dom";
import { ConnectionHelpCard, type ConnectionHelpCardProps } from "@/components/connection/ConnectionHelpCard";
import { variant } from "@/generated/variant";
import { useConnectionHelp, type ConnectionHelpOptions } from "@/hooks/useConnectionHelp";
import type { ConnectionFacts, SituationId } from "@/lib/connection/connectionHelp";
import { isRepairAction, runConnectionHelpAction } from "@/lib/connection/connectionHelpActions";
import {
  getConnectionHelpCopy,
  servicesOffFrom,
  type ConnectionHelpAction,
  type ConnectionHelpActionId,
  type ConnectionHelpCopy,
} from "@/lib/connection/connectionHelpCopy";
import { SETUP_WATCH_WAITING } from "@/lib/connection/connectionHelpActionMessages";
import { getConnectionHelpState, subscribeConnectionHelpState } from "@/lib/connection/connectionHelpState";
import { getWifiSettingsAvailable, subscribeWifiSettings } from "@/lib/connection/networkStatusWatch";
import { isSetupWatchSituation } from "@/hooks/useSetupWatch";

export type ConnectedHelpCardProps = Pick<
  ConnectionHelpCardProps,
  "waiting" | "testIdPrefix" | "showAllGood" | "showTitle" | "density" | "className"
> & {
  /** Shown in place of the diagnosed situation. */
  situation?: SituationId;
  options?: ConnectionHelpOptions;
  /** Shown when nothing is diagnosed, for a surface that already knows the C64 did not answer. */
  fallback?: SituationId;
  /** The card renders only for these diagnosed situations. */
  only?: readonly SituationId[];
  /** Shown in place of the card when nothing is diagnosed. */
  allGood?: ReactNode;
  /** Actions the surface already offers itself, left out of the card so no button appears twice. */
  omit?: readonly ConnectionHelpActionId[];
  close?: () => void;
  retry?: () => void | Promise<void>;
  enterAddress?: () => void;
};

const withoutActions = (copy: ConnectionHelpCopy, omit: readonly ConnectionHelpActionId[] | undefined) => {
  if (!omit?.length) return copy;
  const [primary = null, secondary] = [copy.primary, copy.secondary].filter(
    (action): action is ConnectionHelpAction => Boolean(action) && !omit.includes((action as ConnectionHelpAction).id),
  );
  return { ...copy, primary, secondary };
};

const copyForSituation = (situation: SituationId, facts: ConnectionFacts, wifiSettingsAvailable: boolean) =>
  getConnectionHelpCopy(situation, {
    variant: variant.appId,
    platform: facts.platform,
    family: facts.deviceFamily,
    address: facts.attemptedHost,
    phoneNetwork: facts.phoneNetwork,
    wifiSettingsAvailable,
    servicesOff: servicesOffFrom(facts.servicesFromConfig),
  });

/** The diagnosed situation and its words, or the words of `override` when a caller already knows what went wrong. */
export const useConnectionHelpView = (
  override?: SituationId,
  options?: ConnectionHelpOptions,
  fallback?: SituationId,
) => {
  const connectionHelp = useConnectionHelp(options);
  const wifiSettingsAvailable = useSyncExternalStore(
    subscribeWifiSettings,
    getWifiSettingsAvailable,
    getWifiSettingsAvailable,
  );
  const situation =
    override ?? (connectionHelp.diagnosis.id === "all-good" ? fallback : undefined) ?? connectionHelp.diagnosis.id;
  const copy =
    situation === connectionHelp.diagnosis.id
      ? connectionHelp.copy
      : copyForSituation(situation, connectionHelp.facts, wifiSettingsAvailable);
  return { diagnosed: connectionHelp.diagnosis.id, situation, copy, facts: connectionHelp.facts };
};

/** The card for the situation the app is in right now, wired to the shared action handler. */
export function ConnectedHelpCard({
  situation: override,
  options,
  fallback,
  only,
  allGood,
  omit,
  close,
  retry,
  enterAddress,
  ...cardProps
}: ConnectedHelpCardProps) {
  const { diagnosed, situation, copy } = useConnectionHelpView(override, options, fallback);
  const setupWatching = useSyncExternalStore(
    subscribeConnectionHelpState,
    () => getConnectionHelpState().setupWatching,
    () => getConnectionHelpState().setupWatching,
  );
  const repairing =
    useSyncExternalStore(
      subscribeConnectionHelpState,
      () => getConnectionHelpState().repairing,
      () => getConnectionHelpState().repairing,
    ) && isRepairAction(copy.primary?.id);
  const navigation = useContext(UNSAFE_NavigationContext);
  const navigate = useCallback((path: string) => navigation?.navigator.push(path), [navigation]);
  const onAction = useCallback(
    (actionId: ConnectionHelpActionId) => {
      void runConnectionHelpAction(actionId, {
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
  if (situation === "all-good" && allGood !== undefined && !cardProps.showAllGood) return <>{allGood}</>;
  const waiting =
    cardProps.waiting ?? (setupWatching && isSetupWatchSituation(situation) ? SETUP_WATCH_WAITING : undefined);
  return (
    <ConnectionHelpCard
      situation={situation}
      copy={withoutActions(copy, omit)}
      onAction={onAction}
      {...cardProps}
      repairing={repairing}
      waiting={repairing ? "Turning on access and checking that it works…" : waiting}
    />
  );
}
