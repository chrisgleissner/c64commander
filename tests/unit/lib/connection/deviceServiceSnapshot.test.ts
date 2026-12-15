/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { InteractionCancelledError } from "@/lib/deviceInteraction/interactionScheduler";

const addLog = vi.fn();
vi.mock("@/lib/logging", () => ({ addLog: (...args: unknown[]) => addLog(...args) }));

import { getNetworkServices, resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";
import { takeDeviceSnapshot } from "@/lib/connection/deviceServiceSnapshot";

const networkSettings = (values: Record<string, string>) => ({
  "Network Settings": {
    items: Object.fromEntries(Object.entries(values).map(([name, selected]) => [name, { selected }])),
  },
  errors: [],
});

const FACTORY = {
  "Web Remote Control Service": "Enabled",
  "FTP File Service": "Disabled",
  "Telnet Remote Menu Service": "Disabled",
  "Ultimate DMA Service": "Disabled",
  "Ultimate Ident Service": "Disabled",
  "Network Password": "hunter2-secret",
};

const apiReturning = (values: Record<string, string>) => ({ getCategory: vi.fn(async () => networkSettings(values)) });

const journeyLogs = () => addLog.mock.calls.filter(([, message]) => message === "Connection setup");

describe("takeDeviceSnapshot", () => {
  beforeEach(() => {
    addLog.mockReset();
    resetConnectionHelpStateForTests();
  });

  it("reads the five services once and records them for the host", async () => {
    const api = apiReturning(FACTORY);
    await takeDeviceSnapshot(api, { host: "C64U", product: "C64 Ultimate", firmware: "1.1.0" });

    expect(api.getCategory).toHaveBeenCalledTimes(1);
    expect(api.getCategory).toHaveBeenCalledWith(
      "Network Settings",
      expect.objectContaining({ __c64uBypassCache: true }),
    );
    expect(getNetworkServices("c64u")).toEqual({ wrc: true, ftp: false, telnet: false, dma: false, ident: false });
  });

  it("logs family, firmware and service booleans, and never the password or host", async () => {
    await takeDeviceSnapshot(apiReturning(FACTORY), {
      host: "c64u-livingroom",
      product: "C64 Ultimate",
      firmware: "1.1.0",
    });

    expect(journeyLogs()).toEqual([
      [
        "info",
        "Connection setup",
        {
          step: "device-snapshot",
          family: "c64u",
          firmware: "1.1.0",
          services: { wrc: true, ftp: false, telnet: false, dma: false, ident: false },
        },
      ],
    ]);
    const serialized = JSON.stringify(addLog.mock.calls);
    expect(serialized).not.toContain("hunter2-secret");
    expect(serialized).not.toContain("c64u-livingroom");
  });

  it("logs a repeated identical snapshot only once", async () => {
    const context = { host: "c64u", product: "C64 Ultimate", firmware: "1.1.0" };
    await takeDeviceSnapshot(apiReturning(FACTORY), context);
    await takeDeviceSnapshot(apiReturning(FACTORY), context);
    expect(journeyLogs()).toHaveLength(1);

    await takeDeviceSnapshot(apiReturning({ ...FACTORY, "FTP File Service": "Enabled" }), context);
    expect(journeyLogs()).toHaveLength(2);
    expect(getNetworkServices("c64u")?.ftp).toBe(true);
  });

  it("reads the flat category shape a real Ultimate 64 Elite returns", async () => {
    const realResponse = {
      "Network Settings": {
        "Host Name": "Ultimate-64-Elite-F83C87",
        "Network Password": "hunter2-secret",
        "Ultimate Ident Service": "Enabled",
        "Ultimate DMA Service": "Enabled",
        "Telnet Remote Menu Service": "Disabled",
        "FTP File Service": "Enabled",
        "Web Remote Control Service": "Enabled",
      },
      errors: [],
    };
    await takeDeviceSnapshot(
      { getCategory: vi.fn(async () => realResponse) },
      {
        host: "u64",
        product: "Ultimate 64 Elite",
        firmware: "3.15a",
      },
    );
    expect(getNetworkServices("u64")).toEqual({ wrc: true, ftp: true, telnet: false, dma: true, ident: true });
  });

  it("records an unknown value as null rather than guessing", async () => {
    const { "Ultimate Ident Service": _omitted, ...withoutIdent } = FACTORY;
    await takeDeviceSnapshot(apiReturning({ ...withoutIdent, "FTP File Service": "Maybe" }), {
      host: "u2",
      product: "Ultimate-II+",
      firmware: "3.14a",
    });
    expect(getNetworkServices("u2")).toEqual({ wrc: true, ftp: null, telnet: false, dma: false, ident: null });
  });

  it("logs a failed read with its stack and records nothing", async () => {
    const failure = new Error("readCategory failed");
    const api = { getCategory: vi.fn(async () => Promise.reject(failure)) };
    await takeDeviceSnapshot(api, { host: "c64u", product: "C64 Ultimate", firmware: "1.1.0" });

    expect(getNetworkServices("c64u")).toBeNull();
    expect(addLog).toHaveBeenCalledWith(
      "warn",
      "Connection setup: device snapshot failed",
      expect.objectContaining({ error: "readCategory failed", stack: failure.stack }),
    );
  });
  it("logs a read cancelled by a device switch or going offline at info, not as a failure", async () => {
    const aborted = Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
    const cancelled = new InteractionCancelledError(
      "rest queued task cancelled: transition-offline",
      "transition-offline",
    );
    for (const error of [aborted, cancelled]) {
      await takeDeviceSnapshot(
        { getCategory: vi.fn(async () => Promise.reject(error)) },
        {
          host: "c64u",
          product: "C64 Ultimate",
          firmware: "1.1.0",
        },
      );
    }
    expect(addLog).not.toHaveBeenCalledWith("warn", expect.anything(), expect.anything());
    expect(addLog).toHaveBeenCalledWith("info", "Connection setup: device snapshot skipped", {
      reason: "The operation was aborted",
    });
  });
});
