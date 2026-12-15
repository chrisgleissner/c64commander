/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { buildDiagnosticsZipData, sanitizeDiagnosticsExportPayload } from "@/lib/diagnostics/diagnosticsExport";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

describe("setup journey diagnostics export", () => {
  const logs = [
    {
      id: "1",
      level: "info",
      message: "Connection setup",
      timestamp: "2026-12-13T10:00:00.000Z",
      details: { step: "first-launch" },
    },
    {
      id: "2",
      level: "info",
      message: "Connection setup",
      timestamp: "2026-12-13T10:00:01.000Z",
      details: { step: "discovery", count: 0 },
    },
    {
      id: "3",
      level: "info",
      message: "Connection setup",
      timestamp: "2026-12-13T10:00:02.000Z",
      details: {
        step: "manual-connect",
        outcome: "refused",
        password: "hunter2-secret",
      },
    },
    {
      id: "4",
      level: "info",
      message: "Connection setup",
      timestamp: "2026-12-13T10:00:03.000Z",
      details: {
        step: "device-snapshot",
        family: "c64u",
        firmware: "1.1.0",
        unique_id: "5D0464",
        mac: "02:15:41:F8:3C:87",
        ftp: false,
        telnet: false,
      },
    },
    {
      id: "5",
      level: "warn",
      message: "Connection setup: repair step failed",
      timestamp: "2026-12-13T10:00:04.000Z",
      details: {
        step: "repair",
        error: "port check failed",
      },
    },
  ];

  const serialized = () => JSON.stringify(sanitizeDiagnosticsExportPayload(logs));

  it("keeps the setup journey steps", () => {
    const output = serialized();

    for (const value of [
      "first-launch",
      "discovery",
      "manual-connect",
      "refused",
      "device-snapshot",
      "c64u",
      "1.1.0",
      "repair",
    ]) {
      expect(output).toContain(value);
    }
  });

  it("drops the password, unique_id and MAC wherever they appear", () => {
    const output = serialized();

    for (const value of ["hunter2-secret", "5D0464", "02:15:41:F8:3C:87"]) {
      expect(output).not.toContain(value);
    }
    expect(output).not.toMatch(/"(password|unique_id|mac)"/);
  });

  it("drops the camel-case and nested spellings of those keys too", () => {
    const output = JSON.stringify(
      sanitizeDiagnosticsExportPayload({
        supplemental: [
          { device: { uniqueId: "5D0464", macAddress: "02:15", networkPassword: "pw", Network_Password: "pw2" } },
        ],
      }),
    );
    expect(output).toBe('{"supplemental":[{"device":{}}]}');
  });

  it("keeps keys that only contain those words", () => {
    const output = JSON.stringify(sanitizeDiagnosticsExportPayload({ passwordRequired: true, machine: "c64u" }));
    expect(output).toBe('{"passwordRequired":true,"machine":"c64u"}');
  });

  it("leaves none of them in any file of the shared archive, the supplemental file included", () => {
    const archive = unzipSync(
      buildDiagnosticsZipData(
        "all",
        {
          "error-logs": [],
          logs,
          traces: [],
          actions: [],
          supplemental: { connectedDevice: { unique_id: "5D0464", mac: "02:15:41:F8:3C:87" } },
        },
        "2026-12-13-1000-00Z",
      ),
    );
    const everything = Object.values(archive).map(strFromU8).join("\n");
    expect(everything).toContain("device-snapshot");
    for (const value of ["hunter2-secret", "5D0464", "02:15:41:F8:3C:87"]) {
      expect(everything).not.toContain(value);
    }
  });
});
