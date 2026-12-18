/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { diagnoseConnection, type ConnectionFacts, type SituationId } from "@/lib/connection/connectionHelp";

type Row = [label: string, facts: Partial<ConnectionFacts>, id: SituationId, likely: SituationId[]];

const ROWS: Row[] = [
  [
    "1 cellular + timeout",
    { phoneNetwork: "cellular", restOutcome: "timeout" },
    "phone-off-network",
    ["c64-not-answering"],
  ],
  [
    "2 vpn + timeout: a VPN can still reach the home network",
    { phoneNetwork: "vpn", restOutcome: "timeout" },
    "c64-not-answering",
    [],
  ],
  ["3 no network", { phoneNetwork: "none" }, "phone-off-network", []],
  [
    "3a Wi-Fi without internet that the app does not use, timeout",
    { phoneNetwork: "wifi-unused", restOutcome: "timeout" },
    "wifi-not-used",
    ["c64-not-answering"],
  ],
  [
    "3b Wi-Fi without internet that the app does not use, but REST ok",
    { phoneNetwork: "wifi-unused", restOutcome: "ok" },
    "all-good",
    [],
  ],
  [
    "3c Wi-Fi without internet that the app uses, timeout: the C64 is what does not answer",
    { phoneNetwork: "wifi-no-internet", restOutcome: "timeout" },
    "c64-not-answering",
    [],
  ],
  [
    "3d Wi-Fi without internet that the app uses, known good before: switched off or a new address",
    { phoneNetwork: "wifi-no-internet", restOutcome: "timeout", knownGoodBefore: true },
    "c64-off-or-moved",
    ["phone-off-network"],
  ],
  [
    "3e Ethernet without internet that the app does not use, timeout",
    { phoneNetwork: "ethernet-unused", restOutcome: "timeout" },
    "wifi-not-used",
    ["c64-not-answering"],
  ],
  [
    "3f Ethernet without internet that the app uses, timeout: the C64 is what does not answer",
    { phoneNetwork: "ethernet-no-internet", restOutcome: "timeout" },
    "c64-not-answering",
    [],
  ],
  ["4 cellular but REST ok", { phoneNetwork: "cellular", restOutcome: "ok" }, "all-good", []],
  [
    "4a refused, known good before",
    { restOutcome: "refused", knownGoodBefore: true },
    "c64-forgot-settings",
    ["c64-remote-control-off"],
  ],
  [
    "4b timeout on wifi, known good before: switched off or a new address",
    { restOutcome: "timeout", phoneNetwork: "wifi", knownGoodBefore: true },
    "c64-off-or-moved",
    ["phone-off-network"],
  ],
  [
    "4c no route, known good before: switched off or a new address",
    { restOutcome: "no-route", phoneNetwork: "wifi", knownGoodBefore: true },
    "c64-off-or-moved",
    ["phone-off-network"],
  ],
  ["5 refused", { restOutcome: "refused" }, "c64-remote-control-off", ["address-not-a-c64"]],
  ["6 timeout on wifi", { restOutcome: "timeout", phoneNetwork: "wifi" }, "c64-not-answering", []],
  ["7 no-route", { restOutcome: "no-route" }, "c64-not-answering", ["phone-off-network"]],
  ["8 dns", { restOutcome: "dns" }, "c64-not-answering", []],
  ["9 discovery found nothing", { discoveryRan: true, discoveredCount: 0 }, "c64-not-answering", []],
  ["10 not an Ultimate", { restOutcome: "not-ultimate" }, "address-not-a-c64", []],
  ["11 auth", { restOutcome: "auth" }, "password-needed", []],
  [
    "12 ftp off, consent not asked",
    { restOutcome: "ok", servicesFromConfig: { ftp: false }, consent: "not-asked" },
    "finish-setup",
    [],
  ],
  [
    "13 ftp off, declined, feature needs ftp",
    { restOutcome: "ok", servicesFromConfig: { ftp: false }, consent: "declined", featureNeeds: "ftp" },
    "file-access-off",
    [],
  ],
  ["14 declined, no feature need", { restOutcome: "ok", consent: "declined" }, "all-good", []],
  [
    "15 ftp refused, feature needs ftp",
    { restOutcome: "ok", ftp: "refused", featureNeeds: "ftp" },
    "file-access-off",
    [],
  ],
  [
    "16 telnet refused, feature needs telnet",
    { restOutcome: "ok", telnet: "refused", featureNeeds: "telnet" },
    "menu-access-off",
    [],
  ],
  [
    "17 stream no cable on c64u",
    { restOutcome: "ok", streamStart: "no-cable", deviceFamily: "c64u" },
    "live-view-needs-cable",
    [],
  ],
  [
    "18 stream phone unreachable",
    { restOutcome: "ok", streamStart: "phone-unreachable" },
    "live-view-phone-unreachable",
    [],
  ],
  [
    "18a stream start refused by a firmware without the route",
    { restOutcome: "ok", streamStart: "needs-firmware", deviceFamily: "c64u" },
    "live-view-needs-firmware",
    [],
  ],
  [
    "18b stream stopped arriving",
    { restOutcome: "ok", streamStopped: true, deviceFamily: "c64u" },
    "live-view-stream-stopped",
    [],
  ],
  [
    "18c a refused start explains more than a later stop",
    { restOutcome: "ok", streamStart: "no-cable", streamStopped: true },
    "live-view-needs-cable",
    [],
  ],
  ["19 stream no cable on u2", { restOutcome: "ok", streamStart: "no-cable", deviceFamily: "u2" }, "all-good", []],
  ["21 everything fine", { restOutcome: "ok" }, "all-good", []],
];

// Boundaries the implementation revealed beyond the specified table.
const ADDED_ROWS: Row[] = [
  [
    "A1 a refusal through a VPN means the C64 was reached",
    { phoneNetwork: "vpn", restOutcome: "refused", knownGoodBefore: true },
    "c64-forgot-settings",
    ["c64-remote-control-off"],
  ],
  [
    "A2 cellular but the C64 asked for a password",
    { phoneNetwork: "cellular", restOutcome: "auth" },
    "password-needed",
    [],
  ],
  [
    "A3 discovery found nothing but a host was attempted",
    { discoveryRan: true, discoveredCount: 0, attemptedHost: "c64u", restOutcome: "refused" },
    "c64-remote-control-off",
    ["address-not-a-c64"],
  ],
  ["A4 discovery found devices", { discoveryRan: true, discoveredCount: 2 }, "all-good", []],
  ["A5 unknown transport failure", { restOutcome: "unknown" }, "c64-not-answering", []],
  ["A6 other HTTP failure on /v1/info", { restOutcome: "http-error" }, "c64-not-answering", []],
  [
    "A7 both services on, consent not asked: nothing to offer",
    { restOutcome: "ok", servicesFromConfig: { ftp: true, telnet: true }, consent: "not-asked" },
    "all-good",
    [],
  ],
  [
    "A8 telnet off, consent not asked",
    { restOutcome: "ok", servicesFromConfig: { ftp: true, telnet: false }, consent: "not-asked" },
    "finish-setup",
    [],
  ],
  [
    "A9 both services on, consent accepted",
    { restOutcome: "ok", servicesFromConfig: { ftp: true, telnet: true }, consent: "accepted" },
    "all-good",
    [],
  ],
  [
    "A10 telnet off in config, declined, feature needs telnet",
    { restOutcome: "ok", servicesFromConfig: { telnet: false }, consent: "declined", featureNeeds: "telnet" },
    "menu-access-off",
    [],
  ],
  ["A11 ftp refused but no feature needs it", { restOutcome: "ok", ftp: "refused" }, "all-good", []],
  [
    "A12 stream no cable on u64",
    { restOutcome: "ok", streamStart: "no-cable", deviceFamily: "u64" },
    "live-view-needs-cable",
    [],
  ],
  [
    "A13 stream phone unreachable on u2",
    { restOutcome: "ok", streamStart: "phone-unreachable", deviceFamily: "u2" },
    "all-good",
    [],
  ],
  [
    "A13a stream needing firmware on u2",
    { restOutcome: "ok", streamStart: "needs-firmware", deviceFamily: "u2" },
    "all-good",
    [],
  ],
  ["A13b stream stopped on u2", { restOutcome: "ok", streamStopped: true, deviceFamily: "u2" }, "all-good", []],
  [
    "A13c stream stopped while the C64 itself does not answer",
    { restOutcome: "timeout", phoneNetwork: "wifi", streamStopped: true },
    "c64-not-answering",
    [],
  ],
  [
    "A13d a stream start that went through, and nothing stopped",
    { restOutcome: "ok", streamStart: "ok", streamStopped: false },
    "all-good",
    [],
  ],
  [
    "A15 no-route without a known phone network, known good before: switched off or a new address",
    { restOutcome: "no-route", knownGoodBefore: true },
    "c64-off-or-moved",
    ["phone-off-network"],
  ],
];

describe("diagnoseConnection truth table", () => {
  it.each([...ROWS, ...ADDED_ROWS])("%s", (_label, facts, id, likely) => {
    expect(diagnoseConnection({ platform: "android", ...facts })).toEqual({ id, likely });
  });

  it("never returns more than two likely alternatives", () => {
    for (const [, facts] of [...ROWS, ...ADDED_ROWS]) {
      expect(diagnoseConnection({ platform: "android", ...facts }).likely.length).toBeLessThanOrEqual(2);
    }
  });
});
