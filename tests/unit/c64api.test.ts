/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CapacitorHttp } from "@capacitor/core";
import {
  C64API,
  ConfigResponse,
  getC64API,
  updateC64APIConfig,
  applyC64APIRuntimeConfig,
  C64_DEFAULTS,
  resolveDeviceHostFromStorage,
  INTERACTIVE_CONTROL_TIMEOUT_MS,
  BACKGROUND_REQUEST_TIMEOUT_MS,
} from "@/lib/c64api";
import { clearPassword as clearStoredPassword, setPassword as storePassword } from "@/lib/secureStorage";
import { completeSavedDeviceVerification, getSelectedSavedDevice } from "@/lib/savedDevices/store";
import { addErrorLog, addLog } from "@/lib/logging";
import { resetConfigWriteThrottle } from "@/lib/config/configWriteThrottle";
import { loadConfigWriteLedger, wasConfigStoreReplaced } from "@/lib/config/configWriteLedger";
import { saveConfigWriteIntervalMs } from "@/lib/config/appSettings";
import { isFuzzModeEnabled, isFuzzSafeBaseUrl } from "@/lib/fuzz/fuzzMode";
import { getSmokeConfig, isSmokeModeEnabled, isSmokeReadOnlyEnabled } from "@/lib/smoke/smokeMode";
import { getDeviceStateSnapshot } from "@/lib/deviceInteraction/deviceStateStore";

import { CURRENT_DEVICE_HOST_KEY as DEVICE_HOST_KEY } from "@/lib/c64api/hostConfig";
import { peekPlayLaunchMount, recordPlayLaunchMount } from "@/lib/playback/playLaunchMounts";
const HAS_PASSWORD_KEY = "c64u_has_password";

const ensureWindow = () => {
  if (typeof window !== "undefined") return;
  const target = new EventTarget();
  const windowMock = {
    addEventListener: (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => target.addEventListener(type, listener, options),
    removeEventListener: (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ) => target.removeEventListener(type, listener, options),
    dispatchEvent: (event: Event) => target.dispatchEvent(event),
    location: { origin: "http://localhost" },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  Object.defineProperty(globalThis, "window", {
    value: windowMock,
    configurable: true,
  });
  if (typeof (globalThis as { CustomEvent?: typeof CustomEvent }).CustomEvent === "undefined") {
    class CustomEventShim<T = any> extends Event {
      detail?: T;
      constructor(type: string, params?: CustomEventInit<T>) {
        super(type, params);
        this.detail = params?.detail;
      }
    }
    Object.defineProperty(globalThis, "CustomEvent", {
      value: CustomEventShim,
      configurable: true,
    });
  }
};

const ensureLocalStorage = () => {
  if (typeof localStorage !== "undefined") return;
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
  });
};

ensureWindow();
ensureLocalStorage();

const fetchMock = vi.fn();
Object.defineProperty(globalThis, "fetch", {
  value: fetchMock,
  configurable: true,
});

const getFetchMock = () => fetchMock as unknown as ReturnType<typeof vi.fn>;

const okJsonResponse = (body: object = { errors: [] }) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const categoryConfigResponse = (category: string, items: Record<string, unknown>) =>
  okJsonResponse({
    [category]: {
      items,
    },
    errors: [],
  } satisfies ConfigResponse);

vi.mock("@/lib/logging", () => ({
  addErrorLog: vi.fn(),
  addLog: vi.fn(),
  buildErrorLogDetails: vi.fn((error: Error, details?: Record<string, unknown>) => ({
    ...details,
    error: error.message,
  })),
}));

vi.mock("@capacitor/core", () => ({
  CapacitorHttp: {
    request: vi.fn(),
  },
  Capacitor: {
    getPlatform: vi.fn(() => "web"),
    isNativePlatform: vi.fn(() => false),
  },
  registerPlugin: vi.fn(() => ({})),
}));

vi.mock("@/lib/fuzz/fuzzMode", () => ({
  isFuzzModeEnabled: vi.fn(() => false),
  isFuzzSafeBaseUrl: vi.fn(() => true),
}));

vi.mock("@/lib/smoke/smokeMode", () => ({
  getSmokeConfig: vi.fn(() => null),
  isSmokeModeEnabled: vi.fn(() => false),
  isSmokeReadOnlyEnabled: vi.fn(() => true),
}));

vi.mock("@/lib/deviceInteraction/deviceStateStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/deviceInteraction/deviceStateStore")>();
  return {
    ...actual,
    getDeviceStateSnapshot: vi.fn(() => ({
      state: "READY",
      connectionState: "REAL_CONNECTED",
      busyCount: 0,
      lastRequestAtMs: null,
      lastUpdatedAtMs: Date.now(),
      lastErrorMessage: null,
      lastSuccessAtMs: null,
      circuitOpenUntilMs: null,
    })),
  };
});

vi.mock("@/lib/secureStorage", () => ({
  setPassword: vi.fn(async () => {
    localStorage.setItem(HAS_PASSWORD_KEY, "1");
  }),
  getPassword: vi.fn(async () => null),
  clearPassword: vi.fn(async () => {
    localStorage.removeItem(HAS_PASSWORD_KEY);
  }),
  hasStoredPasswordFlag: vi.fn(() => false),
  getCachedPassword: vi.fn(() => null),
}));

const addErrorLogMock = addErrorLog as unknown as ReturnType<typeof vi.fn>;
const addLogMock = addLog as unknown as ReturnType<typeof vi.fn>;
const fuzzEnabledMock = isFuzzModeEnabled as unknown as ReturnType<typeof vi.fn>;
const fuzzSafeMock = isFuzzSafeBaseUrl as unknown as ReturnType<typeof vi.fn>;
const getSmokeConfigMock = getSmokeConfig as unknown as ReturnType<typeof vi.fn>;
const smokeEnabledMock = isSmokeModeEnabled as unknown as ReturnType<typeof vi.fn>;
const smokeReadOnlyMock = isSmokeReadOnlyEnabled as unknown as ReturnType<typeof vi.fn>;
const deviceStateSnapshotMock = getDeviceStateSnapshot as unknown as ReturnType<typeof vi.fn>;
const storePasswordMock = storePassword as unknown as ReturnType<typeof vi.fn>;
const clearPasswordMock = clearStoredPassword as unknown as ReturnType<typeof vi.fn>;
const capacitorHttpMock = CapacitorHttp.request as unknown as ReturnType<typeof vi.fn>;

const ascii = (value: string) => new TextEncoder().encode(value);

const setBE16 = (bytes: Uint8Array, offset: number, value: number) => {
  bytes[offset] = (value >> 8) & 0xff;
  bytes[offset + 1] = value & 0xff;
};

const setBE32 = (bytes: Uint8Array, offset: number, value: number) => {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
};

const createValidD64Blob = () => new Blob([new Uint8Array(174848)], { type: "application/octet-stream" });

const createValidPrgBlob = () => new Blob([Uint8Array.from([0x01, 0x08, 0x60])], { type: "application/octet-stream" });

const createValidSidBlob = () => {
  const bytes = new Uint8Array(0x77);
  bytes.set(ascii("PSID"), 0);
  setBE16(bytes, 4, 2);
  setBE16(bytes, 6, 0x76);
  setBE16(bytes, 14, 1);
  setBE16(bytes, 16, 1);
  bytes[0x76] = 0x60;
  return new Blob([bytes], { type: "application/octet-stream" });
};

const createValidModBlob = () => {
  const bytes = new Uint8Array(1084);
  bytes.set(ascii("M.K."), 1080);
  return new Blob([bytes], { type: "application/octet-stream" });
};

const createValidCrtBlob = (version: number = 0x0100) => {
  const bytes = new Uint8Array(80);
  bytes.set(ascii("C64 CARTRIDGE   "), 0);
  setBE32(bytes, 16, 64);
  setBE16(bytes, 20, version);
  bytes.set(ascii("CHIP"), 64);
  setBE32(bytes, 68, 16);
  return new Blob([bytes], { type: "application/octet-stream" });
};

describe("c64api timeout buckets", () => {
  it("exposes INTERACTIVE_CONTROL_TIMEOUT_MS = 1500 ms for user-tappable controls", () => {
    expect(INTERACTIVE_CONTROL_TIMEOUT_MS).toBe(1500);
  });

  it("exposes BACKGROUND_REQUEST_TIMEOUT_MS = 3000 ms for polling and prefetch", () => {
    expect(BACKGROUND_REQUEST_TIMEOUT_MS).toBe(3000);
  });

  it("keeps the interactive budget tighter than the background budget", () => {
    expect(INTERACTIVE_CONTROL_TIMEOUT_MS).toBeLessThan(BACKGROUND_REQUEST_TIMEOUT_MS);
  });
});

describe("c64api", () => {
  beforeEach(() => {
    localStorage.clear();
    addErrorLogMock.mockReset();
    addLogMock.mockReset();
    capacitorHttpMock.mockReset();
    fuzzEnabledMock.mockReset();
    fuzzSafeMock.mockReset();
    getSmokeConfigMock.mockReset();
    smokeEnabledMock.mockReset();
    smokeReadOnlyMock.mockReset();
    fetchMock.mockReset();
    fuzzEnabledMock.mockReturnValue(false);
    fuzzSafeMock.mockReturnValue(true);
    getSmokeConfigMock.mockReturnValue(null);
    smokeEnabledMock.mockReturnValue(false);
    smokeReadOnlyMock.mockReturnValue(true);
    deviceStateSnapshotMock.mockReturnValue({
      state: "READY",
      connectionState: "REAL_CONNECTED",
      busyCount: 0,
      lastRequestAtMs: null,
      lastUpdatedAtMs: Date.now(),
      lastErrorMessage: null,
      lastSuccessAtMs: null,
      circuitOpenUntilMs: null,
    });
    (globalThis as { __c64uAllowNativePlatform?: boolean }).__c64uAllowNativePlatform = false;
    (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor = undefined;
    resetConfigWriteThrottle();
    saveConfigWriteIntervalMs(0);
    (globalThis as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = false;
    storePasswordMock.mockReset();
    clearPasswordMock.mockReset();
  });

  afterAll(() => {
    const handles = (process as { _getActiveHandles?: () => any[] })._getActiveHandles?.() ?? [];
    if (process.env.C64U_DEBUG_HANDLES === "1") {
      const summary = handles.map((handle) => {
        const type = handle?.constructor?.name ?? "unknown";
        const hasRef = typeof handle?.hasRef === "function" ? handle.hasRef() : undefined;
        const idleTimeout = typeof handle?._idleTimeout === "number" ? handle._idleTimeout : undefined;
        const fd = typeof handle?.fd === "number" ? handle.fd : undefined;
        const socketInfo =
          type === "Socket"
            ? {
                localAddress: handle.localAddress,
                localPort: handle.localPort,
                remoteAddress: handle.remoteAddress,
                remotePort: handle.remotePort,
              }
            : undefined;
        return { type, hasRef, idleTimeout, fd, socketInfo };
      });
      console.log("c64api.test active handles:", summary);
    }
    handles.forEach((handle) => {
      if (handle?.constructor?.name === "Timeout") {
        try {
          clearTimeout(handle);
          clearInterval(handle);
        } catch {
          // ignore cleanup errors
        }
      }
    });
  });

  it("adds auth headers for password", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ errors: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const api = new C64API("http://c64u-device", "secret", "c64u-device");
    await api.getInfo();

    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers["X-Password"]).toBe("secret");
    expect(headers["X-C64U-Host"]).toBeUndefined();
    expect(fetchMock.mock.calls[0][1]?.credentials).toBe("omit");
  });

  it("attaches password header for configured http hosts", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ errors: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const api = new C64API("http://example.com", "secret", "example.com");
    await api.getInfo();

    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers["X-Password"]).toBe("secret");
  });

  it("fails on non-json 200 responses", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(
      new Response("not-json", {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    );

    const api = new C64API("http://c64u");
    await expect(api.getVersion()).rejects.toThrow("Malformed JSON response for /v1/version");
    expect(addErrorLogMock).toHaveBeenCalledWith(
      "C64 API parse failed",
      expect.objectContaining({
        status: 200,
        reason: "non-json-content-type",
        contentType: "text/plain",
      }),
    );
    expect(addLogMock).toHaveBeenCalledWith(
      "debug",
      "C64 API request",
      expect.objectContaining({
        method: "GET",
        path: "/v1/version",
        status: 200,
      }),
    );
  });

  it("logs and throws on http errors", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(new Response("fail", { status: 500, statusText: "Server Error" }));

    const api = new C64API("http://c64u");
    await expect(api.getInfo()).rejects.toThrow("HTTP 500");
    expect(addErrorLogMock).toHaveBeenCalled();
    expect(addLogMock).toHaveBeenCalledWith(
      "debug",
      "C64 API request",
      expect.objectContaining({
        method: "GET",
        path: "/v1/info",
        status: 500,
      }),
    );
  });

  it("blocks requests in fuzz mode for non-local base urls", async () => {
    const fetchMock = getFetchMock();
    fuzzEnabledMock.mockReturnValue(true);
    fuzzSafeMock.mockReturnValue(false);

    const api = new C64API("http://example.com");
    await expect(api.getInfo()).rejects.toThrow("Fuzz mode blocked request");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(addErrorLogMock).toHaveBeenCalledWith("Fuzz mode blocked real device request", expect.any(Object));
    expect(addErrorLogMock).toHaveBeenCalledTimes(1);
  });

  it("allows requests in fuzz mode for safe base urls", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ errors: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    fuzzEnabledMock.mockReturnValue(true);
    fuzzSafeMock.mockReturnValue(true);

    const api = new C64API("http://127.0.0.1");
    await expect(api.getInfo()).resolves.toBeTruthy();
    expect(fetchMock).toHaveBeenCalled();
  });

  it("blocks mutating requests in smoke read-only mode", async () => {
    const fetchMock = getFetchMock();
    smokeEnabledMock.mockReturnValue(true);
    smokeReadOnlyMock.mockReturnValue(true);

    const api = new C64API("http://c64u");
    await expect(api.saveConfig()).rejects.toThrow("Smoke mode blocked mutating request");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(addErrorLogMock).toHaveBeenCalledWith("Smoke mode blocked mutating request", expect.any(Object));
  });

  it("uses CapacitorHttp.request with native connect/read timeouts on native platforms", async () => {
    // BUG-066: native device REST must go through CapacitorHttp.request (with a real
    // native timeout) rather than the patched window.fetch (which sets no timeout and
    // lets a dead pooled connection hang indefinitely after the device reboots).
    (globalThis as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = true;
    (window as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = true;
    (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor = {
      isNativePlatform: () => true,
    };
    capacitorHttpMock.mockResolvedValue({
      status: 200,
      headers: { "content-type": "application/json" },
      data: { errors: [] },
      url: "http://c64u/v1/info",
    });

    const api = new C64API("http://c64u");
    const result = await api.getInfo();
    expect(result.errors).toEqual([]);
    expect(capacitorHttpMock).toHaveBeenCalled();
    const requestArgs = capacitorHttpMock.mock.calls[0][0] as { connectTimeout?: number; readTimeout?: number };
    expect(requestArgs.connectTimeout).toBeGreaterThan(0);
    expect(requestArgs.readTimeout).toBeGreaterThan(0);
    expect(getFetchMock()).not.toHaveBeenCalled();
  });

  it("does not persist runtime config updates", async () => {
    localStorage.setItem(HAS_PASSWORD_KEY, "1");
    localStorage.setItem(DEVICE_HOST_KEY, "saved-host");

    applyC64APIRuntimeConfig("http://runtime", "runtime-pass", "runtime-host");

    expect(localStorage.getItem("c64u_base_url")).toBeNull();
    expect(localStorage.getItem("c64u_password")).toBeNull();
    expect(localStorage.getItem(HAS_PASSWORD_KEY)).toBe("1");
    expect(localStorage.getItem(DEVICE_HOST_KEY)).toBe("saved-host");
  });

  it("includes an optional reason in runtime connection-change events", () => {
    const handler = vi.fn();
    window.addEventListener("c64u-connection-change", handler as EventListener);

    applyC64APIRuntimeConfig("http://runtime", "runtime-pass", "runtime-host", {
      reason: "saved-device-switch",
    });

    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: expect.objectContaining({
          reason: "saved-device-switch",
        }),
      }),
    );

    window.removeEventListener("c64u-connection-change", handler as EventListener);
  });

  it("holds the simulated device's token before listeners hear of the route to it", () => {
    const tokensSeenByListeners: (string | undefined)[] = [];
    const handler = () => tokensSeenByListeners.push(getC64API().getMockToken());
    window.addEventListener("c64u-connection-change", handler);

    applyC64APIRuntimeConfig("http://127.0.0.1:37297", undefined, "127.0.0.1:37297", { mockToken: "boot-token" });
    applyC64APIRuntimeConfig("http://runtime", "runtime-pass", "runtime-host");

    window.removeEventListener("c64u-connection-change", handler);
    expect(tokensSeenByListeners).toEqual(["boot-token", undefined]);
  });

  it("does not send the simulated device's token to a host entered in Settings", () => {
    applyC64APIRuntimeConfig("http://127.0.0.1:37297", undefined, "127.0.0.1:37297", { mockToken: "boot-token" });

    updateC64APIConfig("http://real-host", undefined, "real-host");

    expect(getC64API().getMockToken()).toBeUndefined();
  });

  it("migrates legacy base url into device host storage", () => {
    localStorage.setItem("c64u_base_url", "http://192.0.2.55");

    const resolvedHost = resolveDeviceHostFromStorage();

    expect(resolvedHost).toBe("192.0.2.55");
    expect(localStorage.getItem(DEVICE_HOST_KEY)).toBe("192.0.2.55");
  });

  it("handles non-string payloads on native platforms", async () => {
    (globalThis as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = true;
    (window as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = true;
    (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor = {
      isNativePlatform: () => true,
    };
    // CapacitorHttp parses a JSON response into an object (non-string `data`); the native
    // transport adapter must re-serialize it so the JSON parsing downstream still works.
    capacitorHttpMock.mockResolvedValue({
      status: 200,
      headers: { "content-type": "application/json" },
      data: { errors: [] },
      url: "http://c64u/v1/version",
    });

    const api = new C64API("http://c64u");
    const result = await api.getVersion();
    expect(result.errors).toEqual([]);
    expect(capacitorHttpMock).toHaveBeenCalled();
  });

  it("logs parse failures for invalid json responses", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(
      new Response("bad-json", {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const api = new C64API("http://c64u");
    await expect(api.getInfo()).rejects.toThrow("Malformed JSON response for /v1/info");
    expect(addErrorLogMock).toHaveBeenCalledWith(
      "C64 API parse failed",
      expect.objectContaining({
        status: 200,
        reason: "invalid-json",
        parseError: expect.any(String),
      }),
    );
  });

  it("throws for native http errors", async () => {
    (globalThis as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = true;
    (window as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = true;
    (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor = {
      isNativePlatform: () => true,
    };
    capacitorHttpMock.mockResolvedValue({
      status: 400,
      headers: { "content-type": "application/json" },
      data: { errors: ["bad"] },
      url: "http://c64u/v1/info",
    });

    const api = new C64API("http://c64u");
    await expect(api.getInfo()).rejects.toThrow("HTTP 400");
    expect(addErrorLogMock).toHaveBeenCalled();
  });

  it("updates config and dispatches connection change", async () => {
    const handler = vi.fn();
    window.addEventListener("c64u-connection-change", handler as EventListener);

    updateC64APIConfig("http://host", "pw", "host");
    await storePasswordMock.mock.results[0]?.value;
    expect(localStorage.getItem("c64u_base_url")).toBeNull();
    expect(localStorage.getItem("c64u_password")).toBeNull();
    expect(storePasswordMock).toHaveBeenCalledWith("pw");
    expect(localStorage.getItem(DEVICE_HOST_KEY)).toBe("host");
    expect(localStorage.getItem("c64u_device_host")).toBe("host");
    expect(storePasswordMock).toHaveBeenCalledWith("pw");
    expect(handler).toHaveBeenCalled();

    window.removeEventListener("c64u-connection-change", handler as EventListener);
  });

  it("clears stored password when omitted and derives device host", () => {
    updateC64APIConfig("http://host", "pw", "host");
    updateC64APIConfig("http://device");
    expect(localStorage.getItem("c64u_password")).toBeNull();
    expect(localStorage.getItem(HAS_PASSWORD_KEY)).toBeNull();
    expect(localStorage.getItem(DEVICE_HOST_KEY)).toBe("device");
    expect(localStorage.getItem("c64u_base_url")).toBeNull();
    expect(clearPasswordMock).toHaveBeenCalled();
  });

  it("avoids localhost fallback when device host is stored", () => {
    localStorage.setItem(DEVICE_HOST_KEY, "real-device");
    updateC64APIConfig("http://localhost");
    expect(localStorage.getItem(DEVICE_HOST_KEY)).toBe("real-device");

    applyC64APIRuntimeConfig("http://localhost");
    const snapshot = getC64API().getDeviceHost();
    expect(snapshot).toBe("real-device");
  });

  it("preserves localhost routing for mock smoke mode even when a remote host is stored", () => {
    localStorage.setItem(DEVICE_HOST_KEY, "real-device");
    smokeEnabledMock.mockReturnValue(true);
    getSmokeConfigMock.mockReturnValue({ target: "mock", readOnly: false, debugLogging: true });

    updateC64APIConfig("http://localhost:39877");
    expect(localStorage.getItem(DEVICE_HOST_KEY)).toBe("localhost:39877");

    applyC64APIRuntimeConfig("http://localhost:39877");
    expect(getC64API().getDeviceHost()).toBe("localhost:39877");
  });

  it("uses stored device host when default hostname would otherwise be used", () => {
    localStorage.setItem(DEVICE_HOST_KEY, "192.0.2.55");

    applyC64APIRuntimeConfig("http://c64u");

    expect(getC64API().getDeviceHost()).toBe("192.0.2.55");
  });

  it("uploads cartridge files and handles upload failures", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ errors: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const api = new C64API("http://c64u");
    const payload = createValidCrtBlob(0x0101);
    const result = await api.runCartridgeUpload(payload, { filename: "Demo.crt" });
    expect(result.errors).toEqual([]);

    fetchMock.mockResolvedValueOnce(new Response("fail", { status: 500, statusText: "Server Error" }));
    await expect(api.runCartridgeUpload(payload, { filename: "Demo.crt" })).rejects.toThrow("HTTP 500");
    expect(addErrorLogMock).toHaveBeenCalledWith("CRT upload failed", expect.any(Object));
  });

  it("maps failed fetch in SID uploads to host unreachable", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    const api = new C64API("http://c64u");
    const payload = createValidSidBlob();

    await expect(api.playSidUpload(payload)).rejects.toThrow("Host unreachable");
  });

  it("maps unknown host errors in SID uploads to DNS unreachable", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockRejectedValue(new TypeError("Unknown host"));

    const api = new C64API("http://c64u");
    const payload = createValidSidBlob();

    await expect(api.playSidUpload(payload)).rejects.toThrow("Host unreachable (DNS)");
  });

  it("reports a timed out control request as no answer within its time limit, not as host unreachable", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockRejectedValueOnce(new Error("Request timed out"));

    const api = new C64API("http://c64u");
    await expect(api.machineReset()).rejects.toThrow("The C64 did not answer within 1.5 s");
  });

  it("does not retry user-triggered GET requests after a network failure", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    const api = new C64API("http://c64u");

    await expect(api.getInfo({ __c64uBypassCache: true })).rejects.toThrow("Host unreachable");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(addLogMock).not.toHaveBeenCalledWith(
      "warn",
      "C64 API retry scheduled after scheduled timeout",
      expect.anything(),
    );
  });

  describe("runner launch time limits and timeout messages", () => {
    const answerAfter = (delayMs: number) =>
      getFetchMock().mockImplementation(
        (_url: string, options?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(okJsonResponse()), delayMs);
            options?.signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                reject(new DOMException("Aborted", "AbortError"));
              },
              { once: true },
            );
          }),
      );

    afterEach(() => {
      vi.useRealTimers();
    });

    it("lets a PRG run upload succeed when the C64 answers after 5.7 s", async () => {
      vi.useFakeTimers();
      answerAfter(5_670);
      const pending = new C64API("http://c64u").runPrgUpload(createValidPrgBlob(), { filename: "schlumpf.prg" });
      void pending.catch(() => {});

      await vi.advanceTimersByTimeAsync(5_670);

      await expect(pending).resolves.toEqual({ errors: [] });
    });

    it("lets a PRG run by path succeed when the C64 answers after 5.7 s", async () => {
      vi.useFakeTimers();
      answerAfter(5_670);
      const pending = new C64API("http://c64u").runPrg("/Usb0/schlumpf.prg");
      void pending.catch(() => {});

      await vi.advanceTimersByTimeAsync(5_670);

      await expect(pending).resolves.toEqual({ errors: [] });
    });

    it("names the 15 s time limit, not an unreachable host, when a PRG run upload gets no answer", async () => {
      vi.useFakeTimers();
      answerAfter(60_000);
      const pending = new C64API("http://c64u").runPrgUpload(createValidPrgBlob(), { filename: "schlumpf.prg" });
      void pending.catch(() => {});

      await vi.advanceTimersByTimeAsync(15_000);

      await expect(pending).rejects.toThrow("The C64 did not answer within 15 s");
      await expect(pending).rejects.not.toThrow(/host unreachable/i);
    });

    it("names the time limit, not an unreachable host, when a control request gets no answer", async () => {
      vi.useFakeTimers();
      answerAfter(60_000);
      const pending = new C64API("http://c64u").machineReset();
      void pending.catch(() => {});

      await vi.advanceTimersByTimeAsync(INTERACTIVE_CONTROL_TIMEOUT_MS);

      await expect(pending).rejects.toThrow("The C64 did not answer within 1.5 s");
    });

    it("still reports a genuine network failure on a runner upload as host unreachable", async () => {
      getFetchMock().mockRejectedValue(new TypeError("Failed to fetch"));

      await expect(
        new C64API("http://c64u").runPrgUpload(createValidPrgBlob(), { filename: "schlumpf.prg" }),
      ).rejects.toThrow(/^Host unreachable$/);
    });

    it("still reports a genuine network failure on a control request as host unreachable", async () => {
      getFetchMock().mockRejectedValueOnce(new TypeError("Failed to fetch"));

      await expect(new C64API("http://c64u").machineReset()).rejects.toThrow(/^Host unreachable$/);
    });
  });

  it("applies the interactive 1500 ms timeout to machine actions", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = getFetchMock();
      fetchMock.mockImplementation(
        (_url: string, options?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            options?.signal?.addEventListener(
              "abort",
              () => {
                reject(new DOMException("Aborted", "AbortError"));
              },
              { once: true },
            );
          }),
      );

      const api = new C64API("http://c64u");
      const pending = api.machineReset();
      void pending.catch(() => {});

      await vi.advanceTimersByTimeAsync(1499);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).rejects.toThrow("The C64 did not answer within 1.5 s");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies the interactive 1500 ms timeout to stream actions", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = getFetchMock();
      fetchMock.mockImplementation(
        (_url: string, options?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            options?.signal?.addEventListener(
              "abort",
              () => {
                reject(new DOMException("Aborted", "AbortError"));
              },
              { once: true },
            );
          }),
      );

      const api = new C64API("http://c64u");
      const pendingStart = api.startStream("audio", "192.0.2.20");
      void pendingStart.catch(() => {});

      await vi.advanceTimersByTimeAsync(1499);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      await expect(pendingStart).rejects.toThrow("The C64 did not answer within 1.5 s");

      const pendingStop = api.stopStream("audio");
      void pendingStop.catch(() => {});
      await vi.advanceTimersByTimeAsync(1500);
      await expect(pendingStop).rejects.toThrow("The C64 did not answer within 1.5 s");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies the interactive 1500 ms timeout to batch config writes", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = getFetchMock();
      fetchMock.mockImplementation((input: RequestInfo | URL, options?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/v1/configs/U64%20Specific%20Settings")) {
          return Promise.resolve(
            categoryConfigResponse("U64 Specific Settings", {
              "CPU Speed": {
                selected: " 1",
                options: [" 1", " 2", " 4"],
              },
              "Turbo Control": {
                selected: "Off",
                options: ["Off", "Manual", "U64 Turbo Registers", "TurboEnable Bit"],
              },
            }),
          );
        }
        return new Promise<Response>((_resolve, reject) => {
          options?.signal?.addEventListener(
            "abort",
            () => {
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
      });

      const api = new C64API("http://c64u");
      const pending = api.updateConfigBatch({
        "U64 Specific Settings": {
          "CPU Speed": "2",
          "Turbo Control": "Manual",
        },
      });
      void pending.catch(() => {});

      await vi.advanceTimersByTimeAsync(1499);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).rejects.toThrow("The C64 did not answer within 1.5 s");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies the interactive default timeout to user-triggered requests", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = getFetchMock();
      fetchMock.mockImplementation(
        (_url: string, options?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            options?.signal?.addEventListener(
              "abort",
              () => {
                reject(new DOMException("Aborted", "AbortError"));
              },
              { once: true },
            );
          }),
      );

      const api = new C64API("http://c64u");
      const pending = api.getInfo({ __c64uBypassCache: true });
      void pending.catch(() => {});

      await vi.advanceTimersByTimeAsync(INTERACTIVE_CONTROL_TIMEOUT_MS - 1);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).rejects.toThrow("The C64 did not answer within 1.5 s");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry background requests inside the active REST handler after timeouts (HARD9-023)", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = getFetchMock();
      fetchMock.mockImplementation(() => new Promise<Response>(() => {}));

      const api = new C64API("http://c64u");
      const pending = api.getInfo({ __c64uIntent: "background", __c64uBypassCache: true });
      void pending.catch(() => {});

      await vi.advanceTimersByTimeAsync(2999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);

      await expect(pending).rejects.toThrow("The C64 did not answer within 3 s");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(addLogMock).not.toHaveBeenCalledWith(
        "warn",
        "C64 API retry scheduled after scheduled timeout",
        expect.anything(),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("classifies long background timeouts as expected without starting a retry", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = getFetchMock();
      fetchMock.mockImplementation(() => new Promise<Response>(() => {}));

      const api = new C64API("http://c64u");
      const pending = api.getInfo({
        __c64uIntent: "background",
        __c64uBypassCache: true,
        timeoutMs: 6001,
      });
      void pending.catch(() => {});

      await vi.advanceTimersByTimeAsync(6001);

      await expect(pending).rejects.toThrow("The C64 did not answer within 6 s");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(addErrorLogMock).not.toHaveBeenCalledWith("C64 API request failed", expect.anything());
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts idle retry backoff immediately when caller aborts the request", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = getFetchMock();
      fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(
        new Response(JSON.stringify({ errors: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      deviceStateSnapshotMock.mockReturnValue({
        state: "READY",
        connectionState: "REAL_CONNECTED",
        busyCount: 0,
        lastUpdatedAtMs: Date.now() - 15000,
        lastErrorMessage: null,
        lastSuccessAtMs: Date.now() - 15000,
        circuitOpenUntilMs: null,
      });

      const api = new C64API("http://c64u");
      const controller = new AbortController();
      const pending = api.getInfo({ signal: controller.signal });
      void pending.catch(() => {});

      await Promise.resolve();
      controller.abort();
      await vi.runAllTimersAsync();

      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("dedupes concurrent identical read requests while one request is in flight", async () => {
    let resolveFetch: ((value: Response) => void) | null = null;
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const api = new C64API("http://c64u");
    const first = api.getInfo();
    const second = api.getInfo();

    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(resolveFetch).not.toBeNull();
    resolveFetch?.(
      new Response(JSON.stringify({ errors: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(first).resolves.toEqual(expect.objectContaining({ errors: [] }));
    await expect(second).resolves.toEqual(expect.objectContaining({ errors: [] }));
    expect(addLogMock).toHaveBeenCalledWith(
      "debug",
      "C64 API in-flight dedupe hit",
      expect.objectContaining({ method: "GET", path: "/v1/info" }),
    );
  });

  it("replays recent identical read responses within the request budget window", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = getFetchMock();
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ errors: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

      const api = new C64API("http://c64u");
      await expect(api.getInfo()).resolves.toEqual(expect.objectContaining({ errors: [] }));
      await expect(api.getInfo()).resolves.toEqual(expect.objectContaining({ errors: [] }));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(addLogMock).toHaveBeenCalledWith(
        "debug",
        "C64 API request budget replay hit",
        expect.objectContaining({ method: "GET", path: "/v1/info" }),
      );

      await vi.advanceTimersByTimeAsync(501);
      await expect(api.getInfo()).resolves.toEqual(expect.objectContaining({ errors: [] }));
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retain oversized read responses in the request budget replay cache", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = getFetchMock();
      fetchMock.mockResolvedValue(
        new Response(
          JSON.stringify({
            errors: [],
            payload: "x".repeat(70 * 1024),
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
      );

      const api = new C64API("http://c64u");
      await expect(api.getInfo()).resolves.toEqual(expect.objectContaining({ errors: [] }));
      await expect(api.getInfo()).resolves.toEqual(expect.objectContaining({ errors: [] }));

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(addLogMock).toHaveBeenCalledWith(
        "debug",
        "Skipping oversized C64 API request budget value",
        expect.objectContaining({
          maxBytes: 64 * 1024,
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("bypasses read dedupe and budget replay when bypassCache is true", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ errors: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const api = new C64API("http://c64u");
    await expect(api.getInfo()).resolves.toEqual(expect.objectContaining({ errors: [] }));
    await expect(api.getInfo({ __c64uBypassCache: true })).resolves.toEqual(expect.objectContaining({ errors: [] }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("clears read budget replay after successful mutation", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = getFetchMock();
      fetchMock.mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/v1/configs/Audio%20Mixer")) {
          return Promise.resolve(
            categoryConfigResponse("Audio Mixer", {
              "Vol UltiSid 1": {
                selected: "0 dB",
                options: ["0 dB", "+6 dB"],
              },
            }),
          );
        }
        return Promise.resolve(okJsonResponse());
      });

      const api = new C64API("http://c64u");
      await expect(api.getInfo()).resolves.toEqual(expect.objectContaining({ errors: [] }));
      await expect(api.setConfigValue("Audio Mixer", "Vol UltiSid 1", "+6 dB")).resolves.toEqual(
        expect.objectContaining({ errors: [] }),
      );
      await expect(api.getInfo()).resolves.toEqual(expect.objectContaining({ errors: [] }));

      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not dedupe concurrent mutating requests", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(
              new Response(JSON.stringify({ errors: [] }), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
          }, 0);
        }),
    );

    const api = new C64API("http://c64u");
    const first = api.machineReset();
    const second = api.machineReset();
    await Promise.all([first, second]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("writes a numeric value to an enum item by mapping it to the matching declared option", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/configs/Drive%20A%20Settings") && !url.includes("?value=")) {
        return Promise.resolve(
          categoryConfigResponse("Drive A Settings", {
            "Drive Bus ID": { selected: "8", options: ["8", "9", "10", "11"] },
            Padded: { selected: " 1", options: [" 1", " 2", "16"] },
          }),
        );
      }
      return Promise.resolve(okJsonResponse());
    });
    const api = new C64API("http://c64u");

    await api.setConfigValue("Drive A Settings", "Drive Bus ID", 9);
    await api.setConfigValue("Drive A Settings", "Padded", 2);
    await api.updateConfigBatch({ "Drive A Settings": { "Drive Bus ID": 10 } });
    await expect(api.setConfigValue("Drive A Settings", "Drive Bus ID", 12)).rejects.toThrow(
      "is not one of the declared options",
    );

    const writes = fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.includes("value="));
    expect(writes).toContain("http://c64u/v1/configs/Drive%20A%20Settings/Drive%20Bus%20ID?value=9");
    expect(writes).toContain("http://c64u/v1/configs/Drive%20A%20Settings/Padded?value=%202");
    expect(writes.some((url) => url.includes("Drive%20Bus%20ID?value=10"))).toBe(true);
  });

  it("builds request urls for config writes and machine actions", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/configs/Audio%20Mixer")) {
        return Promise.resolve(
          categoryConfigResponse("Audio Mixer", {
            "Vol UltiSid 1": {
              selected: "0 dB",
              options: ["0 dB", "+6 dB"],
            },
          }),
        );
      }
      if (url.endsWith("/v1/configs/Audio")) {
        return Promise.resolve(
          categoryConfigResponse("Audio", {
            Volume: {
              selected: "0 dB",
              options: ["0 dB"],
            },
          }),
        );
      }
      return Promise.resolve(okJsonResponse());
    });

    const api = new C64API("http://c64u");
    await api.setConfigValue("Audio Mixer", "Vol UltiSid 1", "+6 dB");
    await api.saveConfig();
    await api.loadConfig();
    await api.resetConfig();
    await api.updateConfigBatch({ Audio: { Volume: "0 dB" } });
    await api.machineReset();
    await api.machineReboot();
    await api.machinePause();
    await api.machineResume();
    await api.machinePowerOff();
    await api.machineMenuButton();

    const calls = fetchMock.mock.calls.map((call) => call[0]);
    expect(calls).toContain("http://c64u/v1/configs/Audio%20Mixer/Vol%20UltiSid%201?value=%2B6%20dB");
    expect(calls).toContain("http://c64u/v1/configs:save_to_flash");
    expect(calls).toContain("http://c64u/v1/machine:resume");
  });

  it("records each accepted config write as this phone's, and a rejected one not at all", async () => {
    localStorage.removeItem("c64u_config_writes:http://c64u");
    const fetchMock = getFetchMock();
    const mixer = categoryConfigResponse("Audio Mixer", {
      "Vol UltiSid 1": { selected: "0 dB", options: ["0 dB", "+6 dB"] },
      "Vol UltiSid 2": { selected: "0 dB", options: ["0 dB", "+6 dB"] },
    });
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("Vol%20UltiSid%202?value="))
        return Promise.resolve(okJsonResponse({ errors: ["Value rejected"] }));
      if (url.endsWith("/v1/configs/Clock")) {
        return Promise.resolve(categoryConfigResponse("Clock", { Hour: { selected: "1", options: ["1", "12"] } }));
      }
      return Promise.resolve(url.endsWith("/v1/configs/Audio%20Mixer") ? mixer.clone() : okJsonResponse());
    });

    const api = new C64API("http://c64u");
    await api.setConfigValue("Audio Mixer", "Vol UltiSid 1", "+6 dB");
    await expect(api.setConfigValue("Audio Mixer", "Vol UltiSid 2", "+6 dB")).rejects.toThrow();
    await api.updateConfigBatch({ Clock: { Hour: "12" } });

    expect(loadConfigWriteLedger("http://c64u")).toEqual({
      "Audio Mixer": { "Vol UltiSid 1": "+6 dB" },
      Clock: { Hour: "12" },
    });
  });

  it.each([
    ["a single-item write", (api: C64API) => api.setConfigValue("Clock", "Hour", "12")],
    ["a batch write", (api: C64API) => api.updateConfigBatch({ Clock: { Hour: "12", Minute: "30" } })],
  ])(
    "files %s under the device that accepted it when the device is switched before it is recorded",
    async (_, write) => {
      localStorage.removeItem("c64u_config_writes:http://c64u");
      localStorage.removeItem("c64u_config_writes:http://u64");
      const clock = categoryConfigResponse("Clock", {
        Hour: { selected: "1", options: ["1", "12"] },
        Minute: { selected: "0", options: ["0", "30"] },
      });
      getFetchMock().mockImplementation((input: RequestInfo | URL) =>
        Promise.resolve(String(input).endsWith("/v1/configs/Clock") ? clock.clone() : okJsonResponse()),
      );
      const api = new C64API("http://c64u");
      const assertAccepted = (api as unknown as { assertConfigWriteAccepted: (...args: unknown[]) => void })
        .assertConfigWriteAccepted;
      vi.spyOn(
        api as unknown as { assertConfigWriteAccepted: () => void },
        "assertConfigWriteAccepted",
      ).mockImplementation(function (this: unknown, ...args: unknown[]) {
        api.setDeviceHost("u64");
        return assertAccepted.apply(this, args);
      });

      await write(api);

      expect(loadConfigWriteLedger("http://u64")).toEqual({});
      expect(loadConfigWriteLedger("http://c64u").Clock?.Hour).toBe("12");
    },
  );

  it.each([
    ["loading from flash", (api: C64API) => api.loadConfig()],
    ["resetting to default", (api: C64API) => api.resetConfig()],
  ])("marks the whole config store of the device as replaced after %s", async (_, replace) => {
    localStorage.removeItem("c64u_config_store_replaced:http://c64u");
    getFetchMock().mockResolvedValue(okJsonResponse());

    await replace(new C64API("http://c64u"));

    expect(wasConfigStoreReplaced("http://c64u")).toBe(true);
    expect(wasConfigStoreReplaced("http://u64")).toBe(false);
  });

  it("does not mark the config store as replaced when the firmware rejects the load", async () => {
    localStorage.removeItem("c64u_config_store_replaced:http://c64u");
    getFetchMock().mockResolvedValue(okJsonResponse({ errors: ["flash empty"] }));

    await expect(new C64API("http://c64u").loadConfig()).rejects.toThrow();

    expect(wasConfigStoreReplaced("http://c64u")).toBe(false);
  });

  it("does not inspect successful machine-control response bodies", async () => {
    const fetchMock = getFetchMock();
    const clone = vi.fn(() => {
      throw new Error("machine-control success body should not be inspected");
    });
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      clone,
    } as unknown as Response);

    const api = new C64API("http://c64u");

    await expect(api.machineResume()).resolves.toEqual({ errors: [] });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://c64u/v1/machine:resume",
      expect.objectContaining({
        method: "PUT",
      }),
    );
  });

  it("does not inspect successful stream-stop response bodies", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(new Response("OK", { status: 200, headers: { "content-type": "text/plain" } }));

    const api = new C64API("http://c64u");

    await expect(api.stopStream("audio")).resolves.toEqual({ errors: [] });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://c64u/v1/streams/audio:stop",
      expect.objectContaining({
        method: "PUT",
      }),
    );
  });

  it("starts and stops a stream over Wi-Fi with the options of the REST API", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation(async () => okJsonResponse({ errors: [] }));
    const api = new C64API("http://c64u");
    const options = { channelMode: "mono", sampleRate: 24000, frameInterval: 5, palette: true } as const;

    await api.startWifiStream("video", "192.0.2.20:11000", options);
    await api.startWifiStream("audio", "192.0.2.20:11001", options);
    await api.stopStream("video", { link: "wifi" });

    expect(fetchMock.mock.calls.map(([url]) => decodeURIComponent(String(url)))).toEqual([
      "http://c64u/v1/streams/video:start_wifi?ip=192.0.2.20:11000&frame_interval=5&palette=1",
      "http://c64u/v1/streams/audio:start_wifi?ip=192.0.2.20:11001&channel_mode=mono&sample_rate=24000",
      "http://c64u/v1/streams/video:stop_wifi",
    ]);
  });

  it("rejects a Wi-Fi start that the firmware answers with errors", async () => {
    getFetchMock().mockResolvedValue(okJsonResponse({ errors: ["no buffer"] }));
    const options = { channelMode: "auto", sampleRate: 48000, frameInterval: 1, palette: false } as const;
    await expect(new C64API("http://c64u").startWifiStream("video", "192.0.2.20:11000", options)).rejects.toThrow(
      "no buffer",
    );
  });

  it("lists the running streams and leaves out entries it cannot read", async () => {
    const entry = { stream: "video", interface: "wifi", source_ip: "192.0.2.65", ip: "192.0.2.20:11000" };
    getFetchMock().mockResolvedValue(okJsonResponse({ streams: [entry, null, { stream: 7 }], errors: [] }));
    const streams = await new C64API("http://c64u").listStreams();
    expect(streams).toHaveLength(1);
    expect(streams[0]).toMatchObject(entry);
  });

  it("takes a screenshot as a PNG", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(
      new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "content-type": "image/png" } }),
    );
    const blob = await new C64API("http://c64u").takeScreenshot();
    expect(blob.type).toBe("image/png");
    expect(blob.size).toBe(4);
    expect(String(fetchMock.mock.calls[0][0])).toBe("http://c64u/v1/machine:screenshot?format=png");
  });

  it.each([
    [501, JSON.stringify({ errors: ["not available"] }), ["not available"]],
    [404, "Not found", ["Not found"]],
  ])("reports a refused screenshot with its status %i and reasons", async (status, body, reasons) => {
    getFetchMock().mockResolvedValue(new Response(body, { status }));
    await expect(new C64API("http://c64u").takeScreenshot()).rejects.toMatchObject({
      c64uHttpStatus: status,
      c64uFirmwareErrors: reasons,
    });
  });

  it("rejects stream start when firmware reports body errors on HTTP 200", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(okJsonResponse({ errors: ["stream unavailable"] }));

    const api = new C64API("http://c64u");

    await expect(api.startStream("audio", "192.0.2.20")).rejects.toThrow(
      "Firmware rejected stream audio start: stream unavailable",
    );
  });

  it("rejects stream stop when firmware reports body errors on HTTP 200 despite skipped non-json compatibility", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(okJsonResponse({ errors: ["stream not active"] }));

    const api = new C64API("http://c64u");

    await expect(api.stopStream("audio")).rejects.toThrow("Firmware rejected stream audio stop: stream not active");
  });

  it("reads machine input state through the REST input endpoint", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(okJsonResponse({ errors: [], keyboard: { inputs: ["a"] }, joysticks: [] }));

    const api = new C64API("http://c64u");

    await expect(api.getMachineInputState()).resolves.toMatchObject({
      keyboard: { inputs: ["a"] },
      joysticks: [],
    });
    expect(fetchMock).toHaveBeenCalledWith("http://c64u/v1/machine:input", expect.any(Object));
  });

  // HARD12-017
  it("sends a machine input event batch as a POST with a JSON body", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(okJsonResponse({ errors: [], keyboard: { inputs: [] }, joysticks: [] }));

    const api = new C64API("http://c64u");
    await api.sendMachineInputBatch({
      events: [{ kind: "joystick", port: 2, inputs: ["up", "fire"], transition: "press" }],
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "http://c64u/v1/machine:input",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          events: [{ kind: "joystick", port: 2, inputs: ["up", "fire"], transition: "press" }],
        }),
      }),
    );
  });

  it("rejects a machine input batch when firmware reports body errors on HTTP 200", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(okJsonResponse({ errors: ["invalid batch"], keyboard: { inputs: [] }, joysticks: [] }));

    const api = new C64API("http://c64u");

    await expect(api.sendMachineInputBatch({ events: [{ kind: "release_all" }] })).rejects.toThrow(
      "Firmware rejected machine input event batch: invalid batch",
    );
  });

  it("encodes joystick swap config writes with the expected category and item", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/configs/U64%20Specific%20Settings")) {
        return Promise.resolve(
          categoryConfigResponse("U64 Specific Settings", {
            "Joystick Swapper": {
              selected: "Normal",
              options: ["Normal", "Swapped"],
            },
          }),
        );
      }
      return Promise.resolve(okJsonResponse());
    });

    const api = new C64API("http://c64u");
    await api.setConfigValue("U64 Specific Settings", "Joystick Swapper", "Swapped");

    expect(fetchMock.mock.calls).toContainEqual([
      "http://c64u/v1/configs/U64%20Specific%20Settings/Joystick%20Swapper?value=Swapped",
      expect.objectContaining({
        method: "PUT",
      }),
    ]);
  });

  it("throws when firmware returns errors for single config writes", async () => {
    const fetchMock = getFetchMock();
    fetchMock
      .mockResolvedValueOnce(
        categoryConfigResponse("Audio Mixer", {
          "Vol UltiSid 1": {
            selected: "0 dB",
            options: ["0 dB", "+6 dB"],
          },
        }),
      )
      .mockResolvedValueOnce(okJsonResponse({ errors: ["Firmware refused value"] }));

    const api = new C64API("http://c64u");

    await expect(api.setConfigValue("Audio Mixer", "Vol UltiSid 1", "+6 dB")).rejects.toMatchObject({
      name: "FirmwareConfigWriteError",
      code: "FIRMWARE_WRITE_REJECTED",
      category: "Audio Mixer",
      item: "Vol UltiSid 1",
      value: "+6 dB",
      firmwareErrors: ["Firmware refused value"],
    });
  });

  it("throws when firmware returns errors for batch config writes", async () => {
    const fetchMock = getFetchMock();
    fetchMock
      .mockResolvedValueOnce(
        categoryConfigResponse("Audio", {
          Volume: {
            selected: "0 dB",
            options: ["0 dB", "+6 dB"],
          },
        }),
      )
      .mockResolvedValueOnce(okJsonResponse({ errors: ["Value rejected"] }));

    const api = new C64API("http://c64u");

    await expect(api.updateConfigBatch({ Audio: { Volume: "+6 dB" } })).rejects.toMatchObject({
      name: "FirmwareConfigWriteError",
      code: "FIRMWARE_WRITE_REJECTED",
      firmwareErrors: ["Value rejected"],
    });
  });

  it("canonicalizes padded enum writes before sending the config PUT", async () => {
    const fetchMock = getFetchMock();
    fetchMock
      .mockResolvedValueOnce(
        categoryConfigResponse("U64 Specific Settings", {
          "CPU Speed": {
            selected: " 1",
            options: [" 1", " 2", " 4"],
          },
        }),
      )
      .mockResolvedValueOnce(okJsonResponse());

    const api = new C64API("http://c64u");

    await api.setConfigValue("U64 Specific Settings", "CPU Speed", "4");

    expect(fetchMock).toHaveBeenLastCalledWith(
      "http://c64u/v1/configs/U64%20Specific%20Settings/CPU%20Speed?value=%204",
      expect.objectContaining({ method: "PUT" }),
    );
  });

  it("pads legacy C64U CPU speed batch writes when live config lacks option metadata", async () => {
    const fetchMock = getFetchMock();
    const selectedDevice = getSelectedSavedDevice();
    if (!selectedDevice) throw new Error("Expected a saved device test fixture");
    completeSavedDeviceVerification(selectedDevice.id, {
      product: "C64 Ultimate",
      hostname: "c64u",
      unique_id: "5D4E12",
    });
    fetchMock
      .mockResolvedValueOnce(
        okJsonResponse({
          "U64 Specific Settings": {
            "CPU Speed": "40",
            "Turbo Control": "Manual",
          },
          errors: [],
        }),
      )
      .mockResolvedValueOnce(okJsonResponse())
      .mockResolvedValueOnce(okJsonResponse());

    const api = new C64API("http://c64u");

    try {
      await api.updateConfigBatch({ "U64 Specific Settings": { "CPU Speed": "4", "Turbo Control": "Manual" } });

      // Turbo + CPU speed batches are split into sequential single-item writes,
      // each sent via the device-safe body-less PUT endpoint; the padded CPU speed
      // value lands in the final request.
      const putWrites = fetchMock.mock.calls
        .filter(([, init]) => (init as RequestInit | undefined)?.method === "PUT")
        .map(([input]) => String(input));
      expect(putWrites).toEqual([
        expect.stringContaining("/v1/configs/U64%20Specific%20Settings/Turbo%20Control?value=Manual"),
        expect.stringContaining("/v1/configs/U64%20Specific%20Settings/CPU%20Speed?value=%204"),
      ]);
    } finally {
      completeSavedDeviceVerification(selectedDevice.id, {
        product: null,
        hostname: null,
        unique_id: null,
      });
    }
  });

  it("splits U64 turbo control and CPU speed into sequential single-item PUT writes, turbo first", async () => {
    // Combined Turbo Control + CPU Speed POSTs have twice coincided with the
    // Ultimate dropping off the network mid-write (BUG-010 on u64 3.14e,
    // 2026-06-12 on c64u 1.1.0). The batch must arrive as one request per
    // item, with the turbo enable landing before the dependent speed change.
    // Each single-item write uses the body-less PUT endpoint, not the
    // temp-file-buffering POST /v1/configs handler that drops the device.
    const fetchMock = getFetchMock();
    fetchMock
      .mockResolvedValueOnce(
        categoryConfigResponse("U64 Specific Settings", {
          "CPU Speed": {
            selected: " 1",
            options: [" 1", " 2", " 4"],
          },
          "Turbo Control": {
            selected: "Off",
            options: ["Off", "Manual", "U64 Turbo Registers", "TurboEnable Bit"],
          },
        }),
      )
      .mockResolvedValueOnce(okJsonResponse())
      .mockResolvedValueOnce(okJsonResponse());

    const api = new C64API("http://c64u");

    await api.updateConfigBatch({
      "U64 Specific Settings": {
        "CPU Speed": "2",
        "Turbo Control": "Manual",
      },
    });

    const putWrites = fetchMock.mock.calls
      .filter(([, init]) => (init as RequestInit | undefined)?.method === "PUT")
      .map(([input]) => String(input));
    expect(putWrites).toEqual([
      expect.stringContaining("/v1/configs/U64%20Specific%20Settings/Turbo%20Control?value=Manual"),
      expect.stringContaining("/v1/configs/U64%20Specific%20Settings/CPU%20Speed?value=%202"),
    ]);
  });

  it("rejects out-of-range numeric batch writes before sending the config POST", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValueOnce(
      categoryConfigResponse("LED Strip Settings", {
        "Strip Intensity": {
          selected: 6,
          min: 0,
          max: 31,
        },
      }),
    );

    const api = new C64API("http://c64u");

    await expect(api.updateConfigBatch({ "LED Strip Settings": { "Strip Intensity": 40 } })).rejects.toMatchObject({
      name: "ConfigWriteValidationError",
      code: "OUT_OF_RANGE",
      category: "LED Strip Settings",
      item: "Strip Intensity",
      value: 40,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/v1/configs/LED%20Strip%20Settings");
  });

  it("covers reads, writes, and drive endpoints", async () => {
    const fetchMock = getFetchMock();
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: btoa("ABC") }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [1, 2, 3] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    const okResponse = () =>
      new Response(JSON.stringify({ errors: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    fetchMock.mockImplementation(() => Promise.resolve(okResponse()));

    const api = new C64API("http://c64u");
    expect(Array.from(await api.readMemory("0400", 3))).toEqual([65, 66, 67]);
    expect(Array.from(await api.readMemory("0400", 3))).toEqual([1, 2, 3]);

    await api.writeMemory("0400", new Uint8Array([0, 15, 255]));
    await api.writeMemoryBlock("1000", new Uint8Array([1, 2, 3, 4]));
    await api.mountDrive("a", "/path/my disk.d64", "1541", "readonly");
    await api.unmountDrive("a");
    await api.resetDrive("a");
    await api.driveOn("a");
    await api.driveOff("a");
    await api.setDriveMode("a", "1581");

    const urls = fetchMock.mock.calls.map((call) => call[0]);
    expect(urls).toContain("http://c64u/v1/machine:writemem?address=0400&data=000fff");
    expect(urls).toContain("http://c64u/v1/drives/a:mount?image=%2Fpath%2Fmy%20disk.d64&type=1541&mode=readonly");
    const writeBlockCall = fetchMock.mock.calls.find(
      (call) => call[0] === "http://c64u/v1/machine:writemem?address=1000",
    );
    expect(writeBlockCall?.[1]).toEqual(expect.objectContaining({ method: "POST" }));
  });

  it("uploads drives and runner files with auth headers", async () => {
    const fetchMock = getFetchMock();
    const okResponse = () =>
      new Response(JSON.stringify({ errors: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    fetchMock
      .mockImplementationOnce(() => Promise.resolve(okResponse()))
      .mockImplementationOnce(() => Promise.resolve(new Response("fail", { status: 500, statusText: "Server Error" })))
      .mockImplementation(() => Promise.resolve(okResponse()));

    const api = new C64API("http://127.0.0.1:8787", "pw", "device-host");
    await api.mountDriveUpload("a", createValidD64Blob(), "d64", "readwrite");
    await expect(api.mountDriveUpload("a", createValidD64Blob(), "d64", "readwrite")).rejects.toThrow("HTTP 500");

    const sidFile = createValidSidBlob();
    const sslFile = new Blob(["SSL"], { type: "application/octet-stream" });
    await api.playSidUpload(sidFile, 2, sslFile);
    await api.playModUpload(createValidModBlob());
    await api.runPrgUpload(createValidPrgBlob());
    await api.loadPrgUpload(createValidPrgBlob());

    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers["X-Password"]).toBe("pw");
    expect(headers["X-C64U-Host"]).toBeUndefined();
    expect(addErrorLogMock).toHaveBeenCalledWith("Drive mount upload failed", expect.any(Object));
  });

  it("throws on firmware-rejected drive mount/eject even when HTTP status is 200 (HARD9-010)", async () => {
    const fetchMock = getFetchMock();
    const firmwareRejected = () =>
      new Response(JSON.stringify({ errors: ["Image not found"] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    fetchMock.mockImplementation(() => Promise.resolve(firmwareRejected()));

    const api = new C64API("http://c64u");

    await expect(api.mountDrive("a", "/missing.d64", "1541", "readwrite")).rejects.toThrow(
      "Firmware rejected drive A mount: Image not found",
    );
    await expect(api.mountDriveUpload("a", createValidD64Blob(), "d64", "readwrite")).rejects.toThrow(
      "Firmware rejected drive A mount: Image not found",
    );
    await expect(api.unmountDrive("b")).rejects.toThrow("Firmware rejected drive B eject: Image not found");
  });

  it("forgets Play's launch mount when a drive is mounted or ejected by hand, so Stop never ejects that disk", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ errors: [] }), { status: 200, headers: { "content-type": "application/json" } }),
      ),
    );
    const api = new C64API("http://c64u");
    const host = api.getDeviceHost();
    recordPlayLaunchMount(host, { drive: "a", launchPath: "/USB0/game.d64", priorImagePath: null });
    recordPlayLaunchMount(host, { drive: "b", launchPath: "/USB0/other.d64", priorImagePath: null });

    await api.mountDrive("a", "/USB0/Mine/work.d64", "d64", "readwrite");

    expect(peekPlayLaunchMount(host, "a")).toBeNull();
    expect(peekPlayLaunchMount(host, "b")).not.toBeNull();

    await api.unmountDrive("b");

    expect(peekPlayLaunchMount(host, "b")).toBeNull();
  });

  it("keeps Play's launch mount when the firmware rejects a mount or eject, since the drive still holds Play's disk", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ errors: ["Image not found"] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const api = new C64API("http://c64u");
    const host = api.getDeviceHost();
    recordPlayLaunchMount(host, { drive: "a", launchPath: "/USB0/game.d64", priorImagePath: null });

    await expect(api.mountDrive("a", "/USB0/missing.d64", "d64", "readwrite")).rejects.toThrow("Firmware rejected");
    await expect(api.unmountDrive("a")).rejects.toThrow("Firmware rejected");

    expect(peekPlayLaunchMount(host, "a")).not.toBeNull();
  });

  it("does not throw when the firmware errors array is present but empty or blank", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ errors: ["", "   "] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    const api = new C64API("http://c64u");
    await expect(api.mountDrive("a", "/ok.d64", "1541", "readwrite")).resolves.toEqual({ errors: ["", "   "] });
    await expect(api.unmountDrive("a")).resolves.toEqual({ errors: ["", "   "] });
  });

  it("uses fetch for binary uploads on native platforms", async () => {
    (globalThis as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = true;
    (window as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = true;
    (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor = {
      isNativePlatform: () => true,
    };
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ errors: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const api = new C64API("http://c64u");
    await api.mountDriveUpload("a", createValidD64Blob(), "d64", "readwrite");

    expect(fetchMock).toHaveBeenCalledWith(
      "http://c64u/v1/drives/a:mount?type=d64&mode=readwrite",
      expect.objectContaining({
        method: "POST",
        body: expect.any(File),
      }),
    );
  });

  it("normalizes every native octet-stream upload to a File body before fetch marshalling", async () => {
    (globalThis as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = true;
    (window as { __C64U_NATIVE_OVERRIDE__?: boolean }).__C64U_NATIVE_OVERRIDE__ = true;
    (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor = {
      isNativePlatform: () => true,
    };
    const fetchMock = getFetchMock();
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ errors: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const api = new C64API("http://c64u");
    await api.mountDriveUpload("a", createValidD64Blob(), "d64", "readwrite");
    await api.playModUpload(createValidModBlob());
    await api.runPrgUpload(createValidPrgBlob());
    await api.loadPrgUpload(createValidPrgBlob());
    await api.runCartridgeUpload(createValidCrtBlob(0x0200), { filename: "Native.crt" });
    await api.writeMemoryBlock("1000", new Uint8Array([17, 18, 19, 20]));

    const binaryCalls = fetchMock.mock.calls.filter((call) => {
      const options = call[1] as RequestInit | undefined;
      const headers = (options?.headers ?? {}) as Record<string, string>;
      return headers["Content-Type"] === "application/octet-stream";
    });

    expect(binaryCalls).toHaveLength(6);
    binaryCalls.forEach((call) => {
      const options = call[1] as RequestInit | undefined;
      expect(options?.body).toBeInstanceOf(File);
      expect((options?.body as File).type).toBe("application/octet-stream");
    });
  });

  it("fetches config items from category payload before per-item fallback", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/configs/Audio%20Mixer")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              "Audio Mixer": {
                items: {
                  "Vol UltiSid 1": { selected: "+6 dB" },
                  "Vol Socket 1": { selected: "-3 dB" },
                },
              },
              errors: [],
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ errors: ["unexpected"] }), {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const api = new C64API("http://c64u");
    const response = await api.getConfigItems("Audio Mixer", ["Vol UltiSid 1", "Vol Socket 1"]);

    expect(response["Audio Mixer"]?.items?.["Vol UltiSid 1"]).toBeDefined();
    expect(response["Audio Mixer"]?.items?.["Vol Socket 1"]).toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("http://c64u/v1/configs/Audio%20Mixer");
  });

  // A device's category listing names every item it has. Firmware without "Vol Master" answers a
  // request for it with 404, which was logged as an error on every Play page visit.
  it("does not request an item that the category listing omits", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/configs/Audio%20Mixer")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ "Audio Mixer": { items: { "Vol UltiSid 1": { selected: "+6 dB" } } }, errors: [] }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ errors: ["Could not find item"] }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const api = new C64API("http://c64u");
    const response = await api.getConfigItems("Audio Mixer", ["Vol UltiSid 1", "Vol Master"]);

    expect(response["Audio Mixer"]?.items?.["Vol UltiSid 1"]).toBeDefined();
    expect(response["Audio Mixer"]?.items?.["Vol Master"]).toBeUndefined();
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual(["http://c64u/v1/configs/Audio%20Mixer"]);
  });

  // An Ultimate-II+ cartridge has no Data Streams, mixer or lighting categories. Home asked it for
  // seven of them on every visit, and each answered 404.
  it("does not ask for a category the device's own category list omits", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/configs")) {
        return Promise.resolve(
          new Response(JSON.stringify({ categories: ["Drive A Settings"], errors: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ errors: ["not found"] }), { status: 404 }));
    });

    const api = new C64API("http://c64u");
    await api.getCategories();
    const response = await api.getConfigItems("Data Streams", ["Stream VIC to"]);

    expect(response).toEqual({ "Data Streams": { items: {} }, errors: [] });
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual(["http://c64u/v1/configs"]);
  });

  it("still knows which categories the device lacks after a machine action", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.endsWith("/v1/configs") ? { categories: ["Drive A Settings"], errors: [] } : { errors: [] };
      return Promise.resolve(
        new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
      );
    });

    const api = new C64API("http://c64u");
    expect(api.listsCategory("Drive A Settings")).toBeNull();
    await api.getCategories();
    expect(api.listsCategory("Drive A Settings")).toBe(true);
    expect(api.listsCategory("Data Streams")).toBe(false);
    await api.machineReset();
    await api.getConfigItems("Data Streams", ["Stream VIC to"]);

    expect(fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.includes("Data"))).toEqual([]);
  });

  it("asks a device for a category once after it answered 404, until the device changes", async () => {
    const fetchMock = getFetchMock();
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ errors: ["not found"] }), { status: 404 })),
    );

    const api = new C64API("http://c64u");
    await api.getConfigItems("Audio Mixer", ["Vol Master"]);
    await api.getConfigItems("Audio Mixer", ["Vol Master"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    api.setBaseUrl("http://u64");
    await api.getConfigItems("Audio Mixer", ["Vol Master"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  // A request that gets no answer is how the app notices that a connected device has gone. The
  // connection manager confirms it with probes; an HTTP error or a caller's abort is not that signal.
  describe("unreachable device signal", () => {
    let unregister: (() => void) | null = null;
    const unreachable = vi.fn();

    beforeEach(async () => {
      unreachable.mockReset();
      const { registerUnreachableListener } = await import("@/lib/connection/reachabilityEvents");
      unregister = registerUnreachableListener(unreachable);
    });

    afterEach(async () => {
      unregister?.();
      const { resetNetworkStatusWatchForTests } = await import("@/lib/connection/networkStatusWatch");
      resetNetworkStatusWatchForTests();
    });

    it("reports a request that got no answer", async () => {
      getFetchMock().mockRejectedValue(new TypeError("Failed to fetch"));

      await expect(new C64API("http://c64u").getInfo({ __c64uBypassCache: true })).rejects.toThrow();

      expect(unreachable).toHaveBeenCalledWith("c64u", "rest");
    });

    // A discovery probe asks whether the device answers. Its "no" was still thrown as an unmarked
    // "Host unreachable", which the action trace counted as an app problem on the badge.
    it("marks the failure of a request that expects to fail, so the action trace does not count it", async () => {
      getFetchMock().mockRejectedValue(new TypeError("Failed to fetch"));
      const { classifyError } = await import("@/lib/tracing/failureTaxonomy");

      const error = await new C64API("http://c64u")
        .getInfo({ __c64uBypassCache: true, __c64uExpectedFailure: true })
        .catch((failure: unknown) => failure);

      expect((error as { c64uExpectedFailure?: boolean }).c64uExpectedFailure).toBe(true);
      expect(classifyError(error).isExpected).toBe(true);
    });

    // Coming home, the first read after reconnecting failed with "Host unreachable" while the phone was
    // still reaching the device. The next request answered, but the badge counted the failed one.
    describe("while the network that just came back is settling", () => {
      const infoResponse = () =>
        new Response(JSON.stringify({ product: "C64 Ultimate", errors: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });

      beforeEach(async () => {
        const { recordNetworkStatus } = await import("@/lib/connection/networkStatusWatch");
        recordNetworkStatus({ online: false, supported: true });
        recordNetworkStatus({ online: true, supported: true });
      });

      it("repeats a dropped read once and reports nothing", async () => {
        getFetchMock().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(infoResponse());

        await expect(new C64API("http://c64u").getInfo({ __c64uBypassCache: true })).resolves.toMatchObject({
          product: "C64 Ultimate",
        });

        expect(getFetchMock()).toHaveBeenCalledTimes(2);
        expect(unreachable).not.toHaveBeenCalled();
      });

      it("does not repeat a write, which may already have reached the device", async () => {
        getFetchMock().mockRejectedValue(new TypeError("Failed to fetch"));

        await expect(new C64API("http://c64u").machineReset()).rejects.toThrow();

        expect(getFetchMock()).toHaveBeenCalledTimes(1);
      });

      it("does not count a read that still fails as an app problem", async () => {
        getFetchMock().mockRejectedValue(new TypeError("Failed to fetch"));
        const { classifyError } = await import("@/lib/tracing/failureTaxonomy");

        const error = await new C64API("http://c64u")
          .getInfo({ __c64uBypassCache: true })
          .catch((failure: unknown) => failure);

        expect(getFetchMock()).toHaveBeenCalledTimes(2);
        expect(classifyError(error).isExpected).toBe(true);
      });
    });

    it("does not repeat a read when the network has not just come back", async () => {
      getFetchMock().mockRejectedValue(new TypeError("Failed to fetch"));

      await expect(new C64API("http://c64u").getInfo({ __c64uBypassCache: true })).rejects.toThrow();

      expect(getFetchMock()).toHaveBeenCalledTimes(1);
    });

    it("does not report a device that answered with an error", async () => {
      getFetchMock().mockResolvedValue(
        new Response(JSON.stringify({ errors: ["boom"] }), {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      );

      await expect(new C64API("http://c64u").getInfo({ __c64uBypassCache: true })).rejects.toThrow();

      expect(unreachable).not.toHaveBeenCalled();
    });

    it("does not report a request its caller aborted", async () => {
      const controller = new AbortController();
      getFetchMock().mockImplementation(
        (_input: unknown, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          }),
      );

      const pending = new C64API("http://c64u").getInfo({ __c64uBypassCache: true, signal: controller.signal });
      controller.abort();

      await expect(pending).rejects.toThrow();
      expect(unreachable).not.toHaveBeenCalled();
    });

    // Closing the device switcher aborts its memory reads, which were logged as the device being unreachable.
    it("reports a memory read its caller aborted as aborted rather than the host being unreachable", async () => {
      const controller = new AbortController();
      getFetchMock().mockImplementation(
        (_input: unknown, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          }),
      );

      const pending = new C64API("http://c64u").readMemory("00A2", 3, { signal: controller.signal });
      controller.abort();

      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(unreachable).not.toHaveBeenCalled();
    });

    describe("readMemory JSON fallback", () => {
      it("rejects a malformed base64 payload with the read in the message and the decode error as cause", async () => {
        getFetchMock().mockResolvedValue(
          new Response(JSON.stringify({ data: "!!not base64!!" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );

        const error = await new C64API("http://c64u").readMemory("00A2", 3).catch((rejection: Error) => rejection);

        expect((error as Error).message).toBe(
          "readMemory 00A2 length 3 returned malformed base64 data (14 characters)",
        );
        expect((error as Error).cause).toBeInstanceOf(Error);
      });
    });

    it("treats a request that fails while the phone has no network as expected", async () => {
      const { recordNetworkStatus } = await import("@/lib/connection/networkStatusWatch");
      const traces = await import("@/lib/tracing/traceSession");
      recordNetworkStatus({ online: true, supported: true });
      recordNetworkStatus({ online: false, supported: true });
      traces.clearTraceEvents();
      getFetchMock().mockRejectedValue(new TypeError("Failed to fetch"));

      await expect(
        new C64API("http://c64u").getInfo({ __c64uIntent: "user", __c64uBypassCache: true }),
      ).rejects.toThrow();

      expect(addLogMock).not.toHaveBeenCalledWith("warn", "C64 API request failed", expect.anything());
      expect(addErrorLogMock).not.toHaveBeenCalledWith("C64 API request failed", expect.anything());
      const unexpected = traces.getTraceEvents().filter((event) => event.type === "error" && !event.data.isExpected);
      expect(unexpected).toEqual([]);
    });

    // A disk mount sent as Wi-Fi went down failed about 250 ms before Android reported the lost network,
    // so it was logged and counted as an error. The failed request asks the platform itself.
    it("asks the platform for the network state when a request fails before the change is reported", async () => {
      const { recordNetworkStatus } = await import("@/lib/connection/networkStatusWatch");
      const traces = await import("@/lib/tracing/traceSession");
      const probeWindow = window as Window & {
        __c64uTestProbeEnabled?: boolean;
        __c64uMockNetworkStatus?: { online: boolean; supported: boolean };
      };
      recordNetworkStatus({ online: true, supported: true });
      traces.clearTraceEvents();
      probeWindow.__c64uTestProbeEnabled = true;
      probeWindow.__c64uMockNetworkStatus = { online: false, supported: true };
      getFetchMock().mockRejectedValue(new TypeError("Failed to fetch"));

      try {
        await expect(
          new C64API("http://c64u").getInfo({ __c64uIntent: "user", __c64uBypassCache: true }),
        ).rejects.toThrow();
      } finally {
        delete probeWindow.__c64uTestProbeEnabled;
        delete probeWindow.__c64uMockNetworkStatus;
      }

      expect(addErrorLogMock).not.toHaveBeenCalledWith("C64 API request failed", expect.anything());
      const unexpected = traces.getTraceEvents().filter((event) => event.type === "error" && !event.data.isExpected);
      expect(unexpected).toEqual([]);
    });
  });

  it("covers runner and drive request helpers", async () => {
    const fetchMock = getFetchMock();
    const okResponse = () =>
      new Response(JSON.stringify({ errors: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    fetchMock.mockImplementation(() => Promise.resolve(okResponse()));

    const api = new C64API("http://c64u");
    await api.getCategories();
    await api.getCategory("Audio Mixer");
    await api.getConfigItem("Audio Mixer", "Vol UltiSid 1");
    await api.getDrives();
    await api.playSid("/music/test.sid", 7);
    await api.playMod("/music/test.mod");
    await api.runPrg("/programs/test.prg");
    await api.loadPrg("/programs/test.prg");
    await api.runCartridge("/cartridges/test.crt");

    const urls = fetchMock.mock.calls.map((call) => call[0]);
    expect(urls).toContain("http://c64u/v1/runners:sidplay?file=%2Fmusic%2Ftest.sid&songnr=7");
    expect(urls).toContain("http://c64u/v1/runners:run_crt?file=%2Fcartridges%2Ftest.crt");
  });

  it("retries without a fetch signal when the runtime rejects AbortSignal instances", async () => {
    const fetchMock = getFetchMock();
    fetchMock
      .mockImplementationOnce((_input: RequestInfo | URL, options?: RequestInit) => {
        expect(options?.signal).toBeInstanceOf(AbortSignal);
        throw new Error('Expected signal ("AbortSignal {}") to be an instance of AbortSignal.');
      })
      .mockImplementationOnce((_input: RequestInfo | URL, options?: RequestInit) => {
        expect(options?.signal).toBeUndefined();
        return Promise.resolve(
          okJsonResponse({
            "Test Category": {
              items: {
                Drive: { selected: "Enabled", options: ["Enabled", "Disabled"] },
              },
            },
            errors: [],
          }),
        );
      });

    const api = new C64API("http://c64u");
    const response = await api.getConfigItem("Test Category", "Drive", {
      signal: new AbortController().signal,
    });

    expect(response["Test Category"]?.items?.Drive?.options).toEqual(["Enabled", "Disabled"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("logs and throws for upload failures across mod/prg/crt helpers", async () => {
    const fetchMock = getFetchMock();
    fetchMock
      .mockResolvedValueOnce(new Response("mod fail", { status: 500, statusText: "Server Error" }))
      .mockResolvedValueOnce(
        new Response("run prg fail", {
          status: 500,
          statusText: "Server Error",
        }),
      )
      .mockResolvedValueOnce(
        new Response("load prg fail", {
          status: 500,
          statusText: "Server Error",
        }),
      )
      .mockResolvedValueOnce(new Response("crt fail", { status: 500, statusText: "Server Error" }));

    const api = new C64API("http://c64u");
    await expect(api.playModUpload(createValidModBlob())).rejects.toThrow("HTTP 500");
    await expect(api.runPrgUpload(createValidPrgBlob())).rejects.toThrow("HTTP 500");
    await expect(api.loadPrgUpload(createValidPrgBlob())).rejects.toThrow("HTTP 500");
    await expect(api.runCartridgeUpload(createValidCrtBlob(0x0101), { filename: "Broken.crt" })).rejects.toThrow(
      "HTTP 500",
    );

    expect(addErrorLogMock.mock.calls.map(([message]) => message)).toEqual([
      "MOD upload failed",
      "PRG upload failed",
      "PRG upload failed",
      "CRT upload failed",
    ]);
  });

  it("reuses singleton C64 API instance", () => {
    localStorage.setItem(DEVICE_HOST_KEY, C64_DEFAULTS.DEFAULT_DEVICE_HOST);
    const api1 = getC64API();
    const api2 = getC64API();
    expect(api1).toBe(api2);
  });
});
