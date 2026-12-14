import { describe, expect, it, vi } from "vitest";
import {
  deriveAppContributorHealth,
  deriveConnectivityState,
  deriveFtpContributorHealth,
  deriveLastFtpActivity,
  deriveLastRestActivity,
  deriveLastTelnetActivity,
  derivePrimaryProblem,
  deriveRestContributorHealth,
  deriveTelnetContributorHealth,
  eventMatchesDeviceScope,
  getBadgeAriaLabel,
  getBadgeGuidanceLabel,
  getBadgeLabel,
  getBadgeTextContract,
  getContributorSupportingPhrase,
  HEALTH_GLYPHS,
  rollUpHealth,
  selectPreferredBadgeHealth,
  type ContributorHealth,
  type ContributorKey,
} from "@/lib/diagnostics/healthModel";
import type { TraceEvent } from "@/lib/tracing/types";

// Helper to build a minimal TraceEvent at a given offset from now
const makeEvent = (type: TraceEvent["type"], offsetMs: number, data: Record<string, unknown> = {}): TraceEvent => ({
  id: `evt-${Math.random().toString(36).slice(2)}`,
  timestamp: new Date(Date.now() - offsetMs).toISOString(),
  relativeMs: offsetMs,
  type,
  origin: "system",
  correlationId: "test-corr",
  data: {
    lifecycleState: "foreground",
    sourceKind: null,
    localAccessMode: null,
    trackInstanceId: null,
    playlistItemId: null,
    ...data,
  },
});

// ──────────────────────────────────────────────────────────────────────────────
// deriveConnectivityState
// ──────────────────────────────────────────────────────────────────────────────
describe("deriveConnectivityState", () => {
  it("maps REAL_CONNECTED → Online", () => {
    expect(deriveConnectivityState("REAL_CONNECTED")).toBe("Online");
  });

  it("maps DEMO_ACTIVE → Demo", () => {
    expect(deriveConnectivityState("DEMO_ACTIVE")).toBe("Demo");
  });

  it("maps OFFLINE_NO_DEMO → Offline", () => {
    expect(deriveConnectivityState("OFFLINE_NO_DEMO")).toBe("Offline");
  });

  it("maps OFFLINE_NO_DEMO with a Password-required probe error → Auth (HARD10-007)", () => {
    expect(deriveConnectivityState("OFFLINE_NO_DEMO", true)).toBe("Auth");
    // Only the auth sub-case flips; a non-auth offline stays Offline.
    expect(deriveConnectivityState("OFFLINE_NO_DEMO", false)).toBe("Offline");
    // authRequired only matters for the offline state.
    expect(deriveConnectivityState("REAL_CONNECTED", true)).toBe("Online");
  });

  it("maps DISCOVERING → Checking", () => {
    expect(deriveConnectivityState("DISCOVERING")).toBe("Checking");
  });

  it("maps UNKNOWN → Not yet connected", () => {
    expect(deriveConnectivityState("UNKNOWN")).toBe("Not yet connected");
  });

  it("maps unknown string → Not yet connected", () => {
    expect(deriveConnectivityState("WHATEVER")).toBe("Not yet connected");
  });

  it("SPM-ERR-02 SID Player maps offline to the SID Player state", () => {
    expect(deriveConnectivityState("OFFLINE_NO_DEMO", false, false, true)).toBe("SID Player");
    expect(deriveConnectivityState("OFFLINE_NO_DEMO", true, false, true)).toBe("SID Player");
    expect(deriveConnectivityState("OFFLINE_NO_DEMO", false, false, false)).toBe("Offline");
  });

  it("SPM-ERR-02 rollUpHealth reports Idle in SID Player whatever the contributors say", () => {
    const failing = { state: "Unhealthy", problemCount: 5, totalOperations: 5, failedOperations: 5 } as const;
    expect(rollUpHealth({ App: failing, REST: failing, FTP: failing, TELNET: failing } as never, "SID Player")).toBe(
      "Idle",
    );
  });

  it("SPM-ERR-02 the SID Player badge reads SID Player with no severity glyph, count or status word", () => {
    for (const profile of ["compact", "medium", "expanded"] as const) {
      const contract = getBadgeTextContract("Unhealthy", "SID Player", 4, profile, "◆");
      expect(contract).toEqual({ leadingLabel: "SID Player", glyph: "", countLabel: null, trailingLabel: null });
    }
    expect(getBadgeLabel("Idle", "SID Player", 0, "compact", "○")).toBe("SID Player");
    expect(getBadgeAriaLabel("Idle", "SID Player", 0)).toBe("SID Player");
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// HEALTH_GLYPHS
// ──────────────────────────────────────────────────────────────────────────────
describe("getBadgeTextContract Auth state (HARD10-007)", () => {
  it("labels the password-rejected device distinctly from a plain offline one", () => {
    const expanded = getBadgeTextContract("Unavailable", "Auth", 0, "expanded", "◌");
    expect(expanded.leadingLabel).toBe("Password");
    expect(expanded.trailingLabel).toBe("Password required");

    const medium = getBadgeTextContract("Unavailable", "Auth", 0, "medium", "◌");
    expect(medium.trailingLabel).toBe("Password required");

    const compact = getBadgeTextContract("Unavailable", "Auth", 0, "compact", "◌");
    expect(compact.trailingLabel).toBeNull();

    // Plain offline keeps its own (misleading-for-auth) wording.
    const offline = getBadgeTextContract("Unavailable", "Offline", 0, "expanded", "◌");
    expect(offline.trailingLabel).toBe("Device not reachable");
  });
});

describe("HEALTH_GLYPHS", () => {
  it("has a distinct glyph for each health state", () => {
    const glyphs = Object.values(HEALTH_GLYPHS);
    expect(new Set(glyphs).size).toBe(glyphs.length);
  });

  it("contains exactly 5 states", () => {
    expect(Object.keys(HEALTH_GLYPHS)).toHaveLength(5);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// deriveRestContributorHealth
// ──────────────────────────────────────────────────────────────────────────────
describe("deriveRestContributorHealth", () => {
  it("returns Idle when no REST events exist", () => {
    expect(deriveRestContributorHealth([])).toMatchObject({ state: "Idle", problemCount: 0 });
  });

  it("returns Healthy when all REST responses succeed", () => {
    const events = [
      makeEvent("rest-response", 60_000, { status: 200 }),
      makeEvent("rest-response", 30_000, { status: 201 }),
    ];
    expect(deriveRestContributorHealth(events)).toMatchObject({ state: "Healthy", problemCount: 0 });
  });

  it("returns Unhealthy when at least one failure follows the latest success", () => {
    // F-DIAG-2: REST trims from the LATEST success (mirroring FTP/TELNET).
    // After trim, the window is [latest_success, fail, fail, ...]. With ≥1 fail,
    // the ratio is ≥50% → Unhealthy. (Degraded ratio range is unreachable post-trim,
    // matching the existing FTP/TELNET semantics — recovery is binary.)
    const events = [
      makeEvent("rest-response", 60_000, { status: 200 }),
      makeEvent("rest-response", 50_000, { status: 200 }),
      makeEvent("rest-response", 40_000, { status: 200 }),
      makeEvent("rest-response", 30_000, { status: 500 }),
    ];
    expect(deriveRestContributorHealth(events)).toMatchObject({ state: "Unhealthy", problemCount: 1 });
  });

  it("returns Unhealthy when ≥50% of REST responses fail", () => {
    const events = [
      makeEvent("rest-response", 60_000, { status: 500 }),
      makeEvent("rest-response", 50_000, { status: 500 }),
    ];
    expect(deriveRestContributorHealth(events)).toMatchObject({ state: "Unhealthy", problemCount: 2 });
  });

  it("ignores REST events outside the 5-minute window", () => {
    const oldEvent = makeEvent("rest-response", 6 * 60_000, { status: 500 }); // 6 min old
    expect(deriveRestContributorHealth([oldEvent])).toMatchObject({ state: "Idle" });
  });

  it("treats REST response with error string as failed", () => {
    const events = [makeEvent("rest-response", 30_000, { status: 200, error: "timeout" })];
    expect(deriveRestContributorHealth(events)).toMatchObject({ state: "Unhealthy", problemCount: 1 });
  });

  it("does not count expected optional config metadata misses as REST failures", () => {
    const events = [
      makeEvent("rest-response", 60_000, {
        method: "GET",
        path: "/v1/configs/Audio%20Mixer/Missing%20Optional%20Item",
        status: 404,
        error: "HTTP 404",
        expectedFailure: true,
      }),
      makeEvent("rest-response", 30_000, { method: "GET", path: "/v1/info", status: 200 }),
    ];
    expect(deriveRestContributorHealth(events)).toMatchObject({
      state: "Healthy",
      problemCount: 0,
      totalOperations: 1,
      failedOperations: 0,
    });
  });

  it("returns Healthy when failure ratio is below 20%", () => {
    // 1 of 7 ≈ 14.3% — below 20% threshold → Healthy (not Degraded)
    const events = [
      makeEvent("rest-response", 60_000, { status: 200 }),
      makeEvent("rest-response", 55_000, { status: 200 }),
      makeEvent("rest-response", 50_000, { status: 200 }),
      makeEvent("rest-response", 45_000, { status: 200 }),
      makeEvent("rest-response", 40_000, { status: 500 }),
      makeEvent("rest-response", 35_000, { status: 200 }),
      makeEvent("rest-response", 30_000, { status: 200 }),
    ];
    expect(deriveRestContributorHealth(events)).toMatchObject({ state: "Healthy" });
  });

  it("ignores pre-connection REST failures once a later REST response succeeds", () => {
    // F-DIAG-2: REST now trims from the LATEST success (mirroring FTP/TELNET),
    // so the window is reduced to just the most recent success event.
    const events = [
      makeEvent("rest-response", 90_000, { status: null, error: "Device not ready for requests" }),
      makeEvent("rest-response", 80_000, { status: null, error: "Device not ready for requests" }),
      makeEvent("rest-response", 70_000, { status: 200 }),
      makeEvent("rest-response", 60_000, { status: 200 }),
    ];
    expect(deriveRestContributorHealth(events)).toMatchObject({
      state: "Healthy",
      problemCount: 0,
      totalOperations: 1,
      failedOperations: 0,
    });
  });

  // F-DIAG-2 — REST contributor window symmetry with FTP/TELNET.
  it("recovers to Healthy after a transient failure when the latest event is a success", () => {
    // [fail, fail, success, fail, success] sorted ascending — latest success is index 4;
    // window trims to [success], so contributor is Healthy with totalOperations=1.
    const events = [
      makeEvent("rest-response", 90_000, { status: 500 }),
      makeEvent("rest-response", 80_000, { status: 500 }),
      makeEvent("rest-response", 70_000, { status: 200 }),
      makeEvent("rest-response", 60_000, { status: 500 }),
      makeEvent("rest-response", 50_000, { status: 200 }),
    ];
    expect(deriveRestContributorHealth(events)).toMatchObject({
      state: "Healthy",
      problemCount: 0,
      totalOperations: 1,
      failedOperations: 0,
    });
  });

  it("returns Unhealthy when consecutive failures occur after the latest success", () => {
    // [success, fail, fail, fail] — latest success is the first event, window keeps all 4.
    // 3 failures / 4 total = 75% → Unhealthy.
    const events = [
      makeEvent("rest-response", 60_000, { status: 200 }),
      makeEvent("rest-response", 40_000, { status: 500 }),
      makeEvent("rest-response", 30_000, { status: 500 }),
      makeEvent("rest-response", 20_000, { status: 500 }),
    ];
    expect(deriveRestContributorHealth(events)).toMatchObject({
      state: "Unhealthy",
      problemCount: 3,
      totalOperations: 4,
      failedOperations: 3,
    });
  });

  it("ignores expected cancellation REST responses from device-switch aborts", () => {
    const events = [
      makeEvent("rest-response", 50_000, { status: null, error: "signal is aborted without reason" }),
      makeEvent("rest-response", 40_000, { status: null, error: "The operation was aborted" }),
      makeEvent("rest-response", 30_000, { status: 200 }),
    ];
    expect(deriveRestContributorHealth(events)).toMatchObject({
      state: "Healthy",
      problemCount: 0,
      totalOperations: 1,
      failedOperations: 0,
    });
  });

  it("treats event with non-numeric status as success (status becomes null)", () => {
    // status is not a number → status = null → not counted as failed
    const events = [makeEvent("rest-response", 30_000, { status: "200" })];
    expect(deriveRestContributorHealth(events)).toMatchObject({ state: "Healthy", problemCount: 0 });
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// deriveFtpContributorHealth
// ──────────────────────────────────────────────────────────────────────────────
describe("deriveFtpContributorHealth", () => {
  it("returns Idle when no FTP events exist", () => {
    expect(deriveFtpContributorHealth([])).toMatchObject({ state: "Idle", problemCount: 0 });
  });

  it("returns Healthy when all FTP operations succeed", () => {
    const events = [makeEvent("ftp-operation", 30_000, { result: "success" })];
    expect(deriveFtpContributorHealth(events)).toMatchObject({ state: "Healthy", problemCount: 0 });
  });

  it("returns Unhealthy when ≥50% FTP operations fail", () => {
    const events = [
      makeEvent("ftp-operation", 60_000, { result: "failure" }),
      makeEvent("ftp-operation", 50_000, { result: "failure" }),
    ];
    expect(deriveFtpContributorHealth(events)).toMatchObject({ state: "Unhealthy", problemCount: 2 });
  });

  it("treats FTP event with error string as failed", () => {
    const events = [makeEvent("ftp-operation", 30_000, { result: "success", error: "connection reset" })];
    expect(deriveFtpContributorHealth(events)).toMatchObject({ state: "Unhealthy" });
  });

  it("ignores pre-success FTP failures even when events arrive out of timestamp order", () => {
    const events = [
      makeEvent("ftp-operation", 5_000, { result: "success" }),
      makeEvent("ftp-operation", 60_000, { result: "failure", error: "connection reset" }),
      makeEvent("ftp-operation", 30_000, { result: "failure", error: "timeout" }),
    ];

    expect(deriveFtpContributorHealth(events)).toMatchObject({
      state: "Healthy",
      problemCount: 0,
      totalOperations: 1,
      failedOperations: 0,
    });
  });

  it("treats FTP event with non-string result but error string as failed", () => {
    // result is not a string (missing) → null; hasError is true → counted as failed
    const events = [makeEvent("ftp-operation", 30_000, { error: "timeout" })];
    expect(deriveFtpContributorHealth(events)).toMatchObject({ state: "Unhealthy", problemCount: 1 });
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// deriveAppContributorHealth
// ──────────────────────────────────────────────────────────────────────────────
describe("deriveAppContributorHealth", () => {
  it("returns Idle when no error events", () => {
    expect(deriveAppContributorHealth([])).toMatchObject({ state: "Idle", problemCount: 0 });
  });

  // F-DIAG-3 — Severity uses recent (last 60 s) errors so an isolated old
  // error does not pin the contributor to Degraded for 5 minutes.
  it("returns Degraded for 1–4 RECENT error events", () => {
    const events = [makeEvent("error", 30_000)];
    expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Degraded", problemCount: 1 });
  });

  it("returns Idle when the only error is outside the recent 60 s window", () => {
    // 4 m 30 s ago — within the 5-min window but not within the recency window.
    const events = [makeEvent("error", 4 * 60_000 + 30_000)];
    expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Idle", problemCount: 0 });
  });

  it("does not count expected errors as app health failures", () => {
    const events = [makeEvent("error", 30_000, { isExpected: true })];
    expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Idle", problemCount: 0 });
  });

  it("does not count pre-connection request gating errors as app health failures", () => {
    const events = [makeEvent("error", 30_000, { message: "Device not ready for requests" })];
    expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Idle", problemCount: 0 });
  });

  it("does not count expected device-switch cancellation as an app health failure", () => {
    const events = [makeEvent("error", 30_000, { message: "Cancelled by saved-device switch" })];
    expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Idle", problemCount: 0 });
  });

  it("returns Unhealthy for ≥5 RECENT error events", () => {
    const events = Array.from({ length: 5 }, (_, i) => makeEvent("error", (i + 1) * 5_000));
    expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Unhealthy", problemCount: 5 });
  });

  it("ignores error events outside the 5-minute window", () => {
    const old = makeEvent("error", 6 * 60_000);
    expect(deriveAppContributorHealth([old])).toMatchObject({ state: "Idle" });
  });

  describe("device communication errors followed by a successful device operation", () => {
    const noAnswerError = (offsetMs: number) =>
      makeEvent("error", offsetMs, {
        message: "The C64 did not answer within 3 s",
        errorCategory: "timeout",
        failureClass: "network-transient",
      });
    const restOk = (offsetMs: number, path = "/v1/info") =>
      makeEvent("rest-response", offsetMs, { method: "GET", path, status: 200 });

    it("does not count a did-not-answer error that a successful REST response followed 2 s later", () => {
      const events = [noAnswerError(10_000), restOk(8_000)];
      expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Idle", problemCount: 0 });
    });

    it("counts a did-not-answer error when no successful device operation followed it", () => {
      const events = [noAnswerError(10_000)];
      expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Degraded", problemCount: 1 });
    });

    it("counts a did-not-answer error when the successful REST response came before it", () => {
      const events = [restOk(12_000), noAnswerError(10_000)];
      expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Degraded", problemCount: 1 });
    });

    it("counts a did-not-answer error when the only later REST response was a failure", () => {
      const events = [noAnswerError(10_000), makeEvent("rest-response", 8_000, { status: 503 })];
      expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Degraded", problemCount: 1 });
    });

    it("does not count a network-category error that a successful FTP operation followed", () => {
      const events = [
        makeEvent("error", 10_000, { message: "Failed to fetch", errorCategory: "network", failureClass: "unknown" }),
        makeEvent("ftp-operation", 8_000, { result: "success" }),
      ];
      expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Idle", problemCount: 0 });
    });

    it("does not count a network-transient error that a successful Telnet operation followed", () => {
      const events = [
        makeEvent("error", 10_000, { message: "boom", errorCategory: "unknown", failureClass: "network-transient" }),
        makeEvent("telnet-operation", 8_000, { result: "success" }),
      ];
      expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Idle", problemCount: 0 });
    });

    it("still counts a non-communication error that a successful REST response followed", () => {
      const events = [
        makeEvent("error", 10_000, {
          message: "Cannot read properties of undefined",
          errorCategory: "unknown",
          failureClass: "unknown",
        }),
        restOk(8_000),
      ];
      expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Degraded", problemCount: 1 });
    });

    it("keeps counting a non-communication error while dropping the answered did-not-answer error beside it", () => {
      const events = [
        noAnswerError(10_000),
        makeEvent("error", 9_000, { message: "bug", errorCategory: "unknown", failureClass: "unknown" }),
        restOk(8_000),
      ];
      expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Degraded", problemCount: 1 });
    });

    it("is not Degraded for the recorded sequence: no answer within 1.5 s, then GET /v1/info and GET /v1/configs succeed", () => {
      const events = [
        makeEvent("error", 10_000, {
          message: "The C64 did not answer within 1.5 s",
          errorCategory: "timeout",
          failureClass: "network-transient",
        }),
        restOk(8_300, "/v1/info"),
        restOk(8_200, "/v1/configs"),
      ];
      expect(deriveAppContributorHealth(events)).toMatchObject({ state: "Idle", problemCount: 0 });
    });
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// F-DIAG-1 — Device scoping (cross-device contamination prevention)
// ──────────────────────────────────────────────────────────────────────────────
describe("device-scoped contributor health (F-DIAG-1)", () => {
  const u64Event = (type: TraceEvent["type"], offsetMs: number, extra: Record<string, unknown> = {}) =>
    makeEvent(type, offsetMs, {
      hostname: "192.0.2.13",
      ...extra,
    });
  const c64uEvent = (type: TraceEvent["type"], offsetMs: number, extra: Record<string, unknown> = {}) =>
    makeEvent(type, offsetMs, {
      hostname: "192.0.2.167",
      ...extra,
    });

  const u64Scope = { deviceId: "u64-saved-id", host: "192.0.2.13" };

  it("REST: c64u failures do not degrade u64 contributor when scoped to u64", () => {
    const events = [
      u64Event("rest-response", 60_000, { status: 200 }),
      c64uEvent("rest-response", 40_000, { status: 500 }),
      c64uEvent("rest-response", 30_000, { status: 500 }),
      c64uEvent("rest-response", 20_000, { status: 500 }),
    ];
    expect(deriveRestContributorHealth(events, u64Scope)).toMatchObject({
      state: "Healthy",
      problemCount: 0,
    });
  });

  it("FTP: c64u failures do not degrade u64 FTP contributor when scoped", () => {
    const events = [
      u64Event("ftp-operation", 30_000, { result: "success" }),
      c64uEvent("ftp-operation", 20_000, { result: "failure", error: "connection reset" }),
      c64uEvent("ftp-operation", 10_000, { result: "failure", error: "connection reset" }),
    ];
    expect(deriveFtpContributorHealth(events, u64Scope)).toMatchObject({ state: "Healthy" });
  });

  it("Telnet: c64u failures do not degrade u64 Telnet contributor when scoped", () => {
    const events = [
      u64Event("telnet-operation", 30_000, { result: "success" }),
      c64uEvent("telnet-operation", 10_000, { result: "failure", error: "menu prompt timeout" }),
    ];
    expect(deriveTelnetContributorHealth(events, u64Scope)).toMatchObject({ state: "Healthy" });
  });

  it("with no scope, behaviour matches unscoped legacy semantics", () => {
    const events = [
      makeEvent("rest-response", 60_000, { hostname: "192.0.2.13", status: 200 }),
      makeEvent("rest-response", 30_000, { hostname: "192.0.2.167", status: 500 }),
      makeEvent("rest-response", 20_000, { hostname: "192.0.2.167", status: 500 }),
    ];
    // Without scope, all events count: latest success is the first event (oldest).
    // Trim keeps full window: 2 failed of 3 → Unhealthy.
    expect(deriveRestContributorHealth(events)).toMatchObject({ state: "Unhealthy" });
    expect(deriveRestContributorHealth(events, u64Scope)).toMatchObject({ state: "Healthy" });
  });

  it("eventMatchesDeviceScope: events without hostname fall back to device attribution", () => {
    // Error events carry no hostname. They are dropped from device-scoped
    // contributors unless device attribution matches.
    const error = makeEvent("error", 10_000, { message: "boom" });
    const errorWithU64Attr = makeEvent("error", 10_000, {
      message: "boom",
      device: { savedDeviceId: "u64-saved-id" },
    });
    expect(deriveAppContributorHealth([error], u64Scope)).toMatchObject({ state: "Idle" });
    expect(deriveAppContributorHealth([errorWithU64Attr], u64Scope)).toMatchObject({
      state: "Degraded",
    });
  });

  it("eventMatchesDeviceScope: invalid transport URLs are logged and do not match unrelated scopes", () => {
    const event = makeEvent("rest-response", 1_000, {
      url: "http://[",
      device: {
        savedDeviceId: "u64-saved-id",
        savedDeviceHostSnapshot: "u64:80",
        verifiedHostname: "u64",
      },
    });

    expect(eventMatchesDeviceScope(event, { deviceId: "c64u-saved-id", host: "c64u:80" })).toBe(false);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// rollUpHealth
// ──────────────────────────────────────────────────────────────────────────────
const idleContributor = (): ContributorHealth => ({
  state: "Idle",
  problemCount: 0,
  totalOperations: 0,
  failedOperations: 0,
});

const withState = (state: ContributorHealth["state"]): ContributorHealth => ({
  ...idleContributor(),
  state,
});

const allIdle = (): Record<ContributorKey, ContributorHealth> => ({
  App: idleContributor(),
  REST: idleContributor(),
  FTP: idleContributor(),
  TELNET: idleContributor(),
});

describe("rollUpHealth", () => {
  it("returns Unavailable when connectivity is Offline", () => {
    expect(rollUpHealth(allIdle(), "Offline")).toBe("Unavailable");
  });

  it("returns Idle when connectivity is Not yet connected", () => {
    const contributors = { App: withState("Healthy"), REST: idleContributor(), FTP: idleContributor() };
    expect(rollUpHealth(contributors, "Not yet connected")).toBe("Idle");
  });

  it("returns Idle when all contributors are Idle", () => {
    expect(rollUpHealth(allIdle(), "Online")).toBe("Idle");
  });

  it("returns Healthy when at least one contributor is Healthy and none are worse", () => {
    const contributors = { App: withState("Healthy"), REST: idleContributor(), FTP: idleContributor() };
    expect(rollUpHealth(contributors, "Online")).toBe("Healthy");
  });

  it("returns Degraded when one contributor is Degraded and none are Unhealthy", () => {
    const contributors = { App: withState("Degraded"), REST: withState("Healthy"), FTP: idleContributor() };
    expect(rollUpHealth(contributors, "Online")).toBe("Degraded");
  });

  it("returns Unhealthy when any contributor is Unhealthy", () => {
    const contributors = {
      App: withState("Healthy"),
      REST: withState("Unhealthy"),
      FTP: idleContributor(),
      TELNET: idleContributor(),
    };
    expect(rollUpHealth(contributors, "Online")).toBe("Unhealthy");
  });

  it("Unhealthy beats Degraded in roll-up", () => {
    const contributors = {
      App: withState("Degraded"),
      REST: withState("Unhealthy"),
      FTP: withState("Degraded"),
      TELNET: idleContributor(),
    };
    expect(rollUpHealth(contributors, "Online")).toBe("Unhealthy");
  });

  it("returns Unavailable when any contributor is Unavailable and connectivity is Online", () => {
    const contributors = {
      App: withState("Unavailable"),
      REST: idleContributor(),
      FTP: idleContributor(),
      TELNET: idleContributor(),
    };
    expect(rollUpHealth(contributors, "Online")).toBe("Unavailable");
  });

  it("does not degrade the badge for an unreachable FTP service the user declined to repair", () => {
    const contributors = {
      App: withState("Healthy"),
      REST: withState("Healthy"),
      FTP: withState("Unhealthy"),
      TELNET: withState("Healthy"),
    };
    expect(rollUpHealth(contributors, "Online", ["FTP"])).toBe("Healthy");
  });

  it("still degrades the badge for an unreachable FTP service nobody declined", () => {
    const contributors = {
      App: withState("Healthy"),
      REST: withState("Healthy"),
      FTP: withState("Unhealthy"),
      TELNET: withState("Healthy"),
    };
    expect(rollUpHealth(contributors, "Online")).toBe("Degraded");
    expect(rollUpHealth(contributors, "Online", ["TELNET"])).toBe("Degraded");
  });

  it("keeps a declined service from hiding a REST failure", () => {
    const contributors = {
      App: withState("Healthy"),
      REST: withState("Unhealthy"),
      FTP: withState("Unhealthy"),
      TELNET: withState("Unhealthy"),
    };
    expect(rollUpHealth(contributors, "Online", ["FTP", "TELNET"])).toBe("Unhealthy");
  });

  it("ignores a declined entry for a contributor that is not an optional service", () => {
    const contributors = { App: withState("Healthy"), REST: withState("Unhealthy"), FTP: idleContributor() };
    expect(rollUpHealth(contributors as never, "Online", ["REST"])).toBe("Unhealthy");
  });

  // HARD19-027 (D5): FTP and Telnet are optional c64u services; an unreachable
  // optional service caps the overall result at Degraded rather than reporting a
  // REST-perfect device as whole-device Unhealthy.
  it("caps an unreachable TELNET contributor at Degraded, not whole-device Unhealthy (HARD19-027)", () => {
    const contributors = {
      App: idleContributor(),
      REST: idleContributor(),
      FTP: idleContributor(),
      TELNET: withState("Unhealthy"),
    };
    expect(rollUpHealth(contributors, "Online")).toBe("Degraded");
  });

  it("reports Degraded (not Unhealthy) when REST is Healthy but FTP and Telnet are unreachable (HARD19-027)", () => {
    const contributors = {
      App: withState("Healthy"),
      REST: withState("Healthy"),
      FTP: withState("Unhealthy"),
      TELNET: withState("Unhealthy"),
    };
    expect(rollUpHealth(contributors, "Online")).toBe("Degraded");
  });

  it("still reports Unhealthy when the REST control plane is Unhealthy even if optional services are fine (HARD19-027)", () => {
    const contributors = {
      App: withState("Healthy"),
      REST: withState("Unhealthy"),
      FTP: withState("Healthy"),
      TELNET: withState("Healthy"),
    };
    expect(rollUpHealth(contributors, "Online")).toBe("Unhealthy");
  });

  it("still reports Unhealthy when app-level errors make the App contributor Unhealthy (HARD19-027)", () => {
    const contributors = {
      App: withState("Unhealthy"),
      REST: withState("Healthy"),
      FTP: idleContributor(),
      TELNET: idleContributor(),
    };
    expect(rollUpHealth(contributors, "Online")).toBe("Unhealthy");
  });
});

describe("selectPreferredBadgeHealth", () => {
  it("prefers current selected-device healthy evidence over stale degraded badge state", () => {
    expect(
      selectPreferredBadgeHealth(
        {
          state: "Degraded",
          connectivity: "Online",
          problemCount: 3,
        },
        {
          running: false,
          latestResult: {
            overallHealth: "Healthy",
            connectivity: "Online",
            probes: {
              REST: { probe: "REST", outcome: "Success", durationMs: 10, reason: null, startMs: 1 },
              FTP: { probe: "FTP", outcome: "Success", durationMs: 10, reason: null, startMs: 2 },
              TELNET: { probe: "TELNET", outcome: "Success", durationMs: 10, reason: null, startMs: 3 },
              CONFIG: { probe: "CONFIG", outcome: "Skipped", durationMs: null, reason: "Passive", startMs: 4 },
              RASTER: { probe: "RASTER", outcome: "Success", durationMs: 10, reason: null, startMs: 5 },
              JIFFY: { probe: "JIFFY", outcome: "Success", durationMs: 10, reason: null, startMs: 6 },
            },
          },
        },
      ),
    ).toEqual({
      state: "Healthy",
      connectivity: "Online",
      problemCount: 0,
    });
  });

  it("keeps the selected device healthy while a fresh saved-device cycle is still running", () => {
    expect(
      selectPreferredBadgeHealth(
        {
          state: "Unhealthy",
          connectivity: "Online",
          problemCount: 4,
        },
        {
          running: true,
          latestResult: {
            overallHealth: "Healthy",
            connectivity: "Online",
            probes: {
              REST: { probe: "REST", outcome: "Success", durationMs: 10, reason: null, startMs: 1 },
              FTP: { probe: "FTP", outcome: "Success", durationMs: 10, reason: null, startMs: 2 },
              TELNET: { probe: "TELNET", outcome: "Success", durationMs: 10, reason: null, startMs: 3 },
              CONFIG: { probe: "CONFIG", outcome: "Skipped", durationMs: null, reason: "Passive", startMs: 4 },
              RASTER: { probe: "RASTER", outcome: "Success", durationMs: 10, reason: null, startMs: 5 },
              JIFFY: { probe: "JIFFY", outcome: "Success", durationMs: 10, reason: null, startMs: 6 },
            },
          },
        },
      ),
    ).toEqual({
      state: "Healthy",
      connectivity: "Checking",
      problemCount: 0,
    });
  });

  it("preserves the base badge state when the selected device has no current evidence", () => {
    expect(
      selectPreferredBadgeHealth(
        {
          state: "Degraded",
          connectivity: "Online",
          problemCount: 2,
        },
        {
          running: true,
          latestResult: null,
        },
      ),
    ).toEqual({
      state: "Degraded",
      connectivity: "Online",
      problemCount: 2,
    });
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// deriveLastRestActivity / deriveLastFtpActivity
// ──────────────────────────────────────────────────────────────────────────────
describe("deriveLastRestActivity", () => {
  it("returns null when no REST events", () => {
    expect(deriveLastRestActivity([])).toBeNull();
  });

  it("returns the last REST event", () => {
    const events = [
      makeEvent("rest-response", 60_000, { method: "GET", path: "/v1/info", status: 200 }),
      makeEvent("rest-response", 10_000, { method: "PUT", path: "/v1/machine", status: 204 }),
    ];
    const result = deriveLastRestActivity(events);
    expect(result).not.toBeNull();
    expect(result?.operation).toContain("PUT");
    expect(result?.result).toBe("204");
  });

  it("uses url field when path is missing", () => {
    const events = [makeEvent("rest-response", 5_000, { method: "GET", url: "/v1/version", status: 200 })];
    const result = deriveLastRestActivity(events);
    expect(result?.operation).toContain("/v1/version");
  });

  it("uses fallback strings when REST event data fields are not strings", () => {
    // No method, path, url → uses "REST", "", "", "unknown" fallbacks
    const events = [makeEvent("rest-response", 5_000, {})];
    const result = deriveLastRestActivity(events);
    expect(result?.operation).toBe("REST");
    expect(result?.result).toBe("unknown");
  });
});

describe("deriveLastFtpActivity", () => {
  it("returns null when no FTP events", () => {
    expect(deriveLastFtpActivity([])).toBeNull();
  });

  it("returns the last FTP event", () => {
    const events = [makeEvent("ftp-operation", 30_000, { operation: "LIST", path: "/music", result: "success" })];
    const result = deriveLastFtpActivity(events);
    expect(result).not.toBeNull();
    expect(result?.operation).toContain("LIST");
    expect(result?.result).toBe("success");
  });

  it("uses fallback strings when FTP event data fields are not strings", () => {
    // No operation, path, or result → uses "FTP", "", "ok" fallbacks
    const events = [makeEvent("ftp-operation", 5_000, {})];
    const result = deriveLastFtpActivity(events);
    expect(result?.operation).toBe("FTP");
    expect(result?.result).toBe("ok");
  });
});

describe("deriveTelnetContributorHealth", () => {
  it("returns Idle when no Telnet events exist", () => {
    expect(deriveTelnetContributorHealth([])).toMatchObject({ state: "Idle", problemCount: 0 });
  });

  it("returns Healthy when all Telnet operations succeed", () => {
    const events = [makeEvent("telnet-operation", 30_000, { result: "success" })];
    expect(deriveTelnetContributorHealth(events)).toMatchObject({ state: "Healthy", problemCount: 0 });
  });

  it("returns Unhealthy when Telnet operations fail", () => {
    const events = [makeEvent("telnet-operation", 10_000, { result: "failure", error: "prompt timeout" })];
    expect(deriveTelnetContributorHealth(events)).toMatchObject({ state: "Unhealthy", problemCount: 1 });
  });

  it("ignores aborted Telnet failures after a newer success refreshes confidence", () => {
    const events = [
      makeEvent("telnet-operation", 20_000, { result: "failure", error: "The operation was aborted" }),
      makeEvent("telnet-operation", 5_000, { result: "success" }),
    ];
    expect(deriveTelnetContributorHealth(events)).toMatchObject({ state: "Healthy", problemCount: 0 });
  });
});

describe("deriveLastTelnetActivity", () => {
  it("returns null when no Telnet events exist", () => {
    expect(deriveLastTelnetActivity([])).toBeNull();
  });

  it("returns the last Telnet operation", () => {
    const events = [
      makeEvent("telnet-operation", 30_000, { actionLabel: "Reset drive", result: "success" }),
      makeEvent("telnet-operation", 5_000, { actionLabel: "Reboot", result: "failure" }),
    ];
    const result = deriveLastTelnetActivity(events);
    expect(result).not.toBeNull();
    expect(result?.operation).toBe("Reboot");
    expect(result?.result).toBe("failure");
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// derivePrimaryProblem
// ──────────────────────────────────────────────────────────────────────────────
describe("derivePrimaryProblem", () => {
  it("returns null when no problems", () => {
    expect(derivePrimaryProblem([], allIdle())).toBeNull();
  });

  it("returns the failed REST event as a problem", () => {
    const events = [makeEvent("rest-response", 10_000, { method: "GET", path: "/v1/machine", status: 500 })];
    const result = derivePrimaryProblem(events, allIdle());
    expect(result).not.toBeNull();
    expect(result?.contributor).toBe("REST");
    expect(result?.title).toContain("failed");
  });

  it("returns the error event as a problem with App contributor", () => {
    const events = [makeEvent("error", 10_000, { message: "Unexpected error" })];
    const result = derivePrimaryProblem(events, allIdle());
    expect(result).not.toBeNull();
    expect(result?.contributor).toBe("App");
  });

  it("uses 'Application error' fallback when error event message is not a string", () => {
    const events = [makeEvent("error", 10_000, { message: 42 })];
    const result = derivePrimaryProblem(events, allIdle());
    expect(result?.title).toBe("Application error");
  });

  it("does not surface stale App errors as a primary problem after the recent window", () => {
    const events = [makeEvent("error", 4 * 60_000 + 30_000, { message: "Host unreachable" })];
    expect(derivePrimaryProblem(events, allIdle())).toBeNull();
  });

  it("selects highest-impact problem first (Unhealthy > Degraded)", () => {
    const contributors = {
      App: withState("Unhealthy"),
      REST: withState("Degraded"),
      FTP: idleContributor(),
      TELNET: idleContributor(),
    };
    const events = [
      makeEvent("rest-response", 20_000, { method: "GET", path: "/rest", status: 500 }),
      makeEvent("error", 10_000, { message: "Critical app error" }),
    ];
    const result = derivePrimaryProblem(events, contributors);
    expect(result?.contributor).toBe("App"); // App is Unhealthy
  });

  it("selects most recent when same impact level", () => {
    const events = [
      makeEvent("rest-response", 30_000, { method: "GET", path: "/older", status: 500 }),
      makeEvent("rest-response", 5_000, { method: "POST", path: "/newer", status: 500 }),
    ];
    const result = derivePrimaryProblem(events, allIdle());
    expect(result?.title).toContain("newer");
  });

  it("returns FTP failure as a problem with FTP contributor", () => {
    const events = [makeEvent("ftp-operation", 10_000, { operation: "STOR", path: "/test.sid", result: "failure" })];
    const result = derivePrimaryProblem(events, allIdle());
    expect(result).not.toBeNull();
    expect(result?.contributor).toBe("FTP");
    expect(result?.title).toContain("failed");
  });

  it("FTP problem with error string sets causeHint", () => {
    const contributors = {
      App: idleContributor(),
      REST: idleContributor(),
      FTP: withState("Unhealthy"),
      TELNET: idleContributor(),
    };
    const events = [
      makeEvent("ftp-operation", 5_000, {
        operation: "RETR",
        path: "/file.sid",
        result: "failure",
        error: "Connection reset",
      }),
    ];
    const result = derivePrimaryProblem(events, contributors);
    expect(result?.causeHint).toBe("Connection reset");
    expect(result?.impactLevel).toBe(2); // FTP Unhealthy → impactLevel 2
  });

  it("FTP problem with missing operation/path/result uses fallback strings", () => {
    // result is not a string (missing), but hasError is true → enters FTP problem block
    // operation and path are also missing → uses "FTP" and "" fallbacks
    const events = [makeEvent("ftp-operation", 5_000, { error: "timeout" })];
    const result = derivePrimaryProblem(events, allIdle());
    expect(result?.contributor).toBe("FTP");
    expect(result?.title).toContain("FTP");
    expect(result?.causeHint).toBe("timeout");
  });

  it("REST problem sets impactLevel 2 when REST contributor is Unhealthy", () => {
    const contributors = {
      App: idleContributor(),
      REST: withState("Unhealthy"),
      FTP: idleContributor(),
      TELNET: idleContributor(),
    };
    const events = [makeEvent("rest-response", 10_000, { method: "GET", path: "/v1/info", status: 503 })];
    const result = derivePrimaryProblem(events, contributors);
    expect(result?.impactLevel).toBe(2);
  });

  it("REST problem with missing method/path/status uses fallback strings", () => {
    // status is not a number (missing) but hasError is true → enters problem block
    // method and path are missing → uses "REST" and "" fallbacks
    const events = [makeEvent("rest-response", 5_000, { error: "Network error" })];
    const result = derivePrimaryProblem(events, allIdle());
    expect(result?.contributor).toBe("REST");
    expect(result?.title).toContain("REST");
    expect(result?.causeHint).toBe("Network error");
  });

  it("does not promote expected switch cancellation REST responses to primary problem", () => {
    const events = [makeEvent("rest-response", 5_000, { error: "signal is aborted without reason" })];
    const result = derivePrimaryProblem(events, allIdle());
    expect(result).toBeNull();
  });

  it("returns Telnet failure as a problem with TELNET contributor", () => {
    const contributors = {
      App: idleContributor(),
      REST: idleContributor(),
      FTP: idleContributor(),
      TELNET: withState("Unhealthy"),
    };
    const events = [
      makeEvent("telnet-operation", 5_000, {
        actionLabel: "Save debug log",
        result: "failure",
        error: "menu prompt timeout",
      }),
    ];
    const result = derivePrimaryProblem(events, contributors);
    expect(result?.contributor).toBe("TELNET");
    expect(result?.title).toContain("Save debug log failed");
    expect(result?.impactLevel).toBe(2);
    expect(result?.causeHint).toBe("menu prompt timeout");
  });

  it("does not promote aborted Telnet failures once a newer success exists", () => {
    const contributors = {
      App: idleContributor(),
      REST: idleContributor(),
      FTP: idleContributor(),
      TELNET: idleContributor(),
    };
    const events = [
      makeEvent("telnet-operation", 15_000, {
        actionLabel: "Health check TELNET probe",
        result: "failure",
        error: "The operation was aborted",
      }),
      makeEvent("telnet-operation", 5_000, {
        actionLabel: "Health check TELNET probe",
        result: "success",
      }),
    ];
    const result = derivePrimaryProblem(events, contributors);
    expect(result).toBeNull();
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// getBadgeTextContract / getBadgeLabel
// ──────────────────────────────────────────────────────────────────────────────
describe("getBadgeTextContract", () => {
  const profiles = ["compact", "medium", "expanded"] as const;
  const healthStates = ["Healthy", "Degraded", "Unhealthy", "Idle", "Unavailable"] as const;
  const counts = [0, 1, 12, 999, 1000, 1808] as const;
  const zeroCountSuppressedStates = new Set(["Healthy", "Idle", "Unavailable"]);

  it("applies the shared visible badge contract across profiles, states, and capped counts", () => {
    for (const profile of profiles) {
      for (const health of healthStates) {
        for (const count of counts) {
          const badge = getBadgeTextContract(
            health,
            "Online",
            count,
            profile,
            HEALTH_GLYPHS[health],
            "Ultimate 64 Elite",
          );
          const visibleCount = count === 0 ? null : count > 999 ? "999+" : String(count);

          expect(badge.leadingLabel).toBe("U64E");
          expect(badge.glyph).toBe(HEALTH_GLYPHS[health]);

          if (profile === "compact") {
            expect(badge.countLabel).toBe(visibleCount);
            expect(badge.trailingLabel).toBeNull();
          }

          if (profile === "medium") {
            expect(badge.countLabel).toBe(visibleCount);
            expect(badge.trailingLabel).toBe(health === "Unavailable" ? "?" : health);
          }

          if (profile === "expanded") {
            const expectedSuffix = visibleCount ? `· ${visibleCount} problem${count === 1 ? "" : "s"}` : null;
            const expectedTrailingLabel = expectedSuffix ? `${health} ${expectedSuffix}` : health;

            expect(badge.countLabel).toBeNull();
            expect(badge.trailingLabel).toBe(expectedTrailingLabel);
          }

          if (count === 0 && zeroCountSuppressedStates.has(health)) {
            expect(badge.countLabel).toBeNull();
            expect(badge.trailingLabel?.includes("·")).not.toBe(true);
          }
        }
      }
    }
  });

  it("preserves the demo leading label", () => {
    const badge = getBadgeTextContract("Degraded", "Demo", 12, "medium", HEALTH_GLYPHS.Degraded);

    expect(badge.leadingLabel).toBe("DEMO");
    expect(badge.countLabel).toBe("12");
    expect(badge.trailingLabel).toBe("Degraded");
  });

  it("prefers the explicit connected device label when present", () => {
    const badge = getBadgeTextContract(
      "Healthy",
      "Online",
      0,
      "medium",
      HEALTH_GLYPHS.Healthy,
      "Ultimate 64-II",
      "U64E2",
    );

    expect(badge.leadingLabel).toBe("U64E2");
  });

  it("keeps offline and not-yet-connected visible copy unchanged", () => {
    expect(getBadgeTextContract("Unavailable", "Offline", 1808, "compact", HEALTH_GLYPHS.Unavailable)).toEqual({
      leadingLabel: "Offline",
      glyph: HEALTH_GLYPHS.Unavailable,
      countLabel: null,
      trailingLabel: null,
    });

    expect(getBadgeTextContract("Unavailable", "Offline", 1808, "expanded", HEALTH_GLYPHS.Unavailable)).toEqual({
      leadingLabel: "Offline",
      glyph: HEALTH_GLYPHS.Unavailable,
      countLabel: null,
      trailingLabel: "Device not reachable",
    });

    expect(getBadgeTextContract("Idle", "Not yet connected", 0, "compact", HEALTH_GLYPHS.Idle)).toMatchObject({
      leadingLabel: "—",
      trailingLabel: null,
    });

    expect(getBadgeTextContract("Idle", "Not yet connected", 0, "medium", HEALTH_GLYPHS.Idle)).toMatchObject({
      leadingLabel: "Not connected",
      trailingLabel: null,
    });

    expect(getBadgeTextContract("Idle", "Not yet connected", 0, "expanded", HEALTH_GLYPHS.Idle)).toMatchObject({
      leadingLabel: "Not yet connected",
      trailingLabel: null,
    });
  });
});

describe("getBadgeLabel", () => {
  it("keeps compact output terse", () => {
    expect(getBadgeLabel("Unhealthy", "Online", 1808, "compact", HEALTH_GLYPHS.Unhealthy)).toBe(
      `C64U ${HEALTH_GLYPHS.Unhealthy} 999+`,
    );
  });

  it("includes the health label on medium", () => {
    expect(getBadgeLabel("Unhealthy", "Online", 12, "medium", HEALTH_GLYPHS.Unhealthy)).toBe(
      `C64U ${HEALTH_GLYPHS.Unhealthy} 12 Unhealthy`,
    );
  });

  it("uses the expanded problem suffix only on expanded", () => {
    expect(getBadgeLabel("Degraded", "Online", 1000, "expanded", HEALTH_GLYPHS.Degraded)).toBe(
      `C64U ${HEALTH_GLYPHS.Degraded} Degraded · 999+ problems`,
    );
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// getBadgeAriaLabel
// ──────────────────────────────────────────────────────────────────────────────
describe("getBadgeGuidanceLabel", () => {
  it.each([
    ["Healthy", "Online", 0, "c64u: healthy"],
    ["Degraded", "Online", 1, "c64u: 1 problem"],
    ["Unhealthy", "Online", 3, "c64u: unhealthy, 3 problems"],
    ["Idle", "Online", 0, "c64u: idle"],
    ["Unavailable", "Online", 0, "c64u: no diagnostics"],
  ] as const)("names a %s device in a %s state as the device and its state", (health, connectivity, count, label) => {
    expect(getBadgeGuidanceLabel(health, connectivity, count, null, "c64u")).toBe(label);
  });

  it("names the states without a device in one or two words", () => {
    expect(getBadgeGuidanceLabel("Healthy", "Offline", 0, null, "c64u")).toBe("Offline");
    expect(getBadgeGuidanceLabel("Healthy", "Auth", 0, null, "c64u")).toBe("Password required");
    expect(getBadgeGuidanceLabel("Healthy", "Not yet connected", 0, null, "c64u")).toBe("Not connected");
    expect(getBadgeGuidanceLabel("Healthy", "Checking", 0, null, "c64u")).toBe("Connecting to c64u");
  });

  it("stays short enough for the guidance bar on the compact screen", () => {
    expect(getBadgeGuidanceLabel("Unhealthy", "Online", 12, null, "c64u").length).toBeLessThanOrEqual(28);
  });
});

describe("getBadgeAriaLabel", () => {
  it("Offline → Offline, device not reachable", () => {
    expect(getBadgeAriaLabel("Unavailable", "Offline", 0)).toBe("Offline, device not reachable");
  });

  it("Not yet connected → Not yet connected", () => {
    expect(getBadgeAriaLabel("Idle", "Not yet connected", 0)).toBe("Not yet connected");
  });

  it("Online + Healthy → Connected to C64U, system healthy", () => {
    expect(getBadgeAriaLabel("Healthy", "Online", 0)).toBe("Connected to C64U, system healthy");
  });

  it("Online aria label uses inferred /v1/info product label", () => {
    expect(getBadgeAriaLabel("Healthy", "Online", 0, "Ultimate 64-II")).toBe("Connected to U64E2, system healthy");
  });

  it("Online aria label prefers the resolved saved-device label when provided", () => {
    expect(getBadgeAriaLabel("Healthy", "Online", 0, "Ultimate 64-II", "C64U-2")).toBe(
      "Connected to C64U-2, system healthy",
    );
  });

  it("Online + Degraded N → includes problem count", () => {
    expect(getBadgeAriaLabel("Degraded", "Online", 3)).toBe("Connected to C64U, system degraded, 3 problems");
  });

  it("Online + Degraded 1 → singular problem", () => {
    expect(getBadgeAriaLabel("Degraded", "Online", 1)).toBe("Connected to C64U, system degraded, 1 problem");
  });

  it("Demo + Unhealthy → Demo Mode label", () => {
    expect(getBadgeAriaLabel("Unhealthy", "Demo", 5)).toBe("Demo Mode, system unhealthy, 5 problems");
  });

  it("Online + Unhealthy 1 → singular problem", () => {
    expect(getBadgeAriaLabel("Unhealthy", "Online", 1)).toBe("Connected to C64U, system unhealthy, 1 problem");
  });

  // Starting against a saved device that was switched off, a screen reader heard "Connected to c64u" while it was probed.
  it("Checking → Connecting to the device, not connected to it", () => {
    expect(getBadgeAriaLabel("Idle", "Checking", 0, null, "c64u")).toBe("Connecting to c64u");
  });

  it("Online + Idle → Connected to C64U, idle", () => {
    expect(getBadgeAriaLabel("Idle", "Online", 0)).toBe("Connected to C64U, idle");
  });

  it("Online + Unavailable → Connected to C64U, diagnostics unavailable", () => {
    expect(getBadgeAriaLabel("Unavailable", "Online", 0)).toBe("Connected to C64U, diagnostics unavailable");
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// getContributorSupportingPhrase
// ──────────────────────────────────────────────────────────────────────────────
describe("getContributorSupportingPhrase", () => {
  it("returns Idle for idle contributor", () => {
    expect(getContributorSupportingPhrase("REST", idleContributor())).toBe("Idle");
  });

  it("pluralizes REST requests correctly", () => {
    const h: ContributorHealth = { state: "Degraded", problemCount: 1, totalOperations: 5, failedOperations: 1 };
    expect(getContributorSupportingPhrase("REST", h)).toBe("5 requests, 1 failed");
  });

  it("singularizes REST request when total is 1", () => {
    const h: ContributorHealth = { state: "Unhealthy", problemCount: 1, totalOperations: 1, failedOperations: 1 };
    expect(getContributorSupportingPhrase("REST", h)).toBe("1 request, 1 failed");
  });

  it("uses operations label for FTP", () => {
    const h: ContributorHealth = { state: "Degraded", problemCount: 2, totalOperations: 4, failedOperations: 2 };
    expect(getContributorSupportingPhrase("FTP", h)).toBe("4 operations, 2 failed");
  });

  it("singularizes FTP operation when total is 1", () => {
    const h: ContributorHealth = { state: "Unhealthy", problemCount: 1, totalOperations: 1, failedOperations: 1 };
    expect(getContributorSupportingPhrase("FTP", h)).toBe("1 operation, 1 failed");
  });

  it("uses recent problems label for App", () => {
    const h: ContributorHealth = { state: "Degraded", problemCount: 2, totalOperations: 2, failedOperations: 2 };
    expect(getContributorSupportingPhrase("App", h)).toBe("2 recent problems");
  });

  it("singularizes App problem when count is 1", () => {
    const h: ContributorHealth = { state: "Degraded", problemCount: 1, totalOperations: 1, failedOperations: 1 };
    expect(getContributorSupportingPhrase("App", h)).toBe("1 recent problem");
  });
});

describe("health derivation over the same events", () => {
  it("parses each event's host once however many times the health is derived again", () => {
    const events = Array.from({ length: 20 }, (_, index) =>
      makeEvent("rest-response", -1000 * index, { url: `http://c64u:80/v1/info?${index}`, status: 200 }),
    );
    const scope = { deviceId: "device-1", host: "c64u" };
    const RealURL = globalThis.URL;
    let constructed = 0;
    vi.stubGlobal(
      "URL",
      class extends RealURL {
        constructor(...args: ConstructorParameters<typeof URL>) {
          super(...args);
          constructed += 1;
        }
      },
    );
    try {
      deriveRestContributorHealth(events, scope);
      const firstPass = constructed;
      deriveRestContributorHealth(events, scope);
      deriveRestContributorHealth(events, scope);
      expect(firstPass).toBe(events.length);
      expect(constructed).toBe(firstPass);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
