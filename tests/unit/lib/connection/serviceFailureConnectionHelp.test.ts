/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const openConnectionHelp = vi.fn();
const addLog = vi.fn();
vi.mock("@/lib/connection/connectionHelpSheet", () => ({
  openConnectionHelp: (...args: unknown[]) => openConnectionHelp(...args),
}));
vi.mock("@/lib/logging", () => ({ addLog: (...args: unknown[]) => addLog(...args) }));

import { setConnectedDeviceIdentity } from "@/lib/connection/connectedDeviceIdentity";
import { recordRepairing, resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";
import {
  noteServiceFailure,
  resetServiceFailureConnectionHelpForTests,
  type ServiceStateReader,
} from "@/lib/connection/serviceFailureConnectionHelp";
import { TelnetError } from "@/lib/telnet/telnetTypes";

const connectTo = (uniqueId: string | null) =>
  setConnectedDeviceIdentity(
    uniqueId ? ({ unique_id: uniqueId } as Parameters<typeof setConnectedDeviceIdentity>[0]) : null,
  );

const bothOff: ServiceStateReader = async () => ({ ftp: false, telnet: false });
const refused = new Error("Connection refused");

describe("noteServiceFailure", () => {
  beforeEach(() => {
    openConnectionHelp.mockClear();
    addLog.mockClear();
    resetConnectionHelpStateForTests();
    resetServiceFailureConnectionHelpForTests();
    connectTo("38C1BA");
  });

  it("opens the file access card when a file action cannot connect and the C64 says file access is off", async () => {
    await noteServiceFailure("ftp", "user", new Error("Failed to connect to /192.168.1.13:21"), bothOff);
    expect(openConnectionHelp).toHaveBeenCalledWith("file-access-off");
  });

  it("opens the menu access card for a Telnet connection failure when the C64 says menu access is off", async () => {
    await noteServiceFailure("telnet", "user", new TelnetError("no session", "CONNECTION_FAILED"), bothOff);
    expect(openConnectionHelp).toHaveBeenCalledWith("menu-access-off");
  });

  it("does not say a service is switched off when the C64 reports it on, or cannot say", async () => {
    await noteServiceFailure("ftp", "user", refused, async () => ({ ftp: true, telnet: false }));
    await noteServiceFailure("ftp", "user", refused, async () => ({ ftp: null, telnet: null }));
    expect(openConnectionHelp).not.toHaveBeenCalled();

    await noteServiceFailure("ftp", "user", refused, bothOff);
    expect(openConnectionHelp).toHaveBeenCalledWith("file-access-off");
  });

  it("opens nothing and logs a warning when the setting cannot be read", async () => {
    await noteServiceFailure("ftp", "user", refused, async () => {
      throw new Error("read failed");
    });
    expect(openConnectionHelp).not.toHaveBeenCalled();
    expect(addLog).toHaveBeenCalledWith(
      "warn",
      expect.stringContaining("could not read"),
      expect.objectContaining({ service: "ftp", error: "read failed" }),
    );
  });

  it("shows each card once per C64, and again for another C64", async () => {
    await noteServiceFailure("ftp", "user", refused, bothOff);
    await noteServiceFailure("ftp", "user", refused, bothOff);
    expect(openConnectionHelp).toHaveBeenCalledTimes(1);
    connectTo("5D0464");
    await noteServiceFailure("ftp", "user", refused, bothOff);
    expect(openConnectionHelp).toHaveBeenCalledTimes(2);
  });

  it("reads the setting once for failures that arrive together", async () => {
    const reader = vi.fn(bothOff);
    await Promise.all([
      noteServiceFailure("ftp", "user", refused, reader),
      noteServiceFailure("ftp", "user", refused, reader),
    ]);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(openConnectionHelp).toHaveBeenCalledTimes(1);
  });

  it("stays out of background work, other failures, a repair in progress and a C64 that is not connected", async () => {
    const reader = vi.fn(bothOff);
    await noteServiceFailure("ftp", "system", refused, reader);
    await noteServiceFailure("ftp", "user", new Error("550 No such file"), reader);
    recordRepairing(true);
    await noteServiceFailure("ftp", "user", refused, reader);
    recordRepairing(false);
    connectTo(null);
    await noteServiceFailure("ftp", "user", refused, reader);
    expect(reader).not.toHaveBeenCalled();
    expect(openConnectionHelp).not.toHaveBeenCalled();
  });

  it("does not take a connection that dropped after it was open for a service that is switched off", async () => {
    await noteServiceFailure("ftp", "user", new Error("Connection reset by peer"), bothOff);
    await noteServiceFailure("ftp", "user", new Error("Connection closed"), bothOff);
    await noteServiceFailure(
      "telnet",
      "user",
      new TelnetError("Read failed: connection closed", "CONNECTION_CLOSED"),
      bothOff,
    );
    expect(openConnectionHelp).not.toHaveBeenCalled();
  });
});
