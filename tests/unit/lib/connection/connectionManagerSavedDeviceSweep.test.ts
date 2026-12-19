/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Hoisted mock fns so individual tests can drive per-call behaviour.
// ---------------------------------------------------------------------------
const getInfoMock = vi.fn();
const addLogMock = vi.fn();
const getPasswordForDeviceMock = vi.fn();
const getSavedDevicesSnapshotMock = vi.fn();
const selectSavedDeviceMock = vi.fn();
const completeSavedDeviceVerificationMock = vi.fn();
const updateSavedDeviceMock = vi.fn();
const getSelectedSavedDeviceMock = vi.fn();
const resolveCanonicalProductFamilyCodeMock = vi.fn();
const applyC64APIRuntimeConfigMock = vi.fn();
const startDeviceDiscoveryMock = vi.fn();
const hasPersistedDeviceHostConfigMock = vi.fn();
const setStoredFtpPortMock = vi.fn();
const setStoredTelnetPortMock = vi.fn();
const prepareForDeviceRetargetMock = vi.fn(async () => ({ videoWasLive: false, audioWasLive: false }));
const restartAvMirrorAfterDeviceRetargetMock = vi.fn();

vi.mock("@/lib/c64api", () => ({
  C64API: class {
    getInfo = getInfoMock;
  },
  buildBaseUrlFromDeviceHost: (host: string) => `http://${host}`,
  getC64APIConfigSnapshot: () => ({ deviceHost: "u64", baseUrl: "http://u64" }),
  resolveDeviceHostFromStorage: () => "u64",
  getDeviceHostFromBaseUrl: (url: string) => url.replace(/^https?:\/\//, ""),
  applyC64APIConfigFromStorage: vi.fn(),
  resolveStoredC64APITarget: () => ({ baseUrl: "http://u64", deviceHost: "u64" }),
  readC64APIConfigFromStorage: async () => ({ baseUrl: "http://u64", deviceHost: "u64" }),
  applyC64APIRuntimeConfig: (...args: unknown[]) => applyC64APIRuntimeConfigMock(...args),
}));

vi.mock("@/lib/c64api/hostConfig", () => ({
  buildDeviceHostWithHttpPort: (host: string, port?: number) => (port && port !== 80 ? `${host}:${port}` : host),
  hasPersistedDeviceHostConfig: () => hasPersistedDeviceHostConfigMock(),
  stripPortFromDeviceHost: (host: string) => host,
}));

vi.mock("@/lib/secureStorage", () => ({
  getPassword: vi.fn().mockResolvedValue(undefined),
  getPasswordForDevice: (...args: unknown[]) => getPasswordForDeviceMock(...args),
}));

vi.mock("@/lib/ftp/ftpConfig", () => ({
  setRuntimeFtpPortOverride: vi.fn(),
  clearRuntimeFtpPortOverride: vi.fn(),
  setRuntimeFtpPasswordOverride: vi.fn(),
  clearRuntimeFtpPasswordOverride: vi.fn(),
  setStoredFtpPort: (...args: unknown[]) => setStoredFtpPortMock(...args),
}));

vi.mock("@/lib/telnet/telnetConfig", () => ({
  setStoredTelnetPort: (...args: unknown[]) => setStoredTelnetPortMock(...args),
}));

vi.mock("@/lib/mock/mockServer", () => ({
  startMockServer: vi.fn().mockResolvedValue({ baseUrl: "http://127.0.0.1:0", ftpPort: null }),
  stopMockServer: vi.fn().mockResolvedValue(undefined),
  getActiveMockBaseUrl: () => null,
  getActiveMockFtpPort: () => null,
  getActiveMockToken: () => null,
  isSimulatedDeviceAvailable: () => true,
}));

vi.mock("@/lib/config/appSettings", () => ({
  loadAutomaticDemoModeEnabled: () => false,
  loadDiscoveryProbeTimeoutMs: () => 2500,
  loadStartupDiscoveryWindowMs: () => 5000,
}));

vi.mock("@/lib/config/featureFlags", () => ({
  featureFlagManager: {
    getSnapshot: () => ({ flags: { demo_mode_enabled: false } }),
    load: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/lib/config/deviceSafetySettings", () => ({
  loadDeviceSafetyConfig: () => ({ enabled: false, discoveryProbeIntervalMs: 700 }),
}));

vi.mock("@/lib/fuzz/fuzzMode", () => ({
  applyFuzzModeDefaults: vi.fn(),
  getFuzzMockBaseUrl: () => null,
  isFuzzModeEnabled: () => false,
}));

vi.mock("@/lib/smoke/smokeMode", () => ({
  getSmokeConfig: () => null,
  initializeSmokeMode: vi.fn(),
  isSmokeModeEnabled: () => false,
  recordSmokeStatus: vi.fn(),
}));

vi.mock("@/lib/deviceInteraction/deviceInteractionManager", () => ({
  resetInteractionState: vi.fn(),
}));

vi.mock("@/lib/deviceInteraction/deviceStateStore", () => ({
  updateDeviceConnectionState: vi.fn(),
}));

vi.mock("@/lib/c64api/transportErrors", () => ({
  getHttpStatusFromError: () => null,
  getTransportClassFromError: () => null,
  isAuthRequiredError: (error: unknown) => /\bHTTP\s+(401|403)\b/.test(String((error as Error)?.message ?? error)),
  normalizeTransportError: (error: unknown, ctx: { host?: string }) => {
    const raw = error instanceof Error ? error.message : String(error ?? "");
    return { class: "unknown", userMessage: raw || "Unknown transport error", rawMessage: raw, host: ctx.host };
  },
}));

vi.mock("@/lib/uiErrors", () => ({
  clearConnectivityErrorToastsForHost: vi.fn(),
}));

vi.mock("@/lib/connection/reachabilityEvents", () => ({
  registerReachabilityListener: vi.fn(),
}));

vi.mock("@/lib/savedDevices/store", () => ({
  completeSavedDeviceVerification: (...args: unknown[]) => completeSavedDeviceVerificationMock(...args),
  getSavedDevicesSnapshot: () => getSavedDevicesSnapshotMock(),
  getSelectedSavedDevice: () => getSelectedSavedDeviceMock(),
  resolveCanonicalProductFamilyCode: (...args: unknown[]) => resolveCanonicalProductFamilyCodeMock(...args),
  selectSavedDevice: (...args: unknown[]) => selectSavedDeviceMock(...args),
  updateSavedDevice: (...args: unknown[]) => updateSavedDeviceMock(...args),
}));

const relocateSelectedDeviceMock = vi.fn(async (_find: () => Promise<unknown[]>, _isCurrent: () => boolean) => false);
vi.mock("@/lib/connection/relocateSavedDevice", () => ({
  relocateSelectedDevice: (find: () => Promise<unknown[]>, isCurrent: () => boolean) =>
    relocateSelectedDeviceMock(find, isCurrent),
}));

const acknowledgeDeviceDiscoveryResultsMock = vi.fn();
const reopenDeviceDiscoveryResultsMock = vi.fn();
const discardDeviceDiscoveryMock = vi.fn();
vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  isDeviceDiscoveryRunning: () => false,
  startDeviceDiscovery: (...args: unknown[]) => startDeviceDiscoveryMock(...args),
  discardDeviceDiscovery: () => discardDeviceDiscoveryMock(),
  holdBackDeviceDiscoveryResults: () => acknowledgeDeviceDiscoveryResultsMock(),
  reopenDeviceDiscoveryResults: () => reopenDeviceDiscoveryResultsMock(),
}));

vi.mock("@/lib/connection/deviceRetarget", () => ({
  prepareForDeviceRetarget: (...args: unknown[]) => prepareForDeviceRetargetMock(...args),
  restartAvMirrorAfterDeviceRetarget: (...args: unknown[]) => restartAvMirrorAfterDeviceRetargetMock(...args),
}));

vi.mock("@/lib/logging", () => ({
  addLog: (...args: unknown[]) => addLogMock(...args),
}));

// Import after mocks are registered.
import {
  discoverConnection,
  noteReachable,
  getConnectionSnapshot,
  isDemoModePinnedByUser,
  pinDemoModeByUserChoice,
  probeDeviceReachability,
  resetManualDiscoveryFallbackCooldownForTests,
  verifyCurrentConnectionTarget,
} from "@/lib/connection/connectionManager";
import { startMockServer } from "@/lib/mock/mockServer";
import { machineIdentityKey } from "@/lib/savedDevices/machineIdentity";
import { getProbeRecord } from "@/lib/connection/connectionHelpState";
import {
  declineMachineSwitchOffer,
  getMachineSwitchOffer,
  offerMachineSwitch,
  resetMachineSwitchOfferForTests,
  subscribeMachineSwitchOffer,
} from "@/lib/connection/machineSwitchOffer";

const machineSwitchOfferFor = (deviceId: string) =>
  offerMachineSwitch({ deviceId, fromDeviceId: "selected", machineKey: "attic1" });

const atticKey = (uniqueId: string) => machineIdentityKey({ uniqueId, hostname: "ultimate-attic" });

const HEALTHY = { product: "Ultimate-64" };
const UNHEALTHY = {};

const snapshotWith = (devices: Array<Record<string, unknown>>, selectedDeviceId = "selected") => ({
  selectedDeviceId,
  devices,
  summaries: {},
  summaryLru: [],
  hasEverHadMultipleDevices: false,
  runtimeStatuses: {},
  verifiedByDeviceId: {},
  actualDeviceIdByDeviceId: {},
});

const flushAsync = async () => {
  // Allow the immediate, non-awaited startup probe microtasks to settle.
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  // The manual-reconnect escalation rate-limit (HARD18-007) is module-level
  // state that outlives any one discoverConnection() call - reset it so one
  // test's manual tap can't leave the next test's tap inside its cooldown.
  resetManualDiscoveryFallbackCooldownForTests();
  // Default: the OTHER startup-probe path is short-circuited unless a test opts in.
  getInfoMock.mockResolvedValue(UNHEALTHY);
  hasPersistedDeviceHostConfigMock.mockReturnValue(false);
  getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([]));
  // Default the identity-stamp inputs to the inert values other tests assume;
  // the HARD16-001 test opts into a realistic stateful selection.
  selectSavedDeviceMock.mockReset();
  getSelectedSavedDeviceMock.mockReset();
  getSelectedSavedDeviceMock.mockReturnValue(null);
  resolveCanonicalProductFamilyCodeMock.mockReset();
  resolveCanonicalProductFamilyCodeMock.mockReturnValue(null);
  startDeviceDiscoveryMock.mockResolvedValue({
    candidates: [],
    scannedHosts: 0,
    elapsedMs: 0,
    unsupported: false,
  });
});

afterEach(() => {
  resetMachineSwitchOfferForTests();
  // Dispose the dangling startup window/probe timers set up by discoverConnection.
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("probeDeviceReachability (lines 262-267)", () => {
  it("returns a healthy probe result for a reachable arbitrary host", async () => {
    getInfoMock.mockResolvedValueOnce(HEALTHY);
    const result = await probeDeviceReachability({ deviceHost: "192.0.2.50:80", password: "secret" });
    expect(result.ok).toBe(true);
    expect(result.deviceInfo).toEqual(HEALTHY);
    expect(getInfoMock).toHaveBeenCalledTimes(1);
  });

  it("honours an explicit timeout override and a null password", async () => {
    getInfoMock.mockResolvedValueOnce(HEALTHY);
    const result = await probeDeviceReachability({ deviceHost: "c64u", password: null, timeoutMs: 500 });
    expect(result.ok).toBe(true);
    expect(getInfoMock).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 500 }));
  });

  it("records nothing for a typed-address check that was canceled while it ran", async () => {
    const canceled = new AbortController();
    getInfoMock.mockImplementationOnce(async () => {
      canceled.abort();
      throw new Error("request timed out");
    });

    await probeDeviceReachability({ deviceHost: "198.51.100.77:80", signal: canceled.signal });

    expect(getProbeRecord("198.51.100.77:80")).toBeNull();
  });

  it("reports unreachable when the host does not answer /v1/info", async () => {
    getInfoMock.mockRejectedValueOnce(new Error("no route to host"));
    const result = await probeDeviceReachability({ deviceHost: "198.51.100.9:80" });
    expect(result.ok).toBe(false);
    expect(result.deviceInfo).toBeNull();
  });
});

describe("startup saved-device reachability sweep (lines 685-696, 728-730, 1042)", () => {
  it("connects to a reachable saved device without discovery when verification succeeds", async () => {
    // Sweep probe -> healthy, then verifyCurrentConnectionTarget probe -> healthy.
    getInfoMock.mockResolvedValueOnce(HEALTHY).mockResolvedValueOnce(HEALTHY);
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([
        { id: "selected", host: "u64", httpPort: 80, hasPassword: false },
        { id: "other", host: "192.0.2.60", httpPort: 80, hasPassword: false },
      ]),
    );

    await discoverConnection("startup");
    await flushAsync();

    // selectSavedDevice + completeSavedDeviceVerification confirm the success branch ran.
    expect(selectSavedDeviceMock).toHaveBeenCalledWith("other");
    expect(completeSavedDeviceVerificationMock).toHaveBeenCalledWith("other", HEALTHY);
    expect(startDeviceDiscoveryMock).not.toHaveBeenCalled();
    expect(getInfoMock.mock.calls[0][0]).toMatchObject({ __c64uPrivateAnswer: true });
    expect(getInfoMock.mock.calls[1][0].__c64uPrivateAnswer).toBeFalsy();
    // HARD19-012: the fallback runs the shared cross-device hygiene BEFORE
    // re-selecting, so it cannot silently miss remote-input release / health
    // clear / machine-execution reset / background stop / query invalidation.
    expect(prepareForDeviceRetargetMock).toHaveBeenCalledWith("selected", "other", { sameDevice: false });
    const retargetOrder = prepareForDeviceRetargetMock.mock.invocationCallOrder[0];
    const selectOrder = selectSavedDeviceMock.mock.invocationCallOrder[0];
    expect(retargetOrder).toBeLessThan(selectOrder);
  });

  // One Ultimate on Ethernet (192.0.2.0/24) and Wi-Fi (198.51.100.0/24), saved under both addresses.
  it("prefers the selected device's other address and switches to it as the same device", async () => {
    const dualHomed = { product: "Ultimate-64", hostname: "ultimate-desk", unique_id: "DUAL01" };
    getInfoMock
      .mockResolvedValueOnce({ product: "Ultimate-64", hostname: "ultimate-attic", unique_id: "OTHER1" })
      .mockResolvedValueOnce(dualHomed)
      .mockResolvedValueOnce(dualHomed);
    const desk = { httpPort: 80, hasPassword: false, lastKnownUniqueId: "DUAL01", lastKnownHostname: "ultimate-desk" };
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([
        { ...desk, id: "selected", host: "198.51.100.20" },
        { id: "another-device", host: "203.0.113.30", httpPort: 80, hasPassword: false, lastKnownUniqueId: "OTHER1" },
        { ...desk, id: "other-address", host: "192.0.2.10" },
      ]),
    );

    await discoverConnection("startup");
    await flushAsync();

    expect(selectSavedDeviceMock).toHaveBeenCalledWith("other-address");
    expect(prepareForDeviceRetargetMock).toHaveBeenCalledWith("selected", "other-address", { sameDevice: true });
  });

  // The unique id is user-configurable, so a different Ultimate can report the selected device's id.
  it("asks before it switches to a device that shares the selected device's custom unique id but not its hostname", async () => {
    const attic = { product: "Ultimate-64", hostname: "ultimate-attic", unique_id: "DUAL01" };
    getInfoMock.mockResolvedValueOnce(attic);
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([
        {
          id: "selected",
          host: "198.51.100.20",
          httpPort: 80,
          hasPassword: false,
          lastKnownUniqueId: "DUAL01",
          lastKnownHostname: "ultimate-desk",
        },
        { id: "attic", host: "203.0.113.40", httpPort: 80, hasPassword: false, lastKnownUniqueId: "DUAL01" },
      ]),
    );

    await discoverConnection("startup");
    await flushAsync();

    expect(selectSavedDeviceMock).not.toHaveBeenCalled();
    expect(getMachineSwitchOffer()).toEqual({
      deviceId: "attic",
      fromDeviceId: "selected",
      machineKey: atticKey("DUAL01"),
    });
  });

  it("asks the saved addresses and the hostname only, never every address of the network, on a startup search", async () => {
    getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([]));

    await discoverConnection("startup");
    await flushAsync();

    expect(startDeviceDiscoveryMock).toHaveBeenCalled();
    expect(startDeviceDiscoveryMock.mock.calls.filter(([options]) => options?.includeLanScan === true)).toEqual([]);
  });

  describe("a saved device that is a different C64", () => {
    const desk = {
      id: "selected",
      host: "198.51.100.20",
      httpPort: 80,
      hasPassword: false,
      lastKnownUniqueId: "DESK01",
      lastKnownHostname: "ultimate-desk",
    };
    const attic = { id: "attic", host: "203.0.113.40", httpPort: 80, hasPassword: false };
    const atticAnswer = { product: "Ultimate-64", hostname: "ultimate-attic", unique_id: "ATTIC1" };

    it("searches the network first, and asks only when the search did not find the selected device", async () => {
      getInfoMock.mockResolvedValueOnce(atticAnswer);
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk, attic]));

      await discoverConnection("startup");
      await flushAsync();

      expect(startDeviceDiscoveryMock).toHaveBeenCalledTimes(1);
      expect(selectSavedDeviceMock).not.toHaveBeenCalled();
      expect(prepareForDeviceRetargetMock).not.toHaveBeenCalled();
      expect(completeSavedDeviceVerificationMock).not.toHaveBeenCalled();
      expect(getMachineSwitchOffer()).toEqual({
        deviceId: "attic",
        fromDeviceId: "selected",
        machineKey: atticKey("ATTIC1"),
      });
      expect(getConnectionSnapshot().state).toBe("OFFLINE_NO_DEMO");
    });

    it("asks when the search finds the held-back machine itself, and keeps the picker closed", async () => {
      getInfoMock.mockResolvedValueOnce(atticAnswer);
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk, attic]));
      startDeviceDiscoveryMock.mockResolvedValue({
        candidates: [{ address: "203.0.113.40", host: "203.0.113.40", uniqueId: "ATTIC1", hostname: "ultimate-attic" }],
        scannedHosts: 254,
        elapsedMs: 100,
        unsupported: false,
      });

      await discoverConnection("startup");
      await flushAsync();

      expect(getMachineSwitchOffer()).toEqual({
        deviceId: "attic",
        fromDeviceId: "selected",
        machineKey: atticKey("ATTIC1"),
      });
      expect(acknowledgeDeviceDiscoveryResultsMock).toHaveBeenCalledTimes(1);
      expect(getConnectionSnapshot().state).toBe("OFFLINE_NO_DEMO");
    });

    it("still asks when the search lists the selected machine but the connection to it did not succeed", async () => {
      getInfoMock.mockResolvedValueOnce(atticAnswer);
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk, attic]));
      startDeviceDiscoveryMock.mockResolvedValue({
        candidates: [
          { address: "203.0.113.40", host: "203.0.113.40", uniqueId: "ATTIC1", hostname: "ultimate-attic" },
          { address: "198.51.100.77", host: "198.51.100.77", uniqueId: "DESK01", hostname: "ultimate-desk" },
        ],
        scannedHosts: 254,
        elapsedMs: 100,
        unsupported: false,
      });

      await discoverConnection("startup");
      await flushAsync();

      expect(getMachineSwitchOffer()).toEqual({
        deviceId: "attic",
        fromDeviceId: "selected",
        machineKey: atticKey("ATTIC1"),
      });
      expect(getConnectionSnapshot().state).toBe("OFFLINE_NO_DEMO");
    });

    it("shows the picker with every C64 when the search lists the selected machine, the held-back one and a new one but the selected one cannot be connected", async () => {
      getInfoMock.mockResolvedValueOnce(atticAnswer);
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk, attic]));
      startDeviceDiscoveryMock.mockResolvedValue({
        candidates: [
          { address: "203.0.113.40", host: "203.0.113.40", uniqueId: "ATTIC1", hostname: "ultimate-attic" },
          { address: "198.51.100.77", host: "198.51.100.77", uniqueId: "DESK01", hostname: "ultimate-desk" },
          { address: "203.0.113.77", host: "203.0.113.77", uniqueId: "CELLAR1", hostname: "ultimate-cellar" },
        ],
        scannedHosts: 254,
        elapsedMs: 100,
        unsupported: false,
      });

      await discoverConnection("startup");
      await flushAsync();

      expect(getMachineSwitchOffer()).toBeNull();
      expect(reopenDeviceDiscoveryResultsMock).toHaveBeenCalledTimes(1);
    });

    it("shows the search results, and no offer, when the search finds a C64 nobody asked about besides the held-back one", async () => {
      getInfoMock.mockResolvedValueOnce(atticAnswer);
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk, attic]));
      startDeviceDiscoveryMock.mockResolvedValue({
        candidates: [
          { address: "203.0.113.40", host: "203.0.113.40", uniqueId: "ATTIC1", hostname: "ultimate-attic" },
          { address: "203.0.113.77", host: "203.0.113.77", uniqueId: "CELLAR1", hostname: "ultimate-cellar" },
        ],
        scannedHosts: 254,
        elapsedMs: 100,
        unsupported: false,
      });

      await discoverConnection("startup");
      await flushAsync();

      expect(getMachineSwitchOffer()).toBeNull();
      expect(reopenDeviceDiscoveryResultsMock).toHaveBeenCalledTimes(1);
      expect(getConnectionSnapshot().state).toBe("OFFLINE_NO_DEMO");
    });

    it("follows the selected device to its new address and drops the offer when the search finds it", async () => {
      getInfoMock.mockResolvedValue(HEALTHY).mockResolvedValueOnce(atticAnswer);
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk, attic]));
      startDeviceDiscoveryMock.mockResolvedValue({
        candidates: [{ host: "198.51.100.77" }],
        scannedHosts: 254,
        elapsedMs: 100,
        unsupported: false,
      });
      relocateSelectedDeviceMock.mockResolvedValueOnce(true);
      machineSwitchOfferFor("attic");

      await discoverConnection("startup");
      await flushAsync();

      expect(relocateSelectedDeviceMock).toHaveBeenCalledTimes(1);
      expect(selectSavedDeviceMock).not.toHaveBeenCalled();
      expect(getMachineSwitchOffer()).toBeNull();
      expect(getConnectionSnapshot().state).toBe("REAL_CONNECTED");
    });

    it("connects to the selected device, and offers no other, when the search finds it at its saved address", async () => {
      getInfoMock.mockResolvedValue(HEALTHY).mockResolvedValueOnce(atticAnswer);
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk, attic]));
      startDeviceDiscoveryMock.mockResolvedValue({
        candidates: [{ address: desk.host, host: desk.host, uniqueId: "DESK01", hostname: "ultimate-desk" }],
        scannedHosts: 254,
        elapsedMs: 100,
        unsupported: false,
      });

      await discoverConnection("startup");
      await flushAsync();

      expect(getMachineSwitchOffer()).toBeNull();
      expect(getConnectionSnapshot().state).toBe("REAL_CONNECTED");
    });

    it("publishes no offer and leaves the new connection alone when the run was replaced while it looked for the selected machine", async () => {
      getInfoMock.mockResolvedValue(HEALTHY).mockResolvedValueOnce(atticAnswer);
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk, attic]));
      startDeviceDiscoveryMock.mockResolvedValue({
        candidates: [{ host: "203.0.113.99" }],
        scannedHosts: 254,
        elapsedMs: 100,
        unsupported: false,
      });
      relocateSelectedDeviceMock.mockImplementationOnce(async () => {
        await verifyCurrentConnectionTarget({ deviceHost: "192.0.2.70" });
        return false;
      });

      await discoverConnection("startup");
      await flushAsync();

      expect(relocateSelectedDeviceMock).toHaveBeenCalledTimes(1);
      expect(getMachineSwitchOffer()).toBeNull();
      expect(getConnectionSnapshot().state).toBe("REAL_CONNECTED");
    });

    it("does not ask later about a machine an earlier sweep held back and did not need to ask about", async () => {
      getInfoMock.mockResolvedValue(HEALTHY).mockResolvedValueOnce(atticAnswer);
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk, attic]));
      startDeviceDiscoveryMock.mockResolvedValueOnce({
        candidates: [{ host: "198.51.100.77" }],
        scannedHosts: 254,
        elapsedMs: 100,
        unsupported: false,
      });
      relocateSelectedDeviceMock.mockResolvedValueOnce(true);
      await discoverConnection("startup");
      await flushAsync();

      expect(getConnectionSnapshot().state).toBe("REAL_CONNECTED");
      getInfoMock.mockReset().mockRejectedValue(new Error("not answering"));
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk]));
      startDeviceDiscoveryMock.mockResolvedValueOnce({
        candidates: [],
        scannedHosts: 254,
        elapsedMs: 100,
        unsupported: false,
      });
      await discoverConnection("startup");
      await flushAsync();

      expect(getMachineSwitchOffer()).toBeNull();
    });

    it("searches on every sweep while the offer is pending, without announcing it twice", async () => {
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk, attic]));
      const announced = vi.fn();
      const stop = subscribeMachineSwitchOffer(announced);

      for (let sweep = 0; sweep < 3; sweep += 1) {
        getInfoMock.mockResolvedValueOnce(atticAnswer);
        await discoverConnection("startup");
        await flushAsync();
      }
      stop();

      expect(startDeviceDiscoveryMock).toHaveBeenCalledTimes(3);
      expect(getMachineSwitchOffer()).toEqual({
        deviceId: "attic",
        fromDeviceId: "selected",
        machineKey: atticKey("ATTIC1"),
      });
      expect(announced).toHaveBeenCalledTimes(1);
    });

    it("withdraws the offer when a later sweep no longer finds the other device answering", async () => {
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk, attic]));
      getInfoMock.mockResolvedValueOnce(atticAnswer);
      await discoverConnection("startup");
      await flushAsync();
      expect(getMachineSwitchOffer()).not.toBeNull();

      await discoverConnection("startup");
      await flushAsync();

      expect(getMachineSwitchOffer()).toBeNull();
    });

    it("does not offer the same machine again after it was declined, and goes on to search the network", async () => {
      getInfoMock.mockResolvedValueOnce(atticAnswer);
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk, attic]));
      await discoverConnection("startup");
      await flushAsync();
      declineMachineSwitchOffer();
      startDeviceDiscoveryMock.mockClear();

      getInfoMock.mockResolvedValueOnce(atticAnswer);
      await discoverConnection("startup");
      await flushAsync();

      expect(getMachineSwitchOffer()).toBeNull();
      expect(selectSavedDeviceMock).not.toHaveBeenCalled();
      expect(startDeviceDiscoveryMock).toHaveBeenCalled();
    });

    it("still switches when the answering device reports no unique id, as before", async () => {
      getInfoMock.mockResolvedValueOnce(HEALTHY).mockResolvedValueOnce(HEALTHY);
      getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([desk, attic]));

      await discoverConnection("startup");
      await flushAsync();

      expect(selectSavedDeviceMock).toHaveBeenCalledWith("attic");
      expect(getMachineSwitchOffer()).toBeNull();
    });

    it("asks when the selected device has no recorded unique id, because the answering one may be another C64", async () => {
      getInfoMock.mockResolvedValueOnce(atticAnswer);
      getSavedDevicesSnapshotMock.mockReturnValue(
        snapshotWith([{ ...desk, lastKnownUniqueId: null, lastKnownHostname: null }, attic]),
      );

      await discoverConnection("startup");
      await flushAsync();

      expect(selectSavedDeviceMock).not.toHaveBeenCalled();
      expect(getMachineSwitchOffer()).toEqual({
        deviceId: "attic",
        fromDeviceId: "selected",
        machineKey: atticKey("ATTIC1"),
      });
    });
  });

  // HARD27-010: before this, the fallback never stopped or restarted the mirror, so Live View
  // stayed bound to the old device's expected source. It showed "The video stream stopped
  // arriving." — or, if the old device came back, kept rendering its picture while the app
  // reported the new one.
  it("follows a live A/V mirror to the new device once verification succeeds", async () => {
    prepareForDeviceRetargetMock.mockResolvedValueOnce({ videoWasLive: true, audioWasLive: true });
    getInfoMock.mockResolvedValueOnce(HEALTHY).mockResolvedValueOnce(HEALTHY);
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([
        { id: "selected", host: "u64", httpPort: 80, hasPassword: false },
        { id: "other", host: "192.0.2.60", httpPort: 80, hasPassword: false },
      ]),
    );

    await discoverConnection("startup");
    await flushAsync();

    // With the identity it verified, so Live View is not followed to a device that cannot stream.
    expect(restartAvMirrorAfterDeviceRetargetMock).toHaveBeenCalledWith(
      { videoWasLive: true, audioWasLive: true },
      "other",
      HEALTHY,
    );
    // The restart must follow the identity stamp, so it binds to the device that just verified.
    expect(completeSavedDeviceVerificationMock.mock.invocationCallOrder[0]).toBeLessThan(
      restartAvMirrorAfterDeviceRetargetMock.mock.invocationCallOrder[0],
    );
  });

  it("leaves the mirror off rather than restarting it on a device that failed verification", async () => {
    prepareForDeviceRetargetMock.mockResolvedValueOnce({ videoWasLive: true, audioWasLive: false });
    getInfoMock.mockResolvedValueOnce(HEALTHY).mockResolvedValueOnce(UNHEALTHY);
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([
        { id: "selected", host: "u64", httpPort: 80, hasPassword: false },
        { id: "flaky", host: "192.0.2.80", httpPort: 80, hasPassword: false },
      ]),
    );

    await discoverConnection("startup");
    await flushAsync();

    expect(restartAvMirrorAfterDeviceRetargetMock).not.toHaveBeenCalled();
  });

  it("reads the saved password and tolerates a secure-storage failure during the sweep (lines 688-696)", async () => {
    getPasswordForDeviceMock.mockRejectedValueOnce(new Error("keystore unavailable"));
    // Sweep probe -> healthy, verification probe -> healthy.
    getInfoMock.mockResolvedValueOnce(HEALTHY).mockResolvedValueOnce(HEALTHY);
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([
        { id: "selected", host: "u64", httpPort: 80, hasPassword: false },
        { id: "secured", host: "192.0.2.70", httpPort: 8080, hasPassword: true },
      ]),
    );

    await discoverConnection("startup");
    await flushAsync();

    expect(getPasswordForDeviceMock).toHaveBeenCalledWith("secured");
    // The swallowed secure-storage failure must surface as a warning, not vanish.
    expect(addLogMock).toHaveBeenCalledWith(
      "warn",
      "Failed to read saved-device password during startup sweep; probing without auth",
      expect.objectContaining({ deviceId: "secured", error: "keystore unavailable" }),
    );
    expect(selectSavedDeviceMock).toHaveBeenCalledWith("secured");
  });

  it("selects the reachable candidate but leaves it unverified when verification fails (HARD16-001 switch-path parity)", async () => {
    // Sweep probe -> healthy (reachable), verification probe -> unhealthy (fails).
    getInfoMock.mockResolvedValueOnce(HEALTHY).mockResolvedValueOnce(UNHEALTHY);
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([
        { id: "selected", host: "u64", httpPort: 80, hasPassword: false },
        { id: "flaky", host: "192.0.2.80", httpPort: 80, hasPassword: false, ftpPort: 21, telnetPort: 23 },
      ]),
    );

    await discoverConnection("startup");
    await flushAsync();

    // Selection now moves to the candidate BEFORE verification (mirrors
    // executeSavedDeviceSwitch), so a failed verify leaves it selected but
    // unverified rather than rolled back.
    expect(selectSavedDeviceMock).toHaveBeenCalledWith("flaky");
    expect(completeSavedDeviceVerificationMock).not.toHaveBeenCalled();
    // A failed verification never promotes to REAL_CONNECTED, so the runtime API is never pointed at the candidate.
    expect(applyC64APIRuntimeConfigMock.mock.calls.map(([baseUrl]) => baseUrl)).not.toContain("http://192.0.2.80");
  });

  it("stamps only the reachable device's identity, never the still-selected powered-off device (HARD16-001)", async () => {
    const deviceA = {
      id: "selected",
      host: "u64",
      httpPort: 80,
      hasPassword: false,
      lastKnownUniqueId: "uidB",
      lastKnownHostname: "u64host",
      lastKnownProduct: "c64u",
      ftpPort: 21,
      telnetPort: 23,
    };
    const deviceB = {
      id: "other",
      host: "192.0.2.60",
      httpPort: 80,
      hasPassword: false,
      lastKnownUniqueId: "uidB",
      ftpPort: 2121,
      telnetPort: 2323,
    };
    const infoB = { product: "Ultimate-64", unique_id: "uidB", firmware_version: "3.15", hostname: "u64host" };

    // Selection is stateful: A is selected until selectSavedDevice flips it to B,
    // so identity stamping sees exactly the device selected at each moment.
    let selectedId = "selected";
    selectSavedDeviceMock.mockImplementation((id: string) => {
      selectedId = id;
    });
    getSelectedSavedDeviceMock.mockImplementation(() => (selectedId === "selected" ? deviceA : deviceB));
    resolveCanonicalProductFamilyCodeMock.mockReturnValue("u64");

    getSavedDevicesSnapshotMock.mockReturnValue(snapshotWith([deviceA, deviceB]));
    // Sweep probe of B -> healthy; verification probe of B -> healthy.
    getInfoMock.mockResolvedValueOnce(infoB).mockResolvedValueOnce(infoB);

    await discoverConnection("startup");
    await flushAsync();

    // The corruption (fails today): verifying while A is still selected stamps
    // B's identity onto A via setSnapshot -> rememberSelectedSavedDeviceIdentity.
    expect(completeSavedDeviceVerificationMock).not.toHaveBeenCalledWith("selected", expect.anything());
    // B is selected, verified, and its ports applied — the switch path's behaviour.
    expect(selectSavedDeviceMock).toHaveBeenCalledWith("other");
    expect(completeSavedDeviceVerificationMock).toHaveBeenCalledWith("other", infoB);
    expect(setStoredFtpPortMock).toHaveBeenCalledWith(2121);
    expect(setStoredTelnetPortMock).toHaveBeenCalledWith(2323);
    const stampedIds = updateSavedDeviceMock.mock.calls
      .filter(([, update]) => "lastSuccessfulConnectionAt" in (update as object))
      .map(([id]) => id);
    expect(stampedIds).toEqual(["other"]);
  });

  it("connects at once when the LAN scan finds the selected C64 at a new address", async () => {
    const found = [{ uniqueId: "5D0464", hostname: "c64u", address: "192.0.2.77" }];
    startDeviceDiscoveryMock.mockResolvedValue({
      candidates: found,
      scannedHosts: 254,
      elapsedMs: 10,
      unsupported: false,
    });
    let relocated = false;
    relocateSelectedDeviceMock.mockImplementationOnce(async (find) => (relocated = (await find()).length === 1));
    getInfoMock.mockImplementation(async () => (relocated ? HEALTHY : UNHEALTHY));
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([{ id: "selected", host: "u64", httpPort: 80, hasPassword: false }]),
    );

    await discoverConnection("startup");
    await flushAsync();

    expect(relocateSelectedDeviceMock).toHaveBeenCalledTimes(1);
    expect(getConnectionSnapshot().state).toBe("REAL_CONNECTED");
  });

  it("does not connect when the scan relocates the saved device but the device still does not answer", async () => {
    const found = [{ uniqueId: "5D0464", hostname: "c64u", address: "192.0.2.77" }];
    startDeviceDiscoveryMock.mockResolvedValue({
      candidates: found,
      scannedHosts: 254,
      elapsedMs: 10,
      unsupported: false,
    });
    relocateSelectedDeviceMock.mockImplementationOnce(async (find) => (await find()).length === 1);
    getInfoMock.mockResolvedValue(UNHEALTHY);
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([{ id: "selected", host: "u64", httpPort: 80, hasPassword: false }]),
    );

    await discoverConnection("startup");
    await flushAsync();

    expect(relocateSelectedDeviceMock).toHaveBeenCalledTimes(1);
    expect(getConnectionSnapshot().state).toBe("OFFLINE_NO_DEMO");
    expect(getConnectionSnapshot().state).not.toBe("REAL_CONNECTED");
  });

  it("stays connected when the moved C64 is promoted by its own answer before the scan run finishes", async () => {
    const found = [{ uniqueId: "5D0464", hostname: "c64u", address: "192.0.2.77" }];
    startDeviceDiscoveryMock.mockResolvedValue({
      candidates: found,
      scannedHosts: 254,
      elapsedMs: 10,
      unsupported: false,
    });
    let relocated = false;
    relocateSelectedDeviceMock.mockImplementationOnce(async () => {
      relocated = true;
      noteReachable("u64", "rest", HEALTHY as never);
      await flushAsync();
      return true;
    });
    getInfoMock.mockImplementation(async () => (relocated ? HEALTHY : UNHEALTHY));
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([{ id: "selected", host: "u64", httpPort: 80, hasPassword: false }]),
    );

    await discoverConnection("startup");
    await flushAsync();

    expect(getConnectionSnapshot().state).toBe("REAL_CONNECTED");
  });

  it("skips the sweep and proceeds to LAN discovery when there are no other saved devices", async () => {
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([{ id: "selected", host: "u64", httpPort: 80, hasPassword: false }]),
    );

    await discoverConnection("startup");
    await flushAsync();

    expect(selectSavedDeviceMock).not.toHaveBeenCalled();
    expect(startDeviceDiscoveryMock).toHaveBeenCalled();
    expect(getConnectionSnapshot().lastDiscoveryTrigger).toBe("startup");
  });
});

// HARD18-007: the manual (badge-tap) recovery affordance previously ran
// exactly one probe against the stored (possibly stale, e.g. DHCP
// re-assigned after a firmware-wedge power-cycle) host and gave up straight
// to Offline - it never reached the saved-device sweep or LAN scan that
// startup/resume already use.
describe("manual reconnect escalation (HARD18-007)", () => {
  it("falls back to a reachable saved device when the stored host fails a manual probe", async () => {
    // Primary probe of the stored/selected host -> unreachable, then the
    // sweep probe of the other saved device -> healthy, then its
    // verification probe -> healthy.
    getInfoMock.mockResolvedValueOnce(UNHEALTHY).mockResolvedValueOnce(HEALTHY).mockResolvedValueOnce(HEALTHY);
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([
        { id: "selected", host: "u64", httpPort: 80, hasPassword: false },
        { id: "other", host: "192.0.2.60", httpPort: 80, hasPassword: false },
      ]),
    );

    await discoverConnection("manual");
    await flushAsync();

    expect(selectSavedDeviceMock).toHaveBeenCalledWith("other");
    expect(completeSavedDeviceVerificationMock).toHaveBeenCalledWith("other", HEALTHY);
    // The cheaper, targeted sweep found a reachable device - no need to
    // burst a full LAN scan.
    expect(startDeviceDiscoveryMock).not.toHaveBeenCalled();
  });

  it("falls back to a LAN scan when no other saved device is reachable either", async () => {
    getInfoMock.mockResolvedValue(UNHEALTHY);
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([
        { id: "selected", host: "u64", httpPort: 80, hasPassword: false },
        { id: "other", host: "192.0.2.60", httpPort: 80, hasPassword: false },
      ]),
    );

    await discoverConnection("manual");
    await flushAsync();

    expect(startDeviceDiscoveryMock).toHaveBeenCalled();
  });

  it("does not re-trigger the sweep/scan escalation on a rapid repeated manual tap (rate-limited)", async () => {
    getInfoMock.mockResolvedValue(UNHEALTHY);
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([
        { id: "selected", host: "u64", httpPort: 80, hasPassword: false },
        { id: "other", host: "192.0.2.60", httpPort: 80, hasPassword: false },
      ]),
    );

    await discoverConnection("manual");
    await flushAsync();
    expect(startDeviceDiscoveryMock).toHaveBeenCalledTimes(1);

    startDeviceDiscoveryMock.mockClear();
    await discoverConnection("manual");
    await flushAsync();

    expect(startDeviceDiscoveryMock).not.toHaveBeenCalled();
  });
});

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

describe("a user choice made while a discovery is still running", () => {
  it("keeps Demo Mode chosen during a manual LAN scan when that scan then finds nothing", async () => {
    getInfoMock.mockResolvedValue(UNHEALTHY);
    const lanScan = deferred<{ candidates: never[]; scannedHosts: number; elapsedMs: number; unsupported: boolean }>();
    startDeviceDiscoveryMock.mockReturnValueOnce(lanScan.promise);

    const discovery = discoverConnection("manual");
    await vi.waitFor(() => expect(startDeviceDiscoveryMock).toHaveBeenCalled());
    await pinDemoModeByUserChoice();
    expect(getConnectionSnapshot().state).toBe("DEMO_ACTIVE");

    lanScan.resolve({ candidates: [], scannedHosts: 12, elapsedMs: 8000, unsupported: false });
    await discovery;

    expect(getConnectionSnapshot().state).toBe("DEMO_ACTIVE");
    expect(isDemoModePinnedByUser()).toBe(true);
  });

  it("does not select the reachable saved device when the user switched devices while the old one was released", async () => {
    getInfoMock.mockResolvedValueOnce(UNHEALTHY).mockResolvedValue(HEALTHY);
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([
        { id: "selected", host: "u64", httpPort: 80, hasPassword: false },
        { id: "other", host: "192.0.2.60", httpPort: 80, hasPassword: false },
      ]),
    );
    const release = deferred<{ videoWasLive: boolean; audioWasLive: boolean }>();
    prepareForDeviceRetargetMock.mockReturnValueOnce(release.promise);

    const discovery = discoverConnection("manual");
    await vi.waitFor(() => expect(prepareForDeviceRetargetMock).toHaveBeenCalled());
    await verifyCurrentConnectionTarget({ deviceHost: "192.0.2.70" });
    release.resolve({ videoWasLive: false, audioWasLive: false });
    await discovery;

    expect(selectSavedDeviceMock).not.toHaveBeenCalled();
    expect(applyC64APIRuntimeConfigMock).toHaveBeenLastCalledWith("http://192.0.2.70", undefined, "192.0.2.70");
  });

  it("neither completes the verification nor restarts the mirror when the user chose another device while the sweep verified", async () => {
    prepareForDeviceRetargetMock.mockResolvedValueOnce({ videoWasLive: true, audioWasLive: true });
    getInfoMock.mockResolvedValueOnce(HEALTHY);
    const sweepVerification = deferred<typeof HEALTHY>();
    getInfoMock.mockReturnValueOnce(sweepVerification.promise);
    getSavedDevicesSnapshotMock.mockReturnValue(
      snapshotWith([
        { id: "selected", host: "u64", httpPort: 80, hasPassword: false },
        { id: "other", host: "192.0.2.60", httpPort: 80, hasPassword: false },
      ]),
    );

    const discovery = discoverConnection("startup");
    await vi.waitFor(() => expect(selectSavedDeviceMock).toHaveBeenCalledWith("other"));
    getInfoMock.mockResolvedValueOnce(HEALTHY);
    await verifyCurrentConnectionTarget({ deviceHost: "192.0.2.70" });
    sweepVerification.resolve(HEALTHY);
    await discovery;
    await flushAsync();

    expect(completeSavedDeviceVerificationMock).not.toHaveBeenCalled();
    expect(restartAvMirrorAfterDeviceRetargetMock).not.toHaveBeenCalled();
  });

  it("ends the search a run started when the user connects to another device while it scans", async () => {
    getInfoMock.mockResolvedValue(UNHEALTHY);
    const lanScan = deferred<{ candidates: never[]; scannedHosts: number; elapsedMs: number; unsupported: boolean }>();
    startDeviceDiscoveryMock.mockReturnValueOnce(lanScan.promise);

    const discovery = discoverConnection("manual");
    await vi.waitFor(() => expect(startDeviceDiscoveryMock).toHaveBeenCalled());
    expect(discardDeviceDiscoveryMock).not.toHaveBeenCalled();
    getInfoMock.mockResolvedValue(HEALTHY);
    await verifyCurrentConnectionTarget({ deviceHost: "192.0.2.70" });

    expect(discardDeviceDiscoveryMock).toHaveBeenCalledTimes(1);
    lanScan.resolve({ candidates: [], scannedHosts: 12, elapsedMs: 8000, unsupported: false });
    await discovery;
  });

  it("keeps the results of a search that finished, even though the run then goes offline", async () => {
    getInfoMock.mockResolvedValue(UNHEALTHY);
    startDeviceDiscoveryMock.mockResolvedValueOnce({
      candidates: [{ address: "192.0.2.90", httpPort: 80, source: ["lan-scan"], product: "Ultimate 64" }],
      scannedHosts: 12,
      elapsedMs: 8000,
      unsupported: false,
    });

    await discoverConnection("manual");

    expect(getConnectionSnapshot().state).toBe("OFFLINE_NO_DEMO");
    expect(discardDeviceDiscoveryMock).not.toHaveBeenCalled();
  });

  it("does not enter Demo Mode over a device the user switched to while the simulated device was starting", async () => {
    getInfoMock.mockResolvedValue(HEALTHY);
    await verifyCurrentConnectionTarget({ deviceHost: "u64" });
    const mockStart = deferred<{ baseUrl: string; ftpPort?: number }>();
    vi.mocked(startMockServer).mockReturnValueOnce(mockStart.promise);

    const choosingDemo = pinDemoModeByUserChoice();
    await verifyCurrentConnectionTarget({ deviceHost: "192.0.2.60" });
    expect(getConnectionSnapshot().state).toBe("REAL_CONNECTED");
    mockStart.resolve({ baseUrl: "http://127.0.0.1:45999" });
    await choosingDemo;

    expect(getConnectionSnapshot().state).toBe("REAL_CONNECTED");
    expect(applyC64APIRuntimeConfigMock).toHaveBeenLastCalledWith("http://192.0.2.60", undefined, "192.0.2.60");
  });
});
