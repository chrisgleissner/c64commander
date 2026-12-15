/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const addLogMock = vi.fn();
vi.mock("@/lib/logging", () => ({ addLog: (...args: unknown[]) => addLogMock(...args) }));

import {
  buildConnectionFacts,
  deviceFamilyFromProduct,
  isKnownGoodBefore,
  isMissingRouteError,
  noteDiagnosis,
  resetDiagnosisLogForTests,
  streamStartOutcomeFromError,
} from "@/lib/connection/connectionFacts";

const httpError = (status: number, body?: { json: boolean; errors?: string[] }) =>
  Object.assign(new Error(`HTTP ${status}`), {
    c64uHttpStatus: status,
    ...(body ? { c64uResponseBodyIsJson: body.json, c64uFirmwareErrors: body.errors ?? [] } : {}),
  });

const savedDevice = (host: string, lastSuccessfulConnectionAt: string | null) => ({
  host,
  httpPort: 80,
  lastSuccessfulConnectionAt,
});

describe("isKnownGoodBefore", () => {
  it("is true for a saved device that answered before", () => {
    expect(isKnownGoodBefore("192.0.2.5", [savedDevice("192.0.2.5", "2026-12-01T10:00:00.000Z")])).toBe(true);
  });

  it("is false for a saved device that never answered", () => {
    expect(isKnownGoodBefore("192.0.2.5", [savedDevice("192.0.2.5", null)])).toBe(false);
  });

  it("is false for a host that is not saved", () => {
    expect(isKnownGoodBefore("192.0.2.6", [savedDevice("192.0.2.5", "2026-12-01T10:00:00.000Z")])).toBe(false);
  });

  it("matches the host case-insensitively and with the default port written out", () => {
    expect(isKnownGoodBefore("C64U:80", [savedDevice("c64u", "2026-12-01T10:00:00.000Z")])).toBe(true);
  });

  it("is false without an attempted host", () => {
    expect(isKnownGoodBefore(undefined, [savedDevice("c64u", "2026-12-01T10:00:00.000Z")])).toBe(false);
  });
});

describe("streamStartOutcomeFromError", () => {
  it.each(["No Operational Network Interface", "Wired Ethernet link is down or has no IP address"])(
    "maps a 500 with %s to no-cable",
    (message) => {
      expect(streamStartOutcomeFromError(httpError(500, { json: true, errors: [message] }))).toBe("no-cable");
    },
  );

  it("maps a 500 with another firmware error to other", () => {
    expect(streamStartOutcomeFromError(httpError(500, { json: true, errors: ["Something else"] }))).toBe("other");
  });

  it("maps Network Host Resolve Error to phone-unreachable", () => {
    expect(streamStartOutcomeFromError(httpError(404, { json: true, errors: ["Network Host Resolve Error"] }))).toBe(
      "phone-unreachable",
    );
  });

  it("maps a resolve error that only names itself in the message to phone-unreachable", () => {
    expect(
      streamStartOutcomeFromError(new Error("Firmware rejected stream audio start: Network Host Resolve Error")),
    ).toBe("phone-unreachable");
  });

  it("maps a missing error to ok", () => {
    expect(streamStartOutcomeFromError(null)).toBe("ok");
  });

  it("maps a 404 without a JSON body, a firmware that lacks the stream route, to needs-firmware", () => {
    expect(streamStartOutcomeFromError(httpError(404, { json: false }))).toBe("needs-firmware");
    expect(streamStartOutcomeFromError(httpError(404))).toBe("needs-firmware");
  });

  it("maps a 404 that is the route answering with a JSON body to other", () => {
    expect(
      streamStartOutcomeFromError(httpError(404, { json: true, errors: ["Unrecognized stream name 'screen'"] })),
    ).toBe("other");
  });
});

describe("isMissingRouteError", () => {
  it("is true for a bare 404 without a JSON body", () => {
    expect(isMissingRouteError(httpError(404, { json: false }))).toBe(true);
  });

  it("is true for a 404 whose body was not recorded", () => {
    expect(isMissingRouteError(httpError(404))).toBe(true);
  });

  it("is false for a JSON 404", () => {
    expect(isMissingRouteError(httpError(404, { json: true, errors: ["Unrecognized stream name 'screen'"] }))).toBe(
      false,
    );
  });

  it("is false for other statuses and transport failures", () => {
    expect(isMissingRouteError(httpError(500, { json: false }))).toBe(false);
    expect(isMissingRouteError(new Error("Host unreachable"))).toBe(false);
  });
});

describe("deviceFamilyFromProduct", () => {
  it.each([
    ["C64 Ultimate", "c64u"],
    ["Ultimate 64 Elite", "u64"],
    ["Ultimate 64", "u64"],
    ["Ultimate II+L", "u2"],
    [undefined, "unknown"],
    ["Some router", "unknown"],
  ] as const)("maps %s to %s", (product, family) => {
    expect(deviceFamilyFromProduct(product)).toBe(family);
  });
});

describe("buildConnectionFacts", () => {
  it("combines the probe outcome, the saved-device history and the phone network", () => {
    const facts = buildConnectionFacts({
      platform: "android",
      phoneNetwork: "wifi",
      attemptedHost: "192.0.2.5",
      probe: { ok: false, deviceInfo: null, error: "Host unreachable", restOutcome: "refused" },
      savedDevices: [savedDevice("192.0.2.5", "2026-12-01T10:00:00.000Z")],
    });
    expect(facts).toEqual({
      platform: "android",
      phoneNetwork: "wifi",
      attemptedHost: "192.0.2.5",
      restOutcome: "refused",
      knownGoodBefore: true,
    });
  });

  it("takes the family from the probe identity and maps stream and route errors", () => {
    const facts = buildConnectionFacts({
      platform: "ios",
      probe: {
        ok: true,
        deviceInfo: { product: "C64 Ultimate", errors: [] } as never,
        error: null,
        restOutcome: "ok",
      },
      streamStartError: httpError(500, { json: true, errors: ["No Operational Network Interface"] }),
    });
    expect(facts).toMatchObject({
      restOutcome: "ok",
      deviceFamily: "c64u",
      streamStart: "no-cable",
    });
  });

  it("maps a stream start refused by a firmware without the route to needs-firmware", () => {
    expect(buildConnectionFacts({ platform: "web", streamStartError: httpError(404, { json: false }) })).toMatchObject({
      streamStart: "needs-firmware",
    });
  });

  it("carries a stream that stopped arriving, and leaves the fact out otherwise", () => {
    expect(buildConnectionFacts({ platform: "web", streamStopped: true })).toEqual({
      platform: "web",
      streamStopped: true,
    });
    expect(buildConnectionFacts({ platform: "web", streamStopped: false })).toEqual({ platform: "web" });
  });

  it("records discovery only when it ran", () => {
    expect(buildConnectionFacts({ platform: "android", discovery: { ran: true, count: 0 } })).toEqual({
      platform: "android",
      discoveryRan: true,
      discoveredCount: 0,
    });
    expect(buildConnectionFacts({ platform: "web" })).toEqual({ platform: "web" });
  });
});

describe("noteDiagnosis", () => {
  beforeEach(() => {
    addLogMock.mockReset();
    resetDiagnosisLogForTests();
  });

  it("logs a change of situation once and stays quiet while it holds", () => {
    noteDiagnosis({ id: "c64-not-answering", likely: [] });
    noteDiagnosis({ id: "c64-not-answering", likely: [] });
    noteDiagnosis({ id: "all-good", likely: [] });

    expect(addLogMock.mock.calls).toEqual([
      ["info", "Connection check", { situation: "c64-not-answering", likely: [] }],
      ["info", "Connection check", { situation: "all-good", likely: [] }],
    ]);
  });
});
