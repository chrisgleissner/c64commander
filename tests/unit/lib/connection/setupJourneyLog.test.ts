/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";
import { takeDeviceSnapshot } from "@/lib/connection/deviceServiceSnapshot";
import { logSetupJourney } from "@/lib/connection/setupJourneyLog";
import { resetDiagnosticsOverlayState, setDiagnosticsOverlayActive } from "@/lib/diagnostics/diagnosticsOverlayState";
import { addLog, clearLogs, getLogs } from "@/lib/logging";

describe("logSetupJourney", () => {
  beforeEach(() => {
    localStorage.clear();
    clearLogs();
    resetDiagnosticsOverlayState();
  });
  afterEach(() => resetDiagnosticsOverlayState());

  it("records a setup step while Diagnostics is open, where other info logs are held back", () => {
    setDiagnosticsOverlayActive(true);
    addLog("info", "Some background detail");
    logSetupJourney("info", "Connection setup", { step: "repair", phase: "write", ok: true });
    logSetupJourney("warn", "Connection setup: repair step failed", { phase: "port-check" });

    const messages = getLogs().map((entry) => entry.message);
    expect(messages).toContain("Connection setup");
    expect(messages).toContain("Connection setup: repair step failed");
    expect(messages).not.toContain("Some background detail");
  });

  it("leaves Diagnostics suppression in place after the step is recorded", () => {
    setDiagnosticsOverlayActive(true);
    logSetupJourney("info", "Connection setup", { step: "card-action" });
    addLog("info", "Logged after the step");
    expect(getLogs().map((entry) => entry.message)).not.toContain("Logged after the step");
  });

  it("keeps the device snapshot step when it is taken while Diagnostics is open", async () => {
    resetConnectionHelpStateForTests();
    setDiagnosticsOverlayActive(true);
    const response = {
      "Network Settings": { "FTP File Service": "Disabled", "Telnet Remote Menu Service": "Enabled" },
    };
    await takeDeviceSnapshot(
      { getCategory: async () => response },
      { host: "u64", product: "Ultimate 64 Elite", firmware: "3.15a" },
    );

    const snapshot = getLogs().find((entry) => entry.message === "Connection setup");
    expect(snapshot?.details).toMatchObject({ step: "device-snapshot", services: { ftp: false, telnet: true } });
  });
});
