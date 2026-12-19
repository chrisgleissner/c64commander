/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import {
  getC64API,
  getDeviceHostFromBaseUrl,
  readC64APIConfigFromStorage,
  resolveStoredC64APITarget,
  type StoredC64APIConfig,
} from "@/lib/c64api";
import { boundedStep } from "@/lib/connection/boundedStep";
import { clearRuntimeArchiveOverride, setRuntimeArchiveOverride } from "@/lib/archive/demoOverride";
import {
  clearRuntimeFtpPasswordOverride,
  clearRuntimeFtpPortOverride,
  setRuntimeFtpPasswordOverride,
  setRuntimeFtpPortOverride,
} from "@/lib/ftp/ftpConfig";
import { clearRuntimeHvscBaseUrl, setRuntimeHvscBaseUrl } from "@/lib/hvsc/hvscReleaseService";
import { addLog } from "@/lib/logging";
import { stopMockServer } from "@/lib/mock/mockServer";

export const PASSWORD_UNREADABLE_MESSAGE = "Could not read the saved password. Try again or enter it again.";

export type StoredConfigRead = { config: StoredC64APIConfig; passwordUnreadable: boolean };

/** A password that cannot be read is logged and reported; the stored target stays usable for a retry. */
export const readStoredConfigForTransition = async (trigger: string): Promise<StoredConfigRead> => {
  try {
    return {
      config: await boundedStep("Reading the saved password", readC64APIConfigFromStorage()),
      passwordUnreadable: false,
    };
  } catch (error) {
    addLog("warn", "Saved password could not be read", {
      trigger,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    return { config: { ...resolveStoredC64APITarget(), password: undefined }, passwordUnreadable: true };
  }
};

export const clearDemoRouting = () => {
  clearRuntimeFtpPortOverride();
  clearRuntimeFtpPasswordOverride();
  clearRuntimeArchiveOverride();
  clearRuntimeHvscBaseUrl();
};

let demoServerStartedThisSession = false;
let demoServerStopping: Promise<void> = Promise.resolve();

export const isDemoServerStarted = () => demoServerStartedThisSession;
export const markDemoServerStarted = () => {
  demoServerStartedThisSession = true;
};
export const waitForDemoServerStop = () => demoServerStopping;

/** Cleanup after the connection moved on: it never throws and never changes where the API points. */
export const stopDemoServer = (): Promise<void> => {
  demoServerStopping = (async () => {
    try {
      await boundedStep("Stopping the simulated device", stopMockServer());
    } catch (error) {
      addLog("warn", "Failed to stop the simulated device", {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    } finally {
      demoServerStartedThisSession = false;
      clearDemoRouting();
    }
  })();
  return demoServerStopping;
};

/*
 * Point every service that has to follow the mock (FTP, the online archive, HVSC) at it, in one
 * place so no caller that makes the mock the active target can miss one. All of it is session
 * state: the user's own archive host and HVSC base URL stay untouched as settings.
 */
export const pointServicesAtMock = (baseUrl: string, ftpPort: number | null | undefined, token: string | null) => {
  if (ftpPort) setRuntimeFtpPortOverride(ftpPort);
  getC64API().setMockToken(token ?? undefined);
  setRuntimeFtpPasswordOverride(token);
  setRuntimeArchiveOverride({ host: getDeviceHostFromBaseUrl(baseUrl), token });
  // The archive is fetched by the native downloader, which cannot send the mock token, so the
  // demo release lives behind a per-boot secret path instead of a header. Without a token there
  // is no reachable release and HVSC keeps its ordinary "nothing installed" state.
  setRuntimeHvscBaseUrl(token ? `${baseUrl.replace(/\/+$/, "")}/hvsc/${token}/` : null);
};
