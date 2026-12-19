/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { toast } from "@/hooks/use-toast";
import { getC64APIConfigSnapshot } from "@/lib/c64api";
import { logSetupJourney } from "@/lib/connection/setupJourneyLog";
import { notifyAuthRequired } from "@/lib/auth/authChallenge";
import type { SituationId } from "@/lib/connection/connectionHelp";
import type { ConnectionHelpActionId } from "@/lib/connection/connectionHelpCopy";
import { getConnectedDeviceIdentity } from "@/lib/connection/connectedDeviceIdentity";
import { discoverConnection } from "@/lib/connection/connectionManager";
import { setRepairConsent } from "@/lib/connection/repairConsent";
import { buildErrorLogDetails } from "@/lib/logging";
import { noteWifiSettingsFailedToOpen } from "@/lib/connection/networkStatusWatch";
import { openWifiSettings } from "@/lib/native/deviceDiscovery";
import { requestSectionOpen } from "@/lib/ui/collapsibleSectionStore";

export type RepairActionId = Extract<ConnectionHelpActionId, "set-up" | "turn-on-files" | "turn-on-menu">;

export type RepairActionHandler = (actionId: RepairActionId, situation: SituationId) => void | Promise<void>;

export type ConnectionHelpActionContext = {
  situation: SituationId;
  /** Closes whatever surface shows the card. */
  close?: () => void;
  /** Replaces the default retry, for a surface that has its own way of trying again. */
  retry?: () => void | Promise<void>;
  /** Replaces the default address entry, for a surface that already has the address field. */
  enterAddress?: () => void;
  /** Used by the default address entry to reach the connection settings. */
  navigate?: (path: string) => void;
};

let repairHandler: RepairActionHandler | null = null;

/** Returns a function that removes the handler again, but only if it is still the registered one. */
export const registerRepairActionHandler = (handler: RepairActionHandler): (() => void) => {
  repairHandler = handler;
  return () => {
    if (repairHandler === handler) repairHandler = null;
  };
};

export const isRepairAction = (actionId: ConnectionHelpActionId | undefined): actionId is RepairActionId =>
  actionId === "set-up" || actionId === "turn-on-files" || actionId === "turn-on-menu";

const logStep = (step: string, details: Record<string, unknown>) =>
  logSetupJourney("warn", "Connection setup", { step, ...details });

/** "Not now" on the setup offer is the user's answer for this C64; the offer does not come back. */
const declineSetupOffer = (situation: SituationId) => {
  if (situation !== "finish-setup") return;
  const { uniqueId } = getConnectedDeviceIdentity();
  if (uniqueId) setRepairConsent(uniqueId, "declined");
};

const openAddressEntry = (context: ConnectionHelpActionContext) => {
  if (context.enterAddress) {
    context.enterAddress();
    return;
  }
  if (!context.navigate) {
    logStep("address-entry-unavailable", { situation: context.situation });
    return;
  }
  context.close?.();
  context.navigate("/settings");
  requestSectionOpen("settings", "connection");
};

const dispatchAction = async (
  actionId: ConnectionHelpActionId,
  context: ConnectionHelpActionContext,
): Promise<void> => {
  switch (actionId) {
    case "retry":
      await (context.retry ? context.retry() : discoverConnection("manual"));
      return;
    case "open-wifi-settings":
      if (!(await openWifiSettings())) noteWifiSettingsFailedToOpen();
      return;
    case "enter-address":
      openAddressEntry(context);
      return;
    case "enter-password":
      context.close?.();
      notifyAuthRequired({ host: getC64APIConfigSnapshot().deviceHost });
      return;
    case "not-now":
      declineSetupOffer(context.situation);
      context.close?.();
      return;
    case "ok":
      context.close?.();
      return;
    default:
      if (!isRepairAction(actionId) || !repairHandler) {
        logStep("repair-handler-missing", { action: actionId, situation: context.situation });
        return;
      }
      await repairHandler(actionId, context.situation);
  }
};

/** Runs what a card button asks for. A failure is logged with its context and never thrown into the click handler. */
export const runConnectionHelpAction = async (
  actionId: ConnectionHelpActionId,
  context: ConnectionHelpActionContext,
): Promise<void> => {
  logSetupJourney("info", "Connection setup", { step: "card-action", action: actionId, situation: context.situation });
  try {
    await dispatchAction(actionId, context);
  } catch (error) {
    const cause = error instanceof Error ? error : new Error(String(error));
    if (isRepairAction(actionId)) {
      toast({ title: "The repair could not finish. Try again.", variant: "destructive" });
    }
    logSetupJourney(
      "error",
      "Connection setup: the card action failed",
      buildErrorLogDetails(cause, { action: actionId, situation: context.situation }),
    );
  }
};
