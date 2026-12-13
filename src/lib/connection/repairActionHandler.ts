/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { variant } from "@/generated/variant";
import { toast } from "@/hooks/use-toast";
import type { C64API } from "@/lib/c64api";
import type { SituationId } from "@/lib/connection/connectionHelp";
import type { RepairActionId } from "@/lib/connection/connectionHelpActions";
import { getRepairFailureCopy } from "@/lib/connection/connectionHelpCopy";
import {
  REPAIR_NOT_SAVED,
  REPAIR_SUCCESS,
  REPAIR_SUCCESS_FILES,
  REPAIR_SUCCESS_MENU,
} from "@/lib/connection/connectionHelpMessages";
import { closeConnectionHelp, openConnectionHelp } from "@/lib/connection/connectionHelpSheet";
import { deviceFamilyFromProduct } from "@/lib/connection/connectionFacts";
import { takeDeviceSnapshot } from "@/lib/connection/deviceServiceSnapshot";
import { repairServices, type RepairApi, type RepairService } from "@/lib/connection/deviceServiceRepair";
import { getNetworkServices } from "@/lib/connection/connectionHelpState";
import { setRepairConsent } from "@/lib/connection/repairConsent";
import { runHealthCheck } from "@/lib/diagnostics/healthCheckEngine";
import { getHealthCheckStateSnapshot } from "@/lib/diagnostics/healthCheckState";
import { addLog } from "@/lib/logging";
import { getPlatform } from "@/lib/native/platform";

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
  if (target.uniqueId) setRepairConsent(target.uniqueId, "accepted");
  const result = await repairServices(target.api, { enable, persist: true, uniqueId: target.uniqueId });
  if (result.ok) {
    closeConnectionHelp();
    toast(successToast(enable, result.saved));
    recheckIfLastCheckFailed(enable);
    await takeDeviceSnapshot(target.api, { host, product: target.product, firmware: target.firmware });
    return;
  }
  const service = result.failedStep.service ?? enable[0] ?? "ftp";
  const platform = getPlatform();
  const failure = getRepairFailureCopy(service, {
    variant: variant.appId,
    platform: platform === "android" || platform === "ios" ? platform : "web",
    family: target.product ? deviceFamilyFromProduct(target.product) : undefined,
  });
  toast({ title: failure.lead, variant: "destructive" });
  openConnectionHelp(service === "telnet" ? "menu-access-off" : "file-access-off");
};
