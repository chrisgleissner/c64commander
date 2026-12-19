/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { CapacitorHttp } from "@capacitor/core";
import { C64API } from "@/lib/c64api";
import * as offlineStartup from "@/lib/connection/offlineStartup";

vi.mock("@capacitor/core", () => ({
  CapacitorHttp: {
    request: vi.fn(),
  },
  Capacitor: {
    getPlatform: vi.fn(() => "android"),
    isNativePlatform: vi.fn(() => true),
  },
  registerPlugin: vi.fn(() => ({})),
}));

// Non-local host so the request takes the native direct-device transport branch
// (127.0.0.1 / localhost are treated as the web proxy).
const DEVICE_BASE = "http://192.0.2.50";
const infoPayload = { product: "C64 Ultimate", firmware_version: "1.1.0", errors: [] };

describe("C64API native device transport (BUG-066: reboot stale-connection recovery)", () => {
  const originalFetch = global.fetch;
  const fetchSpy = vi.fn(
    async () =>
      new Response(JSON.stringify(infoPayload), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );

  beforeEach(() => {
    vi.mocked(CapacitorHttp.request).mockReset();
    fetchSpy.mockClear();
    global.fetch = fetchSpy as unknown as typeof fetch;
    (globalThis as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    global.fetch = originalFetch;
    delete (globalThis as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__;
  });

  it("routes native device GET through CapacitorHttp.request with a native connect/read timeout", async () => {
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      status: 200,
      headers: { "Content-Type": "application/json" },
      data: infoPayload,
      url: `${DEVICE_BASE}/v1/info`,
    } as never);

    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");
    const info = await api.getInfo({ timeoutMs: 1500, __c64uIntent: "system", __c64uBypassCache: true } as never);

    expect(info.firmware_version).toBe("1.1.0");
    // The whole point of the fix: a real native timeout is set so a dead pooled
    // connection fails fast and OkHttp evicts it (the patched window.fetch sets none).
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(CapacitorHttp.request).toHaveBeenCalledTimes(1);
    const call = vi.mocked(CapacitorHttp.request).mock.calls[0][0];
    expect(String(call.url)).toContain("/v1/info");
    expect(call.method).toBe("GET");
    expect(call.connectTimeout).toBe(1500);
    expect(call.readTimeout).toBe(1500);
  });

  it("fails fast on a native socket timeout, then recovers on the next request (fresh connection)", async () => {
    vi.mocked(CapacitorHttp.request)
      .mockRejectedValueOnce(new Error("Read timed out"))
      .mockResolvedValue({
        status: 200,
        headers: { "Content-Type": "application/json" },
        data: infoPayload,
        url: `${DEVICE_BASE}/v1/info`,
      } as never);

    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");

    // First probe reuses the dead pooled connection -> native read timeout -> rejects
    // (instead of hanging forever as it did with the patched fetch + infinite timeout).
    await expect(
      api.getInfo({ timeoutMs: 1500, __c64uIntent: "system", __c64uBypassCache: true } as never),
    ).rejects.toThrow();

    // Next probe opens a fresh connection and succeeds: the app recovers on its own.
    const info = await api.getInfo({ timeoutMs: 1500, __c64uIntent: "system", __c64uBypassCache: true } as never);
    expect(info.firmware_version).toBe("1.1.0");
    expect(CapacitorHttp.request).toHaveBeenCalledTimes(2);
  });

  it("starts no native call for a request that was aborted while it waited for the lane", async () => {
    const nativeCallUrls: string[] = [];
    let settleFirst!: () => void;
    const first = new Promise<void>((resolve) => (settleFirst = resolve));
    vi.mocked(CapacitorHttp.request).mockImplementation((async (options: { url: string }) => {
      nativeCallUrls.push(options.url);
      if (nativeCallUrls.length === 1) await first;
      return { status: 200, headers: { "Content-Type": "application/json" }, data: infoPayload, url: options.url };
    }) as never);
    const read = (base: string, signal?: AbortSignal) =>
      new C64API(base, undefined, base.slice("http://".length)).getInfo({
        signal,
        timeoutMs: 1500,
        __c64uIntent: "system",
        __c64uBypassCache: true,
      } as never);
    const running = read(DEVICE_BASE);
    await vi.waitFor(() => expect(nativeCallUrls).toHaveLength(1));
    const controller = new AbortController();
    const queued = read(DEVICE_BASE, controller.signal).catch((error: unknown) => error);

    controller.abort();
    settleFirst();
    await running;
    expect(await queued).toBeInstanceOf(Error);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(nativeCallUrls).toHaveLength(1);
  });

  it("holds the single-connection lane while an aborted request's native call is still open", async () => {
    // HARD27-014: aborting a request rejects its JavaScript promise, but CapacitorHttp.request
    // has no cancellation, so the native call it started stays open. If the lane is released at
    // that moment, the next request opens a second connection to a device whose CONSERVATIVE
    // profile allows exactly one. Assert the second native call does not begin until the first
    // native call settles.
    const nativeCallUrls: string[] = [];
    let settleFirstNativeCall!: () => void;
    const firstNativeCall = new Promise<void>((resolve) => (settleFirstNativeCall = resolve));

    vi.mocked(CapacitorHttp.request).mockImplementation((async (options: { url: string }) => {
      nativeCallUrls.push(String(options.url));
      if (nativeCallUrls.length === 1) await firstNativeCall;
      return {
        status: 200,
        headers: { "Content-Type": "application/json" },
        data: infoPayload,
        url: options.url,
      };
    }) as never);

    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");
    const controller = new AbortController();
    const aborted = api.getInfo({
      timeoutMs: 5000,
      __c64uIntent: "system",
      __c64uBypassCache: true,
      signal: controller.signal,
    } as never);

    await vi.waitFor(() => expect(nativeCallUrls).toHaveLength(1));
    controller.abort();
    await expect(aborted).rejects.toThrow();

    const next = api.getInfo({ timeoutMs: 5000, __c64uIntent: "system", __c64uBypassCache: true } as never);
    // Give the released-lane path every chance to start a second connection.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(nativeCallUrls).toHaveLength(1);

    settleFirstNativeCall();
    await expect(next).resolves.toMatchObject({ firmware_version: "1.1.0" });
    expect(nativeCallUrls).toHaveLength(2);
  });

  const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

  it("reads memory over the native arraybuffer transport with byte fidelity and a native timeout", async () => {
    const bytes = new Uint8Array([0x00, 0x01, 0x7f, 0x80, 0xff, 0x42]);
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      status: 200,
      headers: { "content-type": "application/octet-stream" },
      data: toBase64(bytes),
      url: `${DEVICE_BASE}/v1/machine:readmem`,
    } as never);

    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");
    const result = await api.readMemory("0400", bytes.length, { timeoutMs: 1500, __c64uIntent: "system" } as never);

    expect(Array.from(result)).toEqual(Array.from(bytes));
    expect(fetchSpy).not.toHaveBeenCalled();
    const call = vi.mocked(CapacitorHttp.request).mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.responseType).toBe("arraybuffer");
    expect(call.connectTimeout).toBe(1500);
    expect(call.readTimeout).toBe(1500);
  });

  it("handles readMemory's JSON fallback over the native transport", async () => {
    const bytes = new Uint8Array([0x10, 0x20, 0x30]);
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      status: 200,
      headers: { "content-type": "application/json" },
      data: { data: toBase64(bytes) },
      url: `${DEVICE_BASE}/v1/machine:readmem`,
    } as never);

    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");
    const result = await api.readMemory("0400", bytes.length, { timeoutMs: 1500, __c64uIntent: "system" } as never);
    expect(Array.from(result)).toEqual(Array.from(bytes));
  });

  it("readMemory fails fast on a native socket timeout (does not hang)", async () => {
    vi.mocked(CapacitorHttp.request).mockRejectedValue(new Error("Read timed out"));
    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");
    await expect(api.readMemory("0400", 4, { timeoutMs: 1500, __c64uIntent: "system" } as never)).rejects.toThrow();
  });

  it("logs a failed memory read as a read, not as an upload", async () => {
    const { clearLogs, getLogs } = await import("@/lib/logging");
    clearLogs();
    vi.mocked(CapacitorHttp.request).mockRejectedValue(new Error("Host unreachable"));
    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");
    await expect(api.readMemory("DD00", 1, { timeoutMs: 1500, __c64uIntent: "user" } as never)).rejects.toThrow();
    const messages = getLogs().map((entry) => entry.message);
    expect(messages).toContain("C64 API memory read failed");
    expect(messages).not.toContain("C64 API upload failed");
  });

  it("does NOT reroute body-carrying writes — writeMemoryBlock stays on the patched fetch", async () => {
    // Guard the conservative scope: only bodyless readMemory uses CapacitorHttp.request.
    // Binary-body marshalling must remain on the battle-tested fetch path.
    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");
    await api.writeMemoryBlock("0400", new Uint8Array([1, 2, 3]), { __c64uIntent: "system" } as never);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(CapacitorHttp.request).not.toHaveBeenCalled();
  });

  it("still uses standard fetch on web (non-native) platforms", async () => {
    delete (globalThis as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__;
    (globalThis as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = false;

    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");
    await api.getInfo({ timeoutMs: 1500, __c64uIntent: "system", __c64uBypassCache: true } as never);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(CapacitorHttp.request).not.toHaveBeenCalled();
  });

  it("attaches the refused transport class to a connect failure Android reports at once", async () => {
    vi.mocked(CapacitorHttp.request).mockRejectedValue(new Error("Failed to connect to /192.0.2.50:80"));
    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");

    const error = await api
      .getInfo({ timeoutMs: 1500, __c64uIntent: "system", __c64uBypassCache: true } as never)
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ c64uTransportClass: "refused" });
  });

  it("classes a fast refusal as refused even when the network status read after it is slow", async () => {
    let clock = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    vi.spyOn(offlineStartup, "readNativeNetworkStatus").mockImplementation(async () => {
      clock += 400;
      return { connected: true, transport: "wifi" } as never;
    });
    vi.mocked(CapacitorHttp.request).mockImplementation(async () => {
      clock += 20;
      throw new Error("Failed to connect to /192.0.2.50:80");
    });
    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");

    const error = await api
      .getInfo({ timeoutMs: 1500, __c64uIntent: "system", __c64uBypassCache: true } as never)
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ c64uTransportClass: "refused" });
  });

  it("attaches the timeout transport class to a native connect timeout", async () => {
    vi.mocked(CapacitorHttp.request).mockRejectedValue(
      new Error("failed to connect to /192.0.2.50 (port 80) from /192.0.2.9 (port 40422) after 1500ms"),
    );
    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");

    const error = await api
      .getInfo({ timeoutMs: 1500, __c64uIntent: "system", __c64uBypassCache: true } as never)
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ c64uTransportClass: "timeout" });
  });

  it("keeps the firmware errors of a JSON error response on the thrown error", async () => {
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      status: 404,
      headers: { "Content-Type": "application/json" },
      data: { errors: ["Network Host Resolve Error"] },
      url: `${DEVICE_BASE}/v1/streams/audio:start`,
    } as never);
    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");

    const error = await api.startStream("audio", "192.0.2.9:11001").catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      c64uHttpStatus: 404,
      c64uResponseBodyIsJson: true,
      c64uFirmwareErrors: ["Network Host Resolve Error"],
    });
  });

  it("marks a bare 404 as having no JSON body", async () => {
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      status: 404,
      headers: { "Content-Type": "text/plain" },
      data: "Not Found",
      url: `${DEVICE_BASE}/v1/machine:input`,
    } as never);
    const api = new C64API(DEVICE_BASE, undefined, "192.0.2.50");

    const error = await api.startStream("audio", "192.0.2.9:11001").catch((caught: unknown) => caught);

    expect(error).toMatchObject({ c64uHttpStatus: 404, c64uResponseBodyIsJson: false, c64uFirmwareErrors: [] });
  });
});
