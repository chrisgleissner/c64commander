/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CapacitorHttp } from "@capacitor/core";
import { loadSwitchConnectionConfig, runProbeInfo } from "@/lib/connection/probeInfo";
import {
  getConnectionHelpState,
  getProbeRecord,
  resetConnectionHelpStateForTests,
} from "@/lib/connection/connectionHelpState";

vi.mock("@capacitor/core", () => ({
  CapacitorHttp: { request: vi.fn() },
  Capacitor: {
    getPlatform: vi.fn(() => "android"),
    isNativePlatform: vi.fn(() => true),
  },
  registerPlugin: vi.fn(() => ({})),
}));

const probe = (host: string) => runProbeInfo(loadSwitchConnectionConfig({ deviceHost: host }), { timeoutMs: 1500 });

describe("runProbeInfo reports how the REST probe ended", () => {
  beforeEach(() => {
    vi.mocked(CapacitorHttp.request).mockReset();
    (globalThis as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = true;
    resetConnectionHelpStateForTests();
  });

  afterEach(() => {
    delete (globalThis as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__;
  });

  it("gives restOutcome refused when Android refuses the connection at once", async () => {
    vi.mocked(CapacitorHttp.request).mockRejectedValue(new Error("Failed to connect to /192.0.2.61:80"));

    const outcome = await probe("192.0.2.61");

    expect(outcome.result.ok).toBe(false);
    expect(outcome.result.restOutcome).toBe("refused");
  });

  it("gives restOutcome timeout for a native connect timeout", async () => {
    vi.mocked(CapacitorHttp.request).mockRejectedValue(
      new Error("failed to connect to /192.0.2.62 (port 80) from /192.0.2.9 (port 40422) after 1500ms"),
    );

    expect((await probe("192.0.2.62")).result.restOutcome).toBe("timeout");
  });

  it("gives restOutcome not-ultimate when the address answers /v1/info with 404", async () => {
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      status: 404,
      headers: { "Content-Type": "text/html" },
      data: "<html>Not Found</html>",
      url: "http://192.0.2.63/v1/info",
    } as never);

    expect((await probe("192.0.2.63")).result.restOutcome).toBe("not-ultimate");
  });

  it("marks a 403 response as an authentication failure", async () => {
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      status: 403,
      headers: { "Content-Type": "application/json" },
      data: { error: "Forbidden" },
      url: "http://192.0.2.66/v1/info",
    } as never);

    const outcome = await probe("192.0.2.66");

    expect(outcome.kind).toBe("auth");
    expect(outcome.result.authRequired).toBe(true);
    expect(outcome.result.restOutcome).toBe("auth");
  });

  it("records no outcome for a probe that was canceled, because cancelling says nothing about the host", async () => {
    const canceled = new AbortController();
    vi.mocked(CapacitorHttp.request).mockImplementation(async () => {
      canceled.abort();
      throw new Error("failed to connect to /192.0.2.67 (port 80) from /192.0.2.9 (port 40422) after 1500ms");
    });

    await runProbeInfo(loadSwitchConnectionConfig({ deviceHost: "192.0.2.67" }), {
      timeoutMs: 1500,
      signal: canceled.signal,
      skipRecordWhenAborted: true,
    });

    expect(getProbeRecord("192.0.2.67")).toBeNull();
  });

  it("records the outcome of a probe whose run was ended, because the selected C64 still did not answer", async () => {
    const ended = new AbortController();
    vi.mocked(CapacitorHttp.request).mockImplementation(async () => {
      ended.abort();
      throw new Error("failed to connect to /192.0.2.69 (port 80) from /192.0.2.9 (port 40422) after 1500ms");
    });

    await runProbeInfo(loadSwitchConnectionConfig({ deviceHost: "192.0.2.69" }), {
      timeoutMs: 1500,
      signal: ended.signal,
    });

    expect(getProbeRecord("192.0.2.69")?.outcome).toBe("timeout");
  });

  it("still records the outcome of a probe that was not canceled", async () => {
    vi.mocked(CapacitorHttp.request).mockRejectedValue(
      new Error("failed to connect to /192.0.2.68 (port 80) from /192.0.2.9 (port 40422) after 1500ms"),
    );

    await runProbeInfo(loadSwitchConnectionConfig({ deviceHost: "192.0.2.68" }), {
      timeoutMs: 1500,
      signal: new AbortController().signal,
    });

    expect(getProbeRecord("192.0.2.68")?.outcome).toBe("timeout");
  });

  it("gives restOutcome ok for an Ultimate identity", async () => {
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      status: 200,
      headers: { "Content-Type": "application/json" },
      data: { product: "Ultimate 64 Elite", firmware_version: "3.15a", errors: [] },
      url: "http://192.0.2.64/v1/info",
    } as never);

    expect((await probe("192.0.2.64")).result.restOutcome).toBe("ok");
  });

  it("does not record a probe when the setup watch asks for a side-effect-free check", async () => {
    vi.mocked(CapacitorHttp.request).mockRejectedValue(new Error("Failed to connect to /192.0.2.65:80"));

    await runProbeInfo(loadSwitchConnectionConfig({ deviceHost: "192.0.2.65" }), {
      timeoutMs: 1500,
      recordOutcome: false,
    });

    expect(getConnectionHelpState().probes["192.0.2.65"]).toBeUndefined();
  });
});
