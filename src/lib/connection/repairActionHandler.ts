/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { toast } from "@/hooks/use-toast";
import type { C64API } from "@/lib/c64api";
import type { SituationId } from "@/lib/connection/connectionHelp";
import type { RepairActionId } from "@/lib/connection/connectionHelpActions";
import {
  REPAIR_DEVICE_CHANGED,
  REPAIR_FAILED,
  REPAIR_NOT_SAVED,
  REPAIR_SAVE_FAILED,
  REPAIR_SUCCESS,
  REPAIR_SUCCESS_FILES,
  REPAIR_SUCCESS_MENU,
} from "@/lib/connection/connectionHelpActionMessages";
import { closeConnectionHelp, getConnectionHelpSheet, openConnectionHelp } from "@/lib/connection/connectionHelpSheet";
import { takeDeviceSnapshot } from "@/lib/connection/deviceServiceSnapshot";
import { repairServices, type RepairApi, type RepairService } from "@/lib/connection/deviceServiceRepair";
import { getNetworkServices } from "@/lib/connection/connectionHelpState";
import { setRepairConsent } from "@/lib/connection/repairConsent";
import { announceServicesRepaired } from "@/lib/connection/serviceRepairEvents";
import { runHealthCheck } from "@/lib/diagnostics/healthCheckEngine";
import { getHealthCheckStateSnapshot } from "@/lib/diagnostics/healthCheckState";
import { addLog } from "@/lib/logging";

export type RepairTarget = Readonly<{
  api: RepairApi & Pick<C64API, "getCategory">;
  uniqueId: string | null;
  product: string | null;
  firmware: string | null;
}>;

/** The setup offer turns on whichever of the two is not known to be on. */
export const servicesToEnable = (actionId: RepairActionId, situation: SituationId, host: string): RepairService[] => {
  if (actionId === "turn-on-files") return ["ftp"];
  if (actionId === "turn-on-menu") return ["telnet"];
  const known = getNetworkServices(host);
  return (["ftp", "telnet"] as const).filter((service) => known?.[service] !== true);
};

const successMessage = (enabled: readonly RepairService[]) => {
  if (enabled.length === 1) return enabled[0] === "ftp" ? REPAIR_SUCCESS_FILES : REPAIR_SUCCESS_MENU;
  return REPAIR_SUCCESS;
};

const ON_BUT_NOT_SAVED: Record<string, string> = {
  ftp: "Done. File access is on.",
  telnet: "Done. Menu access is on.",
  "ftp,telnet": "Done. File and menu access are on.",
};

const successToast = (enabled: readonly RepairService[], saved: boolean) =>
  saved
    ? { title: successMessage(enabled), alwaysVisible: true }
    : { title: ON_BUT_NOT_SAVED[enabled.join(",")], description: REPAIR_NOT_SAVED, alwaysVisible: true };

const PROBE_OF: Record<RepairService, "FTP" | "TELNET"> = { ftp: "FTP", telnet: "TELNET" };

const recheckIfLastCheckFailed = (enabled: readonly RepairService[]) => {
  const probes = getHealthCheckStateSnapshot().latestResult?.probes;
  if (!enabled.some((service) => probes?.[PROBE_OF[service]]?.outcome === "Fail")) return;
  runHealthCheck().catch((error: unknown) => {
    addLog("warn", "Health check after repair failed", {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
  });
};

/** Runs the repair a card button asked for, once the user tapped it, and tells the user how it went. */
export const handleRepairAction = async (actionId: RepairActionId, situation: SituationId, target: RepairTarget) => {
  const host = target.api.getDeviceHost();
  const enable = servicesToEnable(actionId, situation, host);
  const sheet = getConnectionHelpSheet();
  if (enable.length === 0) {
    closeConnectionHelp();
    toast({ title: "File and menu access are already on.", alwaysVisible: true });
    return;
  }
  const result = await repairServices(target.api, { enable, persist: true, uniqueId: target.uniqueId });
  if (target.api.getDeviceHost() !== host || (!result.ok && result.failedStep.step === "device-changed")) {
    toast({ title: REPAIR_DEVICE_CHANGED, variant: "destructive" });
    return;
  }
  if (target.uniqueId) setRepairConsent(target.uniqueId, "accepted");
  const sameSheet = getConnectionHelpSheet() === sheet;
  if (result.ok || result.failedStep.step === "save") {
    if (sameSheet) closeConnectionHelp();
    toast(
      result.ok
        ? successToast(enable, result.saved)
        : { ...successToast(enable, false), description: REPAIR_SAVE_FAILED },
    );
    announceServicesRepaired(enable);
    if (result.ok) recheckIfLastCheckFailed(enable);
    await takeDeviceSnapshot(target.api, { host, product: target.product, firmware: target.firmware });
    return;
  }
  const { failedStep, verified } = result;
  const service = failedStep.service ?? enable[0] ?? "ftp";
  const otherAccess = verified.includes("ftp") ? "File access" : "Menu access";
  const description =
    verified.length > 0
      ? `${otherAccess} works for now. The app has yet to save the settings to Flash.`
      : failedStep.step === "port-check"
        ? "The setting is on, but the service did not answer the check."
        : undefined;
  toast({ title: REPAIR_FAILED, ...(description ? { description } : {}), variant: "destructive" });
  if (sameSheet) openConnectionHelp(service === "telnet" ? "menu-access-repair-failed" : "file-access-repair-failed");
  if (verified.length > 0) {
    announceServicesRepaired(verified);
    await takeDeviceSnapshot(target.api, { host, product: target.product, firmware: target.firmware });
  }
};
