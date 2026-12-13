/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const openConnectionDoctor = vi.fn();
vi.mock("@/lib/connection/connectionDoctorSheet", () => ({
  openConnectionDoctor: (...args: unknown[]) => openConnectionDoctor(...args),
}));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import { setConnectedDeviceIdentity } from "@/lib/connection/connectedDeviceIdentity";
import { recordRepairing, resetDoctorStateForTests } from "@/lib/connection/doctorState";
import { noteServiceFailure, resetServiceFailureDoctorForTests } from "@/lib/connection/serviceFailureDoctor";
import { TelnetError } from "@/lib/telnet/telnetTypes";

const connectTo = (uniqueId: string | null) =>
  setConnectedDeviceIdentity(
    uniqueId ? ({ unique_id: uniqueId } as Parameters<typeof setConnectedDeviceIdentity>[0]) : null,
  );

describe("noteServiceFailure", () => {
  beforeEach(() => {
    openConnectionDoctor.mockClear();
    resetDoctorStateForTests();
    resetServiceFailureDoctorForTests();
    connectTo("38C1BA");
  });

  it("opens the file access card when a file action cannot connect", () => {
    noteServiceFailure("ftp", "user", new Error("Failed to connect to /192.168.1.13:21"));
    expect(openConnectionDoctor).toHaveBeenCalledWith("file-access-off");
  });

  it("opens the menu access card for a Telnet connection failure", () => {
    noteServiceFailure("telnet", "user", new TelnetError("no session", "CONNECTION_FAILED"));
    expect(openConnectionDoctor).toHaveBeenCalledWith("menu-access-off");
  });

  it("shows each card once per C64, and again for another C64", () => {
    const refused = new Error("Connection refused");
    noteServiceFailure("ftp", "user", refused);
    noteServiceFailure("ftp", "user", refused);
    expect(openConnectionDoctor).toHaveBeenCalledTimes(1);
    connectTo("5D0464");
    noteServiceFailure("ftp", "user", refused);
    expect(openConnectionDoctor).toHaveBeenCalledTimes(2);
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
    expect(openConnectionDoctor).not.toHaveBeenCalled();
  });
});
