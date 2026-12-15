/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getConnectedDeviceIdentity } from "@/lib/connection/connectedDeviceIdentity";
import { logSetupJourney } from "@/lib/connection/setupJourneyLog";
import { openConnectionHelp } from "@/lib/connection/connectionHelpSheet";
import { getConnectionHelpState } from "@/lib/connection/connectionHelpState";
import { addLog } from "@/lib/logging";

export type DeviceService = "ftp" | "telnet";

/** Only a connection that could not be opened; one that dropped later says nothing about the setting. */
const CONNECT_FAILURE = /refused|failed to connect|unable to connect|could not connect|econnrefused/i;
const TELNET_CONNECT_CODES = new Set(["CONNECTION_FAILED"]);

const isConnectFailure = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && TELNET_CONNECT_CODES.has(code)) return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return CONNECT_FAILURE.test(message);
};

export type ServiceStateReader = () => Promise<Readonly<Record<DeviceService, boolean | null>>>;

/** Read when needed, so a lightweight caller does not load the API and the repair module up front. */
const readServicesFromDevice: ServiceStateReader = async () => {
  const [{ getC64API }, { readServiceState }] = await Promise.all([
    import("@/lib/c64api"),
    import("@/lib/connection/deviceServiceRepair"),
  ]);
  return readServiceState(getC64API(), "system");
};

const shownFor = new Set<string>();
const checking = new Set<string>();

/**
 * Opens the "file access" or "menu access" card when something the user asked for could not reach
 * that service on a C64 that otherwise answers, and the C64 reports the service switched off. Once
 * per service and C64 in a session, and never while a repair is checking the port it just switched on.
 */
export const noteServiceFailure = async (
  service: DeviceService,
  intent: string | undefined,
  error: unknown,
  readServices: ServiceStateReader = readServicesFromDevice,
): Promise<void> => {
  if (intent !== "user" || getConnectionHelpState().repairing || !isConnectFailure(error)) return;
  const { uniqueId } = getConnectedDeviceIdentity();
  if (!uniqueId) return;
  const key = `${uniqueId}:${service}`;
  if (shownFor.has(key) || checking.has(key)) return;
  checking.add(key);
  try {
    const switchedOff = (await readServices())[service] === false;
    if (!switchedOff) {
      logSetupJourney("info", "Connection setup", { step: "service-unavailable-not-off", service });
      return;
    }
    shownFor.add(key);
    logSetupJourney("info", "Connection setup", { step: "service-unavailable", service });
    openConnectionHelp(service === "ftp" ? "file-access-off" : "menu-access-off");
  } catch (readError) {
    addLog("warn", "Connection help could not read whether the service is switched on", {
      service,
      error: (readError as Error)?.message ?? String(readError),
      stack: (readError as Error)?.stack,
    });
  } finally {
    checking.delete(key);
  }
};

export const resetServiceFailureConnectionHelpForTests = () => {
  shownFor.clear();
  checking.clear();
};
