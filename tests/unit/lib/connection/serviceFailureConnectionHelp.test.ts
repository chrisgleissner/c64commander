/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const openConnectionHelp = vi.fn();
vi.mock("@/lib/connection/connectionHelpSheet", () => ({
  openConnectionHelp: (...args: unknown[]) => openConnectionHelp(...args),
}));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import { setConnectedDeviceIdentity } from "@/lib/connection/connectedDeviceIdentity";
import { recordRepairing, resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";
import {
  noteServiceFailure,
  resetServiceFailureConnectionHelpForTests,
} from "@/lib/connection/serviceFailureConnectionHelp";
import { TelnetError } from "@/lib/telnet/telnetTypes";

const connectTo = (uniqueId: string | null) =>
  setConnectedDeviceIdentity(
    uniqueId ? ({ unique_id: uniqueId } as Parameters<typeof setConnectedDeviceIdentity>[0]) : null,
  );

describe("noteServiceFailure", () => {
  beforeEach(() => {
    openConnectionHelp.mockClear();
    resetConnectionHelpStateForTests();
    resetServiceFailureConnectionHelpForTests();
    connectTo("38C1BA");
  });

  it("opens the file access card when a file action cannot connect", () => {
    noteServiceFailure("ftp", "user", new Error("Failed to connect to /192.168.1.13:21"));
    expect(openConnectionHelp).toHaveBeenCalledWith("file-access-off");
  });

  it("opens the menu access card for a Telnet connection failure", () => {
    noteServiceFailure("telnet", "user", new TelnetError("no session", "CONNECTION_FAILED"));
    expect(openConnectionHelp).toHaveBeenCalledWith("menu-access-off");
  });

  it("shows each card once per C64, and again for another C64", () => {
    const refused = new Error("Connection refused");
    noteServiceFailure("ftp", "user", refused);
    noteServiceFailure("ftp", "user", refused);
    expect(openConnectionHelp).toHaveBeenCalledTimes(1);
    connectTo("5D0464");
    noteServiceFailure("ftp", "user", refused);
    expect(openConnectionHelp).toHaveBeenCalledTimes(2);
  });

  it("stays out of background work, other failures, a repair in progress and a C64 that is not connected", () => {
    const refused = new Error("Connection refused");
    noteServiceFailure("ftp", "system", refused);
    noteServiceFailure("ftp", "user", new Error("550 No such file"));
    recordRepairing(true);
    noteServiceFailure("ftp", "user", refused);
    recordRepairing(false);
    connectTo(null);
    noteServiceFailure("ftp", "user", refused);
    expect(openConnectionHelp).not.toHaveBeenCalled();
  });
  it("does not take a connection that dropped after it was open for a service that is switched off", () => {
    noteServiceFailure("ftp", "user", new Error("Connection reset by peer"));
    noteServiceFailure("ftp", "user", new Error("Connection closed"));
    noteServiceFailure("telnet", "user", new TelnetError("Read failed: connection closed", "CONNECTION_CLOSED"));
    expect(openConnectionHelp).not.toHaveBeenCalled();
  });
});
