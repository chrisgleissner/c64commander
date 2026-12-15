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
import { getConnectionHelpSheet, resetConnectionHelpSheetForTests } from "@/lib/connection/connectionHelpSheet";
import { isNoC64Connected, openConnectionHelpForOfflineControl } from "@/lib/connection/offlineControlGuard";
import { recordNetworkStatus, resetNetworkStatusWatchForTests } from "@/lib/connection/networkStatusWatch";

describe("offlineControlGuard", () => {
  beforeEach(() => {
    connectionState = "OFFLINE_NO_DEMO";
    resetConnectionHelpSheetForTests();
    resetNetworkStatusWatchForTests();
    saveStartupModeByUser("default");
  });

  it("opens the connection help sheet when a control needs the C64 and none is connected", () => {
    expect(openConnectionHelpForOfflineControl()).toBe(true);
    expect(getConnectionHelpSheet()).toEqual({ open: true, situation: null, fallback: "c64-not-answering" });
  });

  it.each(["REAL_CONNECTED", "DEMO_ACTIVE"])("does nothing while the connection is %s", (state) => {
    connectionState = state;

    expect(openConnectionHelpForOfflineControl()).toBe(false);
    expect(getConnectionHelpSheet().open).toBe(false);
  });

  it("does nothing in SID Player, which has no C64 to need", () => {
    saveStartupModeByUser("sid-player");
    try {
      expect(isNoC64Connected()).toBe(false);
      expect(openConnectionHelpForOfflineControl()).toBe(false);
    } finally {
      saveStartupModeByUser("default");
    }
  });

  it("does nothing while the first search is still running", () => {
    connectionState = "DISCOVERING";
    expect(openConnectionHelpForOfflineControl()).toBe(false);
  });

  it("opens when the phone's network is known to be down, whatever the connection state says", () => {
    connectionState = "UNKNOWN";
    recordNetworkStatus({ online: false, supported: true, transport: "none" });

    expect(openConnectionHelpForOfflineControl()).toBe(true);
  });

  it("keeps the situation the sheet was already opened with", () => {
    const sheet = getConnectionHelpSheet;
    openConnectionHelpForOfflineControl();
    const first = sheet();
    openConnectionHelpForOfflineControl();
    expect(sheet()).toBe(first);
  });
});
