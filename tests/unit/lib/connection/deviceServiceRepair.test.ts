/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getConnectionHelpState } from "@/lib/connection/connectionHelpState";

const hoisted = vi.hoisted(() => ({
  calls: [] as string[],
  everyCall: [] as string[],
  writeOptions: [] as unknown[],
  pingBehavior: { failTimes: 0 },
  telnetBehavior: { failTimes: 0 },
  telnetDisconnect: vi.fn(),
  onTelnetConnect: null as (() => void) | null,
  addLog: vi.fn(),
}));

vi.mock("@/lib/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logging")>()),
  addLog: hoisted.addLog,
}));

vi.mock("@/lib/ftp/ftpClient", () => ({
  pingFtp: vi.fn(async () => {
    hoisted.calls.push("ping ftp");
    if (hoisted.pingBehavior.failTimes > 0) {
      hoisted.pingBehavior.failTimes -= 1;
      throw new Error("connection refused");
    }
    return { ok: true };
  }),
}));

vi.mock("@/lib/telnet/telnetClient", () => ({
  createTelnetClient: vi.fn(() => ({
    connect: vi.fn(async () => {
      hoisted.calls.push("telnet connect");
      hoisted.onTelnetConnect?.();
      if (hoisted.telnetBehavior.failTimes > 0) {
        hoisted.telnetBehavior.failTimes -= 1;
        throw new Error("connection refused");
      }
    }),
    disconnect: hoisted.telnetDisconnect,
  })),
}));

vi.mock("@/lib/deviceInteraction/deviceInteractionManager", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/deviceInteraction/deviceInteractionManager")>()),
  withTelnetInteraction: async (_meta: unknown, handler: () => Promise<unknown>) => handler(),
}));

import { readServiceState, repairServices, type RepairApi } from "@/lib/connection/deviceServiceRepair";
import { savePersistConfigToFlash } from "@/lib/config/appSettings";
import { deriveFtpContributorHealth } from "@/lib/diagnostics/healthModel";
import { createActionContext } from "@/lib/tracing/actionTrace";
import { getTraceEvents, recordFtpOperation, resetTraceSession } from "@/lib/tracing/traceSession";
import {
  CONFIG_FLASH_SAVE_QUIET_MS,
  __resetConfigFlashPersistence,
  hasUnsavedConfigChanges,
  noteConfigWriteForFlash,
  noteConfigWritten,
  noteTransientConfigWritten,
} from "@/lib/config/configFlashPersistence";

const FTP_ITEM = "FTP File Service";
const TELNET_ITEM = "Telnet Remote Menu Service";
const FORBIDDEN_ITEMS = ["Web Remote Control Service", "Ultimate DMA Service", "Ultimate Ident Service"];
const PASSWORD = "hunter2-secret";
const HOST = "192.168.7.42";
const ITEM_NAMES = [FTP_ITEM, TELNET_ITEM];

type FakeOptions = {
  readBackValue?: (item: string) => string;
  throwOnWrite?: string;
  onCall?: (call: string) => void;
  infoUniqueId?: string | null;
  host?: string;
};

const createFakeApi = (options: FakeOptions = {}) => {
  const state = { host: options.host ?? HOST };
  const record = (call: string) => {
    hoisted.calls.push(call);
    options.onCall?.(call);
  };
  const itemOf = (item: string) => ITEM_NAMES.find((name) => item === name) ?? item;
  const api = {
    getDeviceHost: () => state.host,
    getPassword: () => PASSWORD,
    getCategory: vi.fn(async (category: string) => {
      record(`getCategory ${category}`);
      return {
        [category]: {
          items: {
            [FTP_ITEM]: { selected: "Enabled" },
            [TELNET_ITEM]: { selected: "Disabled" },
            "Network Password": { selected: PASSWORD },
          },
        },
        errors: [],
      };
    }),
    getConfigItem: vi.fn(async (category: string, item: string) => {
      record(`read ${itemOf(item)}`);
      const value = options.readBackValue?.(item) ?? "Enabled";
      return { [category]: { items: { [item]: { selected: value } } }, errors: [] };
    }),
    setConfigValue: vi.fn(async (_category: string, item: string, value: string, writeOptionsArg: unknown) => {
      record(`write ${itemOf(item)}=${value}`);
      hoisted.writeOptions.push(writeOptionsArg);
      if (options.throwOnWrite === item) throw new Error(`write rejected for ${PASSWORD} by ${state.host}`);
      noteConfigWriteForFlash(writeOptionsArg as Parameters<typeof noteConfigWriteForFlash>[0], async () => undefined);
      return { errors: [] };
    }),
    saveConfig: vi.fn(async () => {
      record("save");
      return { errors: [] };
    }),
    getInfo: vi.fn(async () => {
      record("info");
      return { unique_id: options.infoUniqueId ?? "AAAA" };
    }),
  };
  return { api: api as unknown as RepairApi, state };
};

const recordedCalls = () => [...hoisted.calls];
const retryNow = { portCheckRetryDelayMs: 0, portCheckStartDelayMs: 0 };

beforeEach(() => {
  resetTraceSession();
  hoisted.everyCall.push(...hoisted.calls);
  hoisted.calls.length = 0;
  hoisted.writeOptions.length = 0;
  hoisted.pingBehavior.failTimes = 0;
  hoisted.telnetBehavior.failTimes = 0;
  hoisted.telnetDisconnect.mockReset();
  hoisted.onTelnetConnect = null;
  hoisted.addLog.mockClear();
  __resetConfigFlashPersistence();
  savePersistConfigToFlash(false);
});

afterAll(() => {
  hoisted.everyCall.push(...hoisted.calls);
  expect(hoisted.everyCall.length).toBeGreaterThan(0);
  for (const forbidden of FORBIDDEN_ITEMS) {
    expect(hoisted.everyCall.filter((call) => call.includes(forbidden))).toEqual([]);
  }
});

it("clears a failed FTP read in live health when setup verifies the repaired service", async () => {
  const { api } = createFakeApi();
  const scope = { deviceId: null, host: HOST };
  recordFtpOperation(createActionContext("ftp.read", "user"), {
    operation: "read",
    hostname: HOST,
    path: "/file.sid",
    result: "failure",
    error: new Error("connection refused"),
  });
  expect(deriveFtpContributorHealth(getTraceEvents(), scope).problemCount).toBe(1);

  await expect(repairServices(api, { enable: ["ftp"], persist: true, ...retryNow })).resolves.toMatchObject({
    ok: true,
  });

  expect(deriveFtpContributorHealth(getTraceEvents(), scope)).toMatchObject({ state: "Healthy", problemCount: 0 });
});

describe("repairServices", () => {
  it("saves once when nothing else was pending, because its own writes are not a held playback override", async () => {
    const { api } = createFakeApi();
    const result = await repairServices(api, { enable: ["ftp", "telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toEqual({ ok: true, saved: true });
    expect(hoisted.calls.filter((call) => call === "save")).toHaveLength(1);
    expect(hasUnsavedConfigChanges()).toBe(false);
  });

  it("writes, reads back and port-checks each service in order, then saves exactly once", async () => {
    const { api } = createFakeApi();
    const result = await repairServices(api, { enable: ["ftp", "telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toEqual({ ok: true, saved: true });
    expect(recordedCalls()).toEqual([
      `write ${FTP_ITEM}=Enabled`,
      `read ${FTP_ITEM}`,
      "ping ftp",
      `write ${TELNET_ITEM}=Enabled`,
      `read ${TELNET_ITEM}`,
      "telnet connect",
      "save",
    ]);
    expect(recordedCalls().filter((call) => call === "save")).toHaveLength(1);
  });

  it("sends no save when persist is false", async () => {
    const { api } = createFakeApi();
    const result = await repairServices(api, {
      enable: ["ftp", "telnet"],
      persist: false,
      uniqueId: null,
      ...retryNow,
    });

    expect(result).toEqual({ ok: true, saved: false });
    expect(recordedCalls()).toEqual([
      `write ${FTP_ITEM}=Enabled`,
      `read ${FTP_ITEM}`,
      "ping ftp",
      `write ${TELNET_ITEM}=Enabled`,
      `read ${TELNET_ITEM}`,
      "telnet connect",
    ]);
  });

  it("repairs only the services requested", async () => {
    const { api } = createFakeApi();
    await repairServices(api, { enable: ["telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(recordedCalls()).toEqual([`write ${TELNET_ITEM}=Enabled`, `read ${TELNET_ITEM}`, "telnet connect", "save"]);
  });

  it("marks a repair in progress while it runs, so its own port checks do not open the service card", async () => {
    const { api } = createFakeApi();
    let repairingDuringSave = false;
    (api.saveConfig as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      repairingDuringSave = getConnectionHelpState().repairing;
    });
    await repairServices(api, { enable: ["ftp"], persist: true, uniqueId: null, ...retryNow });

    expect(repairingDuringSave).toBe(true);
    expect(getConnectionHelpState().repairing).toBe(false);
  });

  it("waits 2.5 s for the service to start listening before the first port check", async () => {
    vi.useFakeTimers();
    try {
      const { api } = createFakeApi();
      const repair = repairServices(api, {
        enable: ["telnet"],
        persist: false,
        uniqueId: null,
        portCheckRetryDelayMs: 0,
      });
      await vi.advanceTimersByTimeAsync(2499);
      expect(hoisted.calls).not.toContain("telnet connect");
      await vi.advanceTimersByTimeAsync(1);
      await expect(repair).resolves.toEqual({ ok: true, saved: false });
      expect(hoisted.calls.filter((call) => call === "telnet connect")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks every write as untracked, so it neither arms nor holds the automatic flash save", async () => {
    const { api } = createFakeApi();
    await repairServices(api, { enable: ["ftp", "telnet"], persist: false, uniqueId: null, ...retryNow });

    expect(hoisted.writeOptions).toHaveLength(2);
    for (const writeOptions of hoisted.writeOptions) {
      expect(writeOptions).toMatchObject({ __c64uUntrackedConfigWrite: true, __c64uIntent: "user" });
    }
    expect(hasUnsavedConfigChanges()).toBe(false);
  });

  it("stops after a failed read-back: later writes and the save are never sent", async () => {
    const { api } = createFakeApi({ readBackValue: () => "Disabled" });
    const result = await repairServices(api, { enable: ["ftp", "telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toMatchObject({ ok: false, failedStep: { service: "ftp", step: "read-back" } });
    expect(recordedCalls()).toEqual([`write ${FTP_ITEM}=Enabled`, `read ${FTP_ITEM}`]);
  });

  it("names the second service when only its read-back fails", async () => {
    const { api } = createFakeApi({ readBackValue: (item) => (item === TELNET_ITEM ? "Disabled" : "Enabled") });
    const result = await repairServices(api, { enable: ["ftp", "telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toMatchObject({ ok: false, failedStep: { service: "telnet", step: "read-back" } });
    expect(recordedCalls()).not.toContain("save");
  });

  it("saves nothing when the FTP port check never succeeds, after three attempts", async () => {
    hoisted.pingBehavior.failTimes = 99;
    const { api } = createFakeApi();
    const result = await repairServices(api, { enable: ["ftp", "telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toMatchObject({ ok: false, failedStep: { service: "ftp", step: "port-check" } });
    expect(recordedCalls()).toEqual([
      `write ${FTP_ITEM}=Enabled`,
      `read ${FTP_ITEM}`,
      "ping ftp",
      "ping ftp",
      "ping ftp",
    ]);
  });

  it("accepts a port that opens on the third attempt", async () => {
    hoisted.telnetBehavior.failTimes = 2;
    const { api } = createFakeApi();
    const result = await repairServices(api, { enable: ["telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toEqual({ ok: true, saved: true });
    expect(recordedCalls().filter((call) => call === "telnet connect")).toHaveLength(3);
    expect(recordedCalls().at(-1)).toBe("save");
  });

  it("saves nothing when the telnet port check fails", async () => {
    hoisted.telnetBehavior.failTimes = 99;
    const { api } = createFakeApi();
    const result = await repairServices(api, { enable: ["telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toMatchObject({ ok: false, failedStep: { service: "telnet", step: "port-check" } });
    expect(recordedCalls()).not.toContain("save");
    expect(hoisted.telnetDisconnect).toHaveBeenCalledTimes(3);
  });

  it("saves nothing and writes nothing more when a write throws", async () => {
    const { api } = createFakeApi({ throwOnWrite: FTP_ITEM });
    const result = await repairServices(api, { enable: ["ftp", "telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toMatchObject({ ok: false, failedStep: { service: "ftp", step: "write" } });
    expect(recordedCalls()).toEqual([`write ${FTP_ITEM}=Enabled`]);
  });

  it("aborts with device-changed when the connected device changes partway and sends nothing more", async () => {
    const holder: { state?: { host: string } } = {};
    const { api, state } = createFakeApi({
      onCall: (call) => {
        if (call === "ping ftp") return;
        if (call === `read ${FTP_ITEM}`) holder.state!.host = "10.9.9.9";
      },
    });
    holder.state = state;
    const result = await repairServices(api, { enable: ["ftp", "telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toMatchObject({ ok: false, failedStep: { service: "ftp", step: "device-changed" } });
    expect(recordedCalls()).toEqual([`write ${FTP_ITEM}=Enabled`, `read ${FTP_ITEM}`]);
  });

  it("reports device-changed when the host switches during a port check and the next call throws a plain error", async () => {
    const { api, state } = createFakeApi();
    hoisted.onTelnetConnect = () => {
      state.host = "10.9.9.9";
    };
    const result = await repairServices(api, { enable: ["telnet", "ftp"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toMatchObject({ ok: false, failedStep: { service: "ftp", step: "device-changed" } });
    expect(recordedCalls()).toEqual([`write ${TELNET_ITEM}=Enabled`, `read ${TELNET_ITEM}`, "telnet connect"]);
    expect(recordedCalls().some((call) => call.includes(FTP_ITEM) || call === "ping ftp" || call === "save")).toBe(
      false,
    );
  });

  it("keeps repairing when the host only changes form, by adding the default HTTP port", async () => {
    const holder: { state?: { host: string } } = {};
    const { api, state } = createFakeApi({
      onCall: (call) => {
        if (call === `read ${FTP_ITEM}`) holder.state!.host = `${HOST}:80`;
      },
    });
    holder.state = state;
    const result = await repairServices(api, { enable: ["ftp", "telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toEqual({ ok: true, saved: true });
    expect(recordedCalls()).toEqual([
      `write ${FTP_ITEM}=Enabled`,
      `read ${FTP_ITEM}`,
      "ping ftp",
      `write ${TELNET_ITEM}=Enabled`,
      `read ${TELNET_ITEM}`,
      "telnet connect",
      "save",
    ]);
  });

  it("aborts before writing when the target reports a different unique id", async () => {
    const { api } = createFakeApi({ infoUniqueId: "BBBB" });
    const result = await repairServices(api, { enable: ["telnet"], persist: true, uniqueId: "AAAA", ...retryNow });

    expect(result).toMatchObject({ ok: false, failedStep: { service: null, step: "device-changed" } });
    expect(recordedCalls()).toEqual(["info"]);
  });

  it("checks the unique id and then saves when it matches", async () => {
    const { api } = createFakeApi({ infoUniqueId: "AAAA" });
    const result = await repairServices(api, { enable: ["telnet"], persist: true, uniqueId: "AAAA", ...retryNow });

    expect(result).toEqual({ ok: true, saved: true });
    expect(recordedCalls().slice(-2)).toEqual(["info", "save"]);
  });

  it("reports a failed save as the save step", async () => {
    const { api } = createFakeApi();
    (api.saveConfig as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("flash busy"));
    const result = await repairServices(api, { enable: ["telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toMatchObject({ ok: false, failedStep: { service: null, step: "save" } });
  });

  it("runs a second concurrent request as the same repair so the save is sent once", async () => {
    const { api } = createFakeApi();
    const [first, second] = await Promise.all([
      repairServices(api, { enable: ["telnet"], persist: true, uniqueId: null, ...retryNow }),
      repairServices(api, { enable: ["telnet"], persist: true, uniqueId: null, ...retryNow }),
    ]);

    expect(first).toEqual({ ok: true, saved: true });
    expect(second).toBe(first);
    expect(recordedCalls().filter((call) => call === "save")).toHaveLength(1);
  });

  it("runs a concurrent request for a different service after the running one, instead of answering it with that result", async () => {
    const { api } = createFakeApi();
    const [files, menu] = await Promise.all([
      repairServices(api, { enable: ["ftp"], persist: true, uniqueId: null, ...retryNow }),
      repairServices(api, { enable: ["telnet"], persist: true, uniqueId: null, ...retryNow }),
    ]);

    expect(files).toEqual({ ok: true, saved: true });
    expect(menu).toEqual({ ok: true, saved: true });
    const calls = recordedCalls();
    expect(calls).toContain(`write ${TELNET_ITEM}=Enabled`);
    expect(calls.indexOf(`write ${TELNET_ITEM}=Enabled`)).toBeGreaterThan(calls.indexOf("save"));
  });

  it("runs the same repair for another C64 on that C64, instead of answering it with the running one", async () => {
    const { api, state } = createFakeApi();
    const first = repairServices(api, { enable: ["telnet"], persist: true, uniqueId: null, ...retryNow });
    state.host = "192.168.7.99";
    const second = repairServices(api, { enable: ["telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(second).not.toBe(first);
    await first;
    await expect(second).resolves.toEqual({ ok: true, saved: true });
  });

  it("drops a queued repair if the app switches devices before it starts", async () => {
    const { api, state } = createFakeApi();
    const options = { persist: false, uniqueId: null, ...retryNow };
    const first = repairServices(api, { enable: ["ftp"], ...options });
    const queued = repairServices(api, { enable: ["telnet"], ...options });
    state.host = "192.168.7.99";

    await first;
    await expect(queued).resolves.toMatchObject({ ok: false, failedStep: { step: "device-changed" } });
    expect(recordedCalls()).not.toContain(`write ${TELNET_ITEM}=Enabled`);
  });

  it("allows a new repair once the previous one finished", async () => {
    const { api } = createFakeApi();
    await repairServices(api, { enable: ["telnet"], persist: false, uniqueId: null, ...retryNow });
    await repairServices(api, { enable: ["telnet"], persist: false, uniqueId: null, ...retryNow });

    expect(recordedCalls().filter((call) => call.startsWith("write"))).toHaveLength(2);
  });

  it("logs a telnet port check that cannot disconnect with its stack, and still finishes the repair", async () => {
    hoisted.telnetDisconnect.mockRejectedValueOnce(new Error("socket already closed"));
    const { api } = createFakeApi();

    const result = await repairServices(api, { enable: ["telnet"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toMatchObject({ ok: true });
    expect(hoisted.addLog).toHaveBeenCalledWith(
      "warn",
      "Connection setup: telnet port check could not disconnect",
      expect.objectContaining({
        error: "socket already closed",
        stack: expect.stringContaining("socket already closed"),
      }),
    );
  });

  it("logs each step without the password or the host, and logs failures at warn", async () => {
    const { api } = createFakeApi({ throwOnWrite: FTP_ITEM });
    await repairServices(api, { enable: ["ftp"], persist: true, uniqueId: null, ...retryNow });

    const serialized = JSON.stringify(hoisted.addLog.mock.calls);
    expect(serialized).not.toContain(PASSWORD);
    expect(serialized).not.toContain(HOST);
    expect(hoisted.addLog).toHaveBeenCalledWith("info", "Connection setup", {
      step: "repair",
      service: "ftp",
      phase: "write",
      ok: false,
    });
    expect(hoisted.addLog.mock.calls.some(([level]) => level === "warn")).toBe(true);
  });

  it("redacts a host name, which the IPv4 pattern does not match, from logged messages and stacks", async () => {
    const { api } = createFakeApi({ throwOnWrite: FTP_ITEM, host: "c64u" });
    await repairServices(api, { enable: ["ftp"], persist: true, uniqueId: null, ...retryNow });

    const warning = hoisted.addLog.mock.calls.find(([level]) => level === "warn");
    expect(warning?.[2]).toMatchObject({ error: "write rejected for [redacted] by [redacted]" });
    expect(JSON.stringify(hoisted.addLog.mock.calls)).not.toContain("c64u");
    expect(JSON.stringify(hoisted.addLog.mock.calls)).not.toContain(PASSWORD);
  });

  it("redacts both the starting and the new host name when the device changes during the repair", async () => {
    const { api, state } = createFakeApi({ host: "c64u" });
    hoisted.onTelnetConnect = () => {
      state.host = "u64";
    };
    const result = await repairServices(api, { enable: ["telnet", "ftp"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toMatchObject({ ok: false, failedStep: { service: "ftp", step: "device-changed" } });
    const serialized = JSON.stringify(hoisted.addLog.mock.calls);
    expect(serialized).toContain("[redacted]");
    expect(serialized).not.toContain("c64u");
    expect(serialized).not.toContain("u64");
  });

  it("logs a successful step as ok", async () => {
    const { api } = createFakeApi();
    await repairServices(api, { enable: ["telnet"], persist: true, uniqueId: null, ...retryNow });

    for (const phase of ["write", "read-back", "port-check", "save"]) {
      expect(hoisted.addLog).toHaveBeenCalledWith("info", "Connection setup", {
        step: "repair",
        service: phase === "save" ? null : "telnet",
        phase,
        ok: true,
      });
    }
  });
});

describe("readServiceState", () => {
  it("reads Enabled as true and Disabled as false", async () => {
    const { api } = createFakeApi();
    await expect(readServiceState(api)).resolves.toEqual({ ftp: true, telnet: false });
  });

  it("reports an item the device does not list as null", async () => {
    const getCategory = vi.fn(async () => ({ "Network Settings": { items: {} }, errors: [] }));
    await expect(readServiceState({ getCategory })).resolves.toEqual({ ftp: null, telnet: null });
  });

  it("never writes the network password of the response into a log", async () => {
    const { api } = createFakeApi();
    await readServiceState(api);

    expect(JSON.stringify(hoisted.addLog.mock.calls)).not.toContain(PASSWORD);
  });

  it("reads from the single category endpoint bypassing the cache", async () => {
    const { api } = createFakeApi();
    await readServiceState(api);

    expect(api.getCategory).toHaveBeenCalledWith(
      "Network Settings",
      expect.objectContaining({ __c64uBypassCache: true }),
    );
  });
});

describe("repairServices and settings the user did not ask to keep", () => {
  const saveCalls = () => recordedCalls().filter((call) => call === "save");

  it("turns the service on without saving while a playback volume or mute override is held", async () => {
    noteTransientConfigWritten();
    const { api } = createFakeApi();

    const result = await repairServices(api, { enable: ["ftp"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toEqual({ ok: true, saved: false });
    expect(recordedCalls()).toContain("write FTP File Service=Enabled");
    expect(saveCalls()).toEqual([]);
  });

  it("turns the service on without saving when other changes are waiting and the user keeps changes temporary", async () => {
    noteConfigWritten(async () => undefined);
    const { api } = createFakeApi();

    const result = await repairServices(api, { enable: ["ftp"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toEqual({ ok: true, saved: false });
    expect(saveCalls()).toEqual([]);
  });

  it("saves when the user keeps every change anyway, and the pending automatic save is then done", async () => {
    savePersistConfigToFlash(true);
    noteConfigWritten(async () => undefined);
    const { api } = createFakeApi();

    const result = await repairServices(api, { enable: ["ftp"], persist: true, uniqueId: null, ...retryNow });

    expect(result).toEqual({ ok: true, saved: true });
    expect(saveCalls()).toEqual(["save"]);
    expect(hasUnsavedConfigChanges()).toBe(false);
  });

  it("holds an automatic save armed before the repair, so the repair's own save is the only one", async () => {
    vi.useFakeTimers();
    try {
      savePersistConfigToFlash(true);
      const automaticSave = vi.fn(async () => undefined);
      noteConfigWritten(automaticSave);
      const { api } = createFakeApi();
      const slowRead = api.getConfigItem.bind(api);
      api.getConfigItem = async (...args: Parameters<RepairApi["getConfigItem"]>) => {
        await new Promise((resolve) => setTimeout(resolve, CONFIG_FLASH_SAVE_QUIET_MS * 2));
        return slowRead(...args);
      };

      const repair = repairServices(api, { enable: ["ftp"], persist: true, uniqueId: null, ...retryNow });
      await vi.advanceTimersByTimeAsync(CONFIG_FLASH_SAVE_QUIET_MS * 4);
      const result = await repair;
      await vi.advanceTimersByTimeAsync(CONFIG_FLASH_SAVE_QUIET_MS * 4);

      expect(result).toEqual({ ok: true, saved: true });
      expect(saveCalls()).toEqual(["save"]);
      expect(automaticSave).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets a held automatic save go out after a repair that did not save", async () => {
    vi.useFakeTimers();
    try {
      savePersistConfigToFlash(true);
      const automaticSave = vi.fn(async () => undefined);
      noteConfigWritten(automaticSave);
      const { api } = createFakeApi();

      await Promise.all([
        repairServices(api, { enable: ["ftp"], persist: false, uniqueId: null, ...retryNow }),
        vi.advanceTimersByTimeAsync(CONFIG_FLASH_SAVE_QUIET_MS * 4),
      ]);
      await vi.advanceTimersByTimeAsync(CONFIG_FLASH_SAVE_QUIET_MS * 2);

      expect(automaticSave).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
