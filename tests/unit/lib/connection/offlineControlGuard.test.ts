/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

let connectionState = "OFFLINE_NO_DEMO";
vi.mock("@/lib/connection/connectionManager", () => ({
  getConnectionSnapshot: () => ({ state: connectionState }),
}));

import { saveStartupModeByUser } from "@/lib/appMode/appModeStore";
import { getConnectionDoctorSheet, resetConnectionDoctorSheetForTests } from "@/lib/connection/connectionDoctorSheet";
import { isNoC64Connected, openDoctorForOfflineControl } from "@/lib/connection/offlineControlGuard";
import { recordNetworkStatus, resetNetworkStatusWatchForTests } from "@/lib/connection/networkStatusWatch";

describe("offlineControlGuard", () => {
  beforeEach(() => {
    connectionState = "OFFLINE_NO_DEMO";
    resetConnectionDoctorSheetForTests();
    resetNetworkStatusWatchForTests();
    saveStartupModeByUser("default");
  });

  it("opens the doctor sheet when a control needs the C64 and none is connected", () => {
    expect(openDoctorForOfflineControl()).toBe(true);
    expect(getConnectionDoctorSheet()).toEqual({ open: true, situation: null });
  });

  it.each(["REAL_CONNECTED", "DEMO_ACTIVE"])("does nothing while the connection is %s", (state) => {
    connectionState = state;

    expect(openDoctorForOfflineControl()).toBe(false);
    expect(getConnectionDoctorSheet().open).toBe(false);
  });

  it("does nothing in SID Player, which has no C64 to need", () => {
    saveStartupModeByUser("sid-player");
    try {
      expect(isNoC64Connected()).toBe(false);
      expect(openDoctorForOfflineControl()).toBe(false);
    } finally {
      saveStartupModeByUser("default");
    }
  });

  it("does nothing while the first search is still running", () => {
    connectionState = "DISCOVERING";
    expect(openDoctorForOfflineControl()).toBe(false);
  });

  it("opens when the phone's network is known to be down, whatever the connection state says", () => {
    connectionState = "UNKNOWN";
    recordNetworkStatus({ online: false, supported: true, transport: "none" });

    expect(openDoctorForOfflineControl()).toBe(true);
  });

  it("keeps the situation the sheet was already opened with", () => {
    const sheet = getConnectionDoctorSheet;
    openDoctorForOfflineControl();
    const first = sheet();
    openDoctorForOfflineControl();
    expect(sheet()).toBe(first);
  });
});
