/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { C64API } from "@/lib/c64api";
import { logSetupJourney } from "@/lib/connection/setupJourneyLog";
import { extractConfigValue } from "@/lib/config/configValueExtractor";
import { getConfigCategoryItems } from "@/lib/config/validateConfigWrite";
import { deviceFamilyFromProduct } from "@/lib/connection/connectionFacts";
import { getNetworkServices, recordNetworkServices, type NetworkServices } from "@/lib/connection/connectionHelpState";

const NETWORK_SETTINGS = "Network Settings";
const SERVICE_ITEMS: Record<keyof NetworkServices, string> = {
  wrc: "Web Remote Control Service",
  ftp: "FTP File Service",
  telnet: "Telnet Remote Menu Service",
  dma: "Ultimate DMA Service",
  ident: "Ultimate Ident Service",
};

export type DeviceSnapshotContext = { host: string; product: string | null; firmware: string | null };

const serviceState = (item: unknown): boolean | null => {
  if (item === undefined) return null;
  const value = extractConfigValue(item);
  if (value === "Enabled") return true;
  return value === "Disabled" ? false : null;
};

const sameServices = (a: NetworkServices | null, b: NetworkServices) =>
  a !== null && (Object.keys(b) as (keyof NetworkServices)[]).every((key) => a[key] === b[key]);

/**
 * Reads which network services a freshly connected device has on, for connection help and
 * the setup journey. Only booleans leave this function: the category also carries the network
 * password, in plain text.
 */
const isCancellation = (error: Error) =>
  error.name === "AbortError" || (error as { isCancellation?: boolean }).isCancellation === true;

export const takeDeviceSnapshot = async (api: Pick<C64API, "getCategory">, context: DeviceSnapshotContext) => {
  try {
    const response = await api.getCategory(NETWORK_SETTINGS, { __c64uBypassCache: true, __c64uIntent: "system" });
    const items = getConfigCategoryItems(response, NETWORK_SETTINGS);
    const services = Object.fromEntries(
      Object.entries(SERVICE_ITEMS).map(([key, item]) => [key, serviceState(items[item])]),
    ) as NetworkServices;
    if (sameServices(getNetworkServices(context.host), services)) return;
    recordNetworkServices(context.host, services);
    logSetupJourney("info", "Connection setup", {
      step: "device-snapshot",
      family: deviceFamilyFromProduct(context.product),
      firmware: context.firmware,
      services,
    });
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    if (isCancellation(failure)) {
      logSetupJourney("info", "Connection setup: device snapshot skipped", { reason: failure.message });
      return;
    }
    logSetupJourney("warn", "Connection setup: device snapshot failed", {
      error: failure.message,
      stack: failure.stack,
    });
  }
};
