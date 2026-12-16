/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { flashSaveWouldAlsoKeep, holdArmedConfigSave, notePersistedToFlash } from "@/lib/config/configFlashPersistence";
import type { C64API } from "@/lib/c64api";
import { logSetupJourney } from "@/lib/connection/setupJourneyLog";
import { stripPortFromDeviceHost } from "@/lib/c64api/hostConfig";
import { getConnectedDeviceIdentity } from "@/lib/connection/connectedDeviceIdentity";
import { extractConfigValue } from "@/lib/config/configValueExtractor";
import { getConfigCategoryItems } from "@/lib/config/validateConfigWrite";
import { withTelnetInteraction, type InteractionIntent } from "@/lib/deviceInteraction/deviceInteractionManager";
import { isSameDiskDeviceHost } from "@/lib/disks/diskDeviceIdentity";
import { bindCallsToDevice } from "@/lib/disks/deviceBoundCalls";
import { getStoredFtpPort } from "@/lib/ftp/ftpConfig";
import { pingFtp } from "@/lib/ftp/ftpClient";
import { recordRepairing } from "@/lib/connection/connectionHelpState";
import { createTelnetClient } from "@/lib/telnet/telnetClient";
import { getStoredTelnetPort } from "@/lib/telnet/telnetConfig";
import { createActionContext } from "@/lib/tracing/actionTrace";
import { recordFtpOperation } from "@/lib/tracing/traceSession";

export type RepairService = "ftp" | "telnet";
export type RepairStepName = "write" | "read-back" | "port-check" | "save" | "device-changed";
export type RepairResult =
  | { ok: true; saved: boolean }
  | {
      ok: false;
      failedStep: { service: RepairService | null; step: RepairStepName };
      error: unknown;
      verified: RepairService[];
    };

export type ServiceState = { ftp: boolean | null; telnet: boolean | null };

export type RepairApi = Pick<
  C64API,
  "getCategory" | "getConfigItem" | "setConfigValue" | "saveConfig" | "getInfo" | "getDeviceHost" | "getPassword"
>;

export type RepairOptions = {
  enable: readonly RepairService[];
  persist: boolean;
  /** The unique id the repair started on; defaults to the connected device's. Compared again before the save. */
  uniqueId?: string | null;
  portCheckRetryDelayMs?: number;
  portCheckStartDelayMs?: number;
};

const NETWORK_SETTINGS = "Network Settings";
const SERVICE_ITEMS: Record<RepairService, string> = {
  ftp: "FTP File Service",
  telnet: "Telnet Remote Menu Service",
};
const ENABLED = "Enabled";
const PORT_CHECK_ATTEMPTS = 3;
const DEFAULT_PORT_CHECK_RETRY_DELAY_MS = 1000;
// The listeners open after the item already reads back Enabled: 1.90-1.95 s after the PUT on an
// Ultimate 64 Elite (3.15a), 1.44-1.45 s on a C64 Ultimate (1.2.1), FTP and Telnet alike.
const DEFAULT_PORT_CHECK_START_DELAY_MS = 2500;
const PORT_CHECK_CONNECT_TIMEOUT_MS = 3000;
const REPAIR_INTENT: InteractionIntent = "user";
const USER_REQUEST = { __c64uIntent: REPAIR_INTENT } as const;
const REPAIR_WRITE = { __c64uUntrackedConfigWrite: true, __c64uIntent: REPAIR_INTENT } as const;
const FRESH_USER_READ = { __c64uBypassCache: true, __c64uIntent: REPAIR_INTENT } as const;

export const readServiceState = async (
  api: Pick<RepairApi, "getCategory">,
  intent: InteractionIntent = REPAIR_INTENT,
): Promise<ServiceState> => {
  const response = await api.getCategory(NETWORK_SETTINGS, { __c64uBypassCache: true, __c64uIntent: intent });
  const items = getConfigCategoryItems(response, NETWORK_SETTINGS);
  const stateOf = (service: RepairService): boolean | null => {
    const item = items[SERVICE_ITEMS[service]];
    if (item === undefined) return null;
    const value = extractConfigValue(item);
    if (value === ENABLED) return true;
    return value === "Disabled" ? false : null;
  };
  return { ftp: stateOf("ftp"), telnet: stateOf("telnet") };
};

class DeviceChangedError extends Error {
  constructor() {
    super("The connected device changed during the repair; nothing more was sent.");
    this.name = "DeviceChangedError";
  }
}

class StepFailure extends Error {
  constructor(
    readonly service: RepairService | null,
    readonly step: RepairStepName,
    readonly cause: unknown,
  ) {
    super(`Repair step ${step} failed`);
    this.name = "StepFailure";
  }
}

const IPV4_PATTERN = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g;

const redact = (text: string, secrets: readonly (string | null | undefined)[]): string =>
  secrets
    .filter((secret): secret is string => Boolean(secret))
    .reduce((acc, secret) => acc.split(secret).join("[redacted]"), text.replace(IPV4_PATTERN, "[redacted]"));

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const checkTelnetPort = async (host: string, port: number): Promise<void> => {
  const transport = createTelnetClient({ connectTimeoutMs: PORT_CHECK_CONNECT_TIMEOUT_MS });
  const action = {
    correlationId: `repair-telnet-${Date.now()}`,
    origin: "user" as const,
    name: "connection-help.repair-telnet",
    componentName: "DeviceServiceRepair",
  };
  try {
    await withTelnetInteraction({ actionId: "connection-help-repair", intent: REPAIR_INTENT, action, host, port }, () =>
      transport.connect(host, port),
    );
  } finally {
    try {
      await transport.disconnect();
    } catch (error) {
      logSetupJourney("warn", "Connection setup: telnet port check could not disconnect", {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    }
  }
};

type RunningRepair = { key: string; result: Promise<RepairResult> };

let running: RunningRepair | null = null;

/** A second request for the same repair shares the running one; a different repair waits for it to finish. */
export const repairServices = (api: RepairApi, options: RepairOptions): Promise<RepairResult> => {
  const startHost = api.getDeviceHost();
  const startUniqueId =
    options.uniqueId !== undefined ? options.uniqueId : (getConnectedDeviceIdentity().uniqueId ?? null);
  const key = JSON.stringify([startHost, startUniqueId, [...options.enable].sort(), options.persist]);
  if (running?.key === key) return running.result;
  const previous = running?.result;
  const run = async () => {
    const releaseArmedSave = holdArmedConfigSave();
    try {
      return await runRepair(api, options, startHost, startUniqueId);
    } finally {
      releaseArmedSave();
    }
  };
  recordRepairing(true);
  const result = (previous ? previous.then(run, run) : run()).finally(() => {
    if (running?.result !== result) return;
    running = null;
    recordRepairing(false);
  });
  running = { key, result };
  return result;
};

const runRepair = async (
  api: RepairApi,
  options: RepairOptions,
  startHost: string,
  startUniqueId: string | null,
): Promise<RepairResult> => {
  const keptBeforeRepair = flashSaveWouldAlsoKeep();
  const password = api.getPassword();
  const retryDelayMs = options.portCheckRetryDelayMs ?? DEFAULT_PORT_CHECK_RETRY_DELAY_MS;
  const startDelayMs = options.portCheckStartDelayMs ?? DEFAULT_PORT_CHECK_START_DELAY_MS;
  const boundApi = bindCallsToDevice(api, startHost, () => api.getDeviceHost(), "repairing network services");
  const portHost = stripPortFromDeviceHost(startHost);

  const hasDeviceChanged = () => {
    const host = api.getDeviceHost();
    return host !== startHost && !isSameDiskDeviceHost(host, startHost);
  };
  const assertSameDevice = () => {
    if (hasDeviceChanged()) throw new DeviceChangedError();
  };

  const verifyDevice = async () => {
    assertSameDevice();
    if (startUniqueId) {
      const info = await boundApi.getInfo(FRESH_USER_READ);
      if (info.unique_id && info.unique_id !== startUniqueId) throw new DeviceChangedError();
      assertSameDevice();
    }
  };

  const logStep = (service: RepairService | null, phase: RepairStepName | "save", ok: boolean, error?: unknown) => {
    logSetupJourney("info", "Connection setup", { step: "repair", service, phase, ok });
    if (ok) return;
    const failure = error instanceof Error ? error : new Error(String(error));
    logSetupJourney("warn", "Connection setup: repair step failed", {
      service,
      phase,
      error: redact(failure.message, [startHost, api.getDeviceHost(), password]),
      stack: redact(failure.stack ?? "", [startHost, api.getDeviceHost(), password]),
    });
  };

  const runStep = async (service: RepairService | null, step: RepairStepName, action: () => Promise<void>) => {
    try {
      await action();
      logStep(service, step, true);
    } catch (error) {
      const changed = error instanceof DeviceChangedError || hasDeviceChanged();
      const failedStep = changed ? "device-changed" : step;
      logStep(service, failedStep, false, error);
      throw new StepFailure(service, failedStep, error);
    }
  };

  const checkPort = async (service: RepairService) => {
    let lastError: unknown;
    await sleep(startDelayMs);
    for (let attempt = 1; attempt <= PORT_CHECK_ATTEMPTS; attempt += 1) {
      assertSameDevice();
      try {
        if (service === "ftp") {
          const port = getStoredFtpPort();
          const result = await pingFtp({
            host: portHost,
            port,
            password,
            connectTimeoutMs: PORT_CHECK_CONNECT_TIMEOUT_MS,
            __c64uIntent: REPAIR_INTENT,
          });
          if (!result.ok) throw new Error("File service did not confirm access");
          assertSameDevice();
          // The authenticated ping already verified recovery from the file service outage.
          recordFtpOperation(createActionContext("connection-help.verify-file-access", REPAIR_INTENT), {
            operation: "ping",
            command: "NOOP",
            hostname: portHost,
            port,
            path: "/",
            result: "success",
            error: null,
          });
        } else {
          await checkTelnetPort(portHost, getStoredTelnetPort());
        }
        return;
      } catch (error) {
        lastError = error;
        if (attempt < PORT_CHECK_ATTEMPTS) await sleep(retryDelayMs);
      }
    }
    throw lastError;
  };

  const verified: RepairService[] = [];
  try {
    if (options.enable.length > 0 && (startUniqueId || hasDeviceChanged())) {
      await runStep(null, "write", verifyDevice);
    }
    for (const service of new Set(options.enable)) {
      const item = SERVICE_ITEMS[service];
      await runStep(service, "write", async () => {
        await boundApi.setConfigValue(NETWORK_SETTINGS, item, ENABLED, REPAIR_WRITE);
      });
      await runStep(service, "read-back", async () => {
        const response = await boundApi.getConfigItem(NETWORK_SETTINGS, item, FRESH_USER_READ);
        const value = extractConfigValue(getConfigCategoryItems(response, NETWORK_SETTINGS)[item]);
        if (value !== ENABLED) throw new Error(`The device did not keep ${item} enabled (reads ${String(value)})`);
      });
      await runStep(service, "port-check", () => checkPort(service));
      verified.push(service);
    }
    const keepsOtherChanges = keptBeforeRepair ?? flashSaveWouldAlsoKeep();
    if (options.persist && keepsOtherChanges) {
      logSetupJourney("info", "Connection setup", { step: "repair-save-skipped", reason: keepsOtherChanges });
      return { ok: true, saved: false };
    }
    if (options.persist) {
      await runStep(null, "save", async () => {
        await verifyDevice();
        await boundApi.saveConfig(USER_REQUEST);
        notePersistedToFlash();
      });
    }
    return { ok: true, saved: options.persist };
  } catch (error) {
    if (error instanceof StepFailure) {
      return { ok: false, failedStep: { service: error.service, step: error.step }, error: error.cause, verified };
    }
    throw error;
  }
};
