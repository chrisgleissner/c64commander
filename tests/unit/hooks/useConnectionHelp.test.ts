/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { deriveConnectionHelp, resolveConnectionHelpPlatform } from "@/hooks/useConnectionHelp";
import {
  getConnectionHelpState,
  recordManualHost,
  recordNetworkServices,
  recordProbeOutcome,
  recordStreamStartResult,
  recordStreamStopped,
  resetConnectionHelpStateForTests,
} from "@/lib/connection/connectionHelpState";

const derive = (overrides: Partial<Parameters<typeof deriveConnectionHelp>[0]> = {}, variantId = "c64commander") =>
  deriveConnectionHelp(
    {
      connectionHelp: getConnectionHelpState(),
      connection: { state: "OFFLINE_NO_DEMO", deviceInfo: null },
      savedDevices: [],
      selectedHost: "c64u",
      platform: "android",
      phoneNetwork: "wifi",
      wifiSettingsAvailable: true,
      options: {},
      ...overrides,
    },
    variantId,
  );

const noCable = Object.assign(new Error("HTTP 500"), {
  c64uHttpStatus: 500,
  c64uResponseBodyIsJson: true,
  c64uFirmwareErrors: ["No Operational Network Interface"],
});

describe("deriveConnectionHelp", () => {
  beforeEach(() => resetConnectionHelpStateForTests());

  it("diagnoses the selected host from its recorded probe outcome", () => {
    recordProbeOutcome("C64U", "refused", null);
    expect(derive().diagnosis.id).toBe("c64-remote-control-off");
  });

  it("ignores a probe recorded for another host", () => {
    recordProbeOutcome("192.0.2.77", "refused", null);
    expect(derive().facts.restOutcome).toBeUndefined();
  });

  it("prefers a host the user typed over the selected device", () => {
    recordProbeOutcome("192.168.1.1", "not-ultimate", null);
    recordManualHost("192.168.1.1");
    const result = derive({ connectionHelp: getConnectionHelpState() });
    expect(result.diagnosis.id).toBe("address-not-a-c64");
    expect(result.copy.lead).toContain("192.168.1.1");
  });

  it("treats a live connection as answering even before a probe was recorded", () => {
    expect(derive({ connection: { state: "REAL_CONNECTED", deviceInfo: null } }).diagnosis.id).toBe("all-good");
  });

  it("offers to finish setup once the snapshot shows file access off and the user was never asked", () => {
    recordNetworkServices("c64u", { wrc: true, ftp: false, telnet: false, dma: false, ident: false });
    const connected = {
      connection: { state: "REAL_CONNECTED" as const, deviceInfo: null },
      consent: "not-asked" as const,
    };
    expect(derive(connected).diagnosis.id).toBe("finish-setup");
    expect(derive({ ...connected, consent: "declined" }).diagnosis.id).toBe("all-good");
  });

  it("ignores a service snapshot while the device is not connected", () => {
    recordNetworkServices("c64u", { wrc: true, ftp: false, telnet: false, dma: false, ident: false });
    expect(derive({ consent: "not-asked" }).facts.servicesFromConfig).toBeUndefined();
  });

  it("reads a stream start failure only when asked to", () => {
    recordStreamStartResult("video", noCable);
    const connection = { state: "REAL_CONNECTED" as const, deviceInfo: { product: "C64 Ultimate" } as never };
    expect(derive({ connectionHelp: getConnectionHelpState(), connection }).diagnosis.id).toBe("all-good");
    expect(
      derive({ connectionHelp: getConnectionHelpState(), connection, options: { includeStreamStart: true } }).diagnosis
        .id,
    ).toBe("live-view-needs-cable");
  });

  it("reads a stream that stopped arriving only when asked to", () => {
    recordStreamStopped("audio", true);
    const connection = { state: "REAL_CONNECTED" as const, deviceInfo: { product: "C64 Ultimate" } as never };
    expect(derive({ connectionHelp: getConnectionHelpState(), connection }).diagnosis.id).toBe("all-good");
    expect(
      derive({ connectionHelp: getConnectionHelpState(), connection, options: { includeStreamStart: true } }).diagnosis
        .id,
    ).toBe("live-view-stream-stopped");
  });

  it("diagnoses a stream start refused by a firmware without the route", () => {
    recordStreamStartResult("video", Object.assign(new Error("HTTP 404"), { c64uHttpStatus: 404 }));
    const connection = { state: "REAL_CONNECTED" as const, deviceInfo: { product: "C64 Ultimate" } as never };
    expect(
      derive({ connectionHelp: getConnectionHelpState(), connection, options: { includeStreamStart: true } }).diagnosis
        .id,
    ).toBe("live-view-needs-firmware");
  });

  it("knows a saved device that answered before", () => {
    recordProbeOutcome("c64u", "timeout", null);
    const savedDevices = [{ host: "c64u", httpPort: 80, lastSuccessfulConnectionAt: "2026-12-01T10:00:00.000Z" }];
    expect(derive({ connectionHelp: getConnectionHelpState(), savedDevices }).diagnosis.id).toBe("c64-off-or-moved");
  });

  it("words the copy for the keypad edition", () => {
    recordProbeOutcome("c64u", "timeout", null);
    expect(derive({ connectionHelp: getConnectionHelpState() }, "c64u-remote").copy.steps[0]).toBe(
      [
        "Hold C= and press RESTORE to open the menu.",
        "If you see a list of files or drives instead, press the ← key at the top left once.",
        "Choose NETWORK SERVICES & TIMEZONE.",
      ].join("\n"),
    );
  });
});

describe("resolveConnectionHelpPlatform", () => {
  it.each([
    ["android", "android"],
    ["ios", "ios"],
    ["web", "web"],
    ["electron", "web"],
  ])("maps %s to %s", (platform, expected) => {
    expect(resolveConnectionHelpPlatform(platform)).toBe(expected);
  });
});
