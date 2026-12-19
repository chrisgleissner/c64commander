/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProbeInfoResult } from "@/lib/connection/probeInfo";

const mocks = vi.hoisted(() => ({
  probe: vi.fn(),
  discoverConnection: vi.fn(),
  declineDemoMode: vi.fn(),
  connectionState: "DISCOVERING",
  goOffline: vi.fn(async (_trigger: string) => undefined),
  addLog: vi.fn(),
  discovery: { candidates: [] as unknown[] },
  routedHosts: [] as string[],
  routedSignals: [] as (AbortSignal | undefined)[],
  routingActive: false,
  endRoutingWait: undefined as (() => void) | undefined,
}));

vi.mock("@/lib/connection/c64Routing", () => ({
  withProbeRouting: async <T>(host: string, task: () => Promise<T>, signal?: AbortSignal) => {
    mocks.routedHosts.push(host);
    mocks.routedSignals.push(signal);
    mocks.endRoutingWait?.();
    if (signal?.aborted) return null;
    mocks.routingActive = true;
    try {
      return await task();
    } finally {
      mocks.routingActive = false;
    }
  },
}));

vi.mock("@/lib/deviceDiscovery/discoveryManager", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/deviceDiscovery/discoveryManager")>()),
  getDeviceDiscoveryState: () => ({ candidates: mocks.discovery.candidates }),
}));
vi.mock("@/lib/connection/connectionManager", () => ({
  probeDeviceReachability: (...args: unknown[]) => mocks.probe(...args),
  discoverConnection: (...args: unknown[]) => mocks.discoverConnection(...args),
  declineDemoMode: (...args: unknown[]) => mocks.declineDemoMode(...args),
  getConnectionSnapshot: () => ({ state: mocks.connectionState }),
  transitionToOfflineNoDemo: (trigger: string) => mocks.goOffline(trigger),
}));

vi.mock("@/lib/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logging")>()),
  addLog: (...args: unknown[]) => mocks.addLog(...args),
}));

const answered = (info: Record<string, string>): ProbeInfoResult => ({
  ok: true,
  deviceInfo: { errors: [], ...info } as never,
  error: null,
  restOutcome: "ok",
});
const failed = (restOutcome: ProbeInfoResult["restOutcome"], authRequired = false): ProbeInfoResult => ({
  ok: false,
  deviceInfo: null,
  error: `failed: ${restOutcome}`,
  authRequired,
  restOutcome,
});

const SAME_MACHINE = { product: "C64 Ultimate", hostname: "c64u-aaaaaa", unique_id: "AAAAAA" };
const OLD = { host: "192.0.2.10", product: "C64 Ultimate", hostname: "c64u-aaaaaa", unique_id: "AAAAAA" };
const CONNECTED_AT = "2026-12-01T10:00:00.000Z";

const load = async () => {
  vi.resetModules();
  const save = await import("@/lib/connection/checkedHostSave");
  const store = await import("@/lib/savedDevices/store");
  const api = await import("@/lib/c64api");
  return { save, store, api };
};

/** A device that has connected before: a real address, a known identity, a password flag and a stamp. */
const seedConnectedDevice = (store: Awaited<ReturnType<typeof load>>["store"]) => {
  const id = store.getSelectedSavedDevice()!.id;
  store.updateSavedDevice(id, { host: OLD.host, hasPassword: true });
  store.updateSavedDevice(id, {
    lastKnownProduct: "C64U",
    lastKnownHostname: OLD.hostname,
    lastKnownUniqueId: OLD.unique_id,
    lastSuccessfulConnectionAt: CONNECTED_AT,
  });
  return id;
};

const snapshotOf = (store: Awaited<ReturnType<typeof load>>["store"]) =>
  JSON.stringify(store.getSavedDevicesSnapshot().devices);

describe("checking a typed address before saving it", () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.endRoutingWait = undefined;
    Object.values(mocks).forEach((mock) => vi.isMockFunction(mock) && mock.mockReset());
    mocks.discovery.candidates = [];
    mocks.routedHosts.length = 0;
    mocks.routedSignals.length = 0;
    mocks.routingActive = false;
    mocks.probe.mockResolvedValue(answered({ product: "C64 Ultimate", hostname: "c64u-bbbbbb", unique_id: "BBBBBB" }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["nothing answers", failed("timeout"), "no-answer"],
    ["the connection is refused", failed("refused"), "refused"],
    ["the name does not resolve", failed("dns"), "no-answer"],
    ["a web server that is not a C64 answers", failed("not-ultimate"), "not-a-c64"],
    ["something answers with an HTTP error", failed("http-error"), "busy"],
  ] as const)("changes nothing when %s", async (_name, probe, status) => {
    const { save, store, api } = await load();
    seedConnectedDevice(store);
    const before = snapshotOf(store);
    const storedHostBefore = localStorage.getItem("c64u_device_host");
    const runtimeBefore = api.getC64APIConfigSnapshot();
    mocks.probe.mockResolvedValue(probe);

    const outcome = await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { trigger: "manual" });

    expect(outcome).toEqual({ status, host: "192.0.2.99" });
    expect(snapshotOf(store)).toBe(before);
    expect(localStorage.getItem("c64u_device_host")).toBe(storedHostBefore);
    expect(api.getC64APIConfigSnapshot()).toEqual(runtimeBefore);
    expect(mocks.discoverConnection).not.toHaveBeenCalled();
    expect(mocks.declineDemoMode).not.toHaveBeenCalled();
  });

  it("ends the connection search that followed a saved address when the address is canceled while it runs", async () => {
    const { save, store } = await load();
    seedConnectedDevice(store);
    mocks.probe.mockResolvedValue(answered(SAME_MACHINE));
    mocks.discoverConnection.mockImplementation(() => new Promise<void>(() => undefined));
    const controller = new AbortController();

    const outcome = await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", {
      trigger: "manual",
      signal: controller.signal,
    });
    expect(outcome).toMatchObject({ status: "saved" });
    expect(mocks.goOffline).not.toHaveBeenCalled();
    controller.abort();

    await vi.waitFor(() => expect(mocks.goOffline).toHaveBeenCalledWith("manual"));
  });

  it.each([["an unrelated product"], [""]])(
    "changes nothing when a server answers with %j as its product",
    async (product) => {
      const { save, store, api } = await load();
      seedConnectedDevice(store);
      const before = snapshotOf(store);
      const runtimeBefore = api.getC64APIConfigSnapshot();
      mocks.probe.mockResolvedValue(answered({ product, hostname: "web", unique_id: "WEB" }));

      const outcome = await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { trigger: "manual" });

      expect(outcome).toEqual({ status: "not-a-c64", host: "192.0.2.99" });
      expect(snapshotOf(store)).toBe(before);
      expect(api.getC64APIConfigSnapshot()).toEqual(runtimeBefore);
      expect(mocks.discoverConnection).not.toHaveBeenCalled();
    },
  );

  it.each([["Ultimate 64"], ["C64U"], ["Ultimate-II+L"], ["Ultimate 128 Future"]])(
    "accepts %j as a product of an Ultimate",
    async (product) => {
      const { save } = await load();
      mocks.probe.mockResolvedValue(answered({ product, hostname: "x", unique_id: "X1" }));

      const outcome = await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { trigger: "manual" });

      expect(outcome).toMatchObject({ status: "saved" });
    },
  );

  it("probes the typed address while the app is routed to the network that holds it", async () => {
    const { save, store } = await load();
    seedConnectedDevice(store);
    let routedDuringProbe = false;
    mocks.probe.mockImplementation(async () => {
      routedDuringProbe = mocks.routingActive;
      return failed("timeout");
    });

    await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { trigger: "manual" });

    expect(routedDuringProbe).toBe(true);
    expect(mocks.routedHosts).toEqual(["192.0.2.99"]);
  });

  it("hands the routing a signal that a cancel of the caller ends, so that the wait for a typed name stops", async () => {
    const { save, store } = await load();
    seedConnectedDevice(store);
    const controller = new AbortController();
    let endedWithCaller = false;
    mocks.endRoutingWait = () => {
      expect(mocks.routedSignals[0]?.aborted).toBe(false);
      controller.abort();
      endedWithCaller = mocks.routedSignals[0]?.aborted ?? false;
    };

    await save.checkAndSaveHost("c64u", "192.0.2.10", { trigger: "manual", signal: controller.signal });

    expect(endedWithCaller).toBe(true);
  });

  it("ends the routing wait and the probe together at one deadline for the whole check", async () => {
    vi.useFakeTimers();
    const { save, store } = await load();
    seedConnectedDevice(store);
    mocks.probe.mockReturnValue(new Promise(() => undefined));

    const pending = save.checkAndSaveHost("c64u", OLD.host, {});
    await vi.advanceTimersByTimeAsync(5_900);
    expect(mocks.routedSignals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(200);

    expect(mocks.routedSignals[0]?.aborted).toBe(true);
    await expect(pending).resolves.toEqual({ status: "no-answer", host: "c64u" });
  });

  it("removes its listener from the signal of the caller when the check is over", async () => {
    const { save, store } = await load();
    seedConnectedDevice(store);
    const controller = new AbortController();
    const removed = vi.spyOn(controller.signal, "removeEventListener");
    mocks.probe.mockResolvedValue(failed("timeout"));

    await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { trigger: "manual", signal: controller.signal });

    expect(removed).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("probes nothing and reports the check as canceled when the cancel came during the routing wait", async () => {
    const { save, store } = await load();
    seedConnectedDevice(store);
    const controller = new AbortController();
    mocks.endRoutingWait = () => controller.abort();
    const before = snapshotOf(store);

    const outcome = await save.checkAndSaveHost("c64u", "192.0.2.10", { trigger: "manual", signal: controller.signal });

    expect(outcome).toEqual({ status: "cancelled", host: "c64u" });
    expect(mocks.probe).not.toHaveBeenCalled();
    expect(snapshotOf(store)).toBe(before);
  });

  it("probes nothing when a newer action took the claim during the routing wait", async () => {
    const { save, store } = await load();
    seedConnectedDevice(store);
    const { claimConnection } = await import("@/lib/connection/connectionClaim");
    const claim = claimConnection();
    mocks.endRoutingWait = () => {
      claimConnection();
    };
    const before = snapshotOf(store);

    const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, { trigger: "manual", claim });

    expect(outcome).toEqual({ status: "cancelled", host: "192.0.2.99" });
    expect(mocks.probe).not.toHaveBeenCalled();
    expect(snapshotOf(store)).toBe(before);
  });

  it("probes nothing when another device was selected during the routing wait", async () => {
    const { save, store } = await load();
    const selectedId = seedConnectedDevice(store);
    mocks.endRoutingWait = () => store.updateSavedDevice(selectedId, { host: "192.0.2.50" });

    const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, { trigger: "manual" });

    expect(outcome).toEqual({ status: "cancelled", host: "192.0.2.99" });
    expect(mocks.probe).not.toHaveBeenCalled();
  });

  it("saves nothing and starts no connection when the check is canceled while the address is still being probed", async () => {
    const { save, store, api } = await load();
    seedConnectedDevice(store);
    const before = snapshotOf(store);
    const runtimeBefore = api.getC64APIConfigSnapshot();
    const controller = new AbortController();
    mocks.probe.mockImplementation(async () => {
      controller.abort();
      return answered(SAME_MACHINE);
    });

    const outcome = await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", {
      trigger: "manual",
      signal: controller.signal,
    });

    expect(outcome).toEqual({ status: "cancelled", host: "192.0.2.99" });
    expect(snapshotOf(store)).toBe(before);
    expect(api.getC64APIConfigSnapshot()).toEqual(runtimeBefore);
    expect(mocks.discoverConnection).not.toHaveBeenCalled();
    expect(mocks.declineDemoMode).not.toHaveBeenCalled();
  });

  it("ends a check at once when it is canceled during a probe that never answers, and lets the next check start", async () => {
    const { save } = await load();
    const controller = new AbortController();
    mocks.probe.mockImplementationOnce(() => new Promise(() => undefined));

    const cancelled = save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { signal: controller.signal });
    await vi.waitFor(() => expect(mocks.probe).toHaveBeenCalledTimes(1));
    expect(mocks.probe.mock.calls[0][0]).toMatchObject({ signal: controller.signal });
    controller.abort();

    const first = await Promise.race([cancelled, new Promise<string>((resolve) => setTimeout(resolve, 500, "late"))]);
    expect(first).toEqual({ status: "cancelled", host: "192.0.2.99" });

    mocks.probe.mockResolvedValueOnce(failed("timeout"));
    await expect(save.checkAndSaveHost("192.0.2.98", "192.0.2.10")).resolves.toMatchObject({ status: "no-answer" });
  });

  it("does not probe an address whose check was canceled while it waited behind another check", async () => {
    const { save, store } = await load();
    seedConnectedDevice(store);
    const controller = new AbortController();
    controller.abort();

    const outcome = await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { signal: controller.signal });

    expect(outcome.status).toBe("cancelled");
    expect(mocks.probe).not.toHaveBeenCalled();
  });

  it("keeps the identity, password flag and stamp of the saved device when the typed address has a typo", async () => {
    const { save, store } = await load();
    const id = seedConnectedDevice(store);

    mocks.probe.mockResolvedValue(failed("dns"));
    await save.checkAndSaveHost("192.0.2.1O", "192.0.2.10", {});

    expect(store.getSavedDeviceById(id)).toMatchObject({
      host: OLD.host,
      hasPassword: true,
      lastKnownHostname: OLD.hostname,
      lastKnownUniqueId: OLD.unique_id,
      lastSuccessfulConnectionAt: CONNECTED_AT,
    });
  });

  it("asks the address before any stored address changes", async () => {
    const { save, store, api } = await load();
    const id = seedConnectedDevice(store);
    const seenWhileProbing: unknown[] = [];
    mocks.probe.mockImplementation(async (options: { deviceHost: string }) => {
      seenWhileProbing.push({
        probed: options.deviceHost,
        savedHost: store.getSavedDeviceById(id)?.host,
        runtimeHost: api.getC64APIConfigSnapshot().deviceHost,
        storedHost: localStorage.getItem("c64u_device_host"),
      });
      return answered({ product: "C64 Ultimate", hostname: OLD.hostname, unique_id: OLD.unique_id });
    });
    const storedBefore = localStorage.getItem("c64u_device_host");
    const runtimeBefore = api.getC64APIConfigSnapshot().deviceHost;

    await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { trigger: "manual" });

    expect(seenWhileProbing).toEqual([
      { probed: "192.0.2.99", savedHost: OLD.host, runtimeHost: runtimeBefore, storedHost: storedBefore },
    ]);
  });

  it("saves the address in place when the same machine answers there, and starts connecting", async () => {
    const { save, store } = await load();
    const id = seedConnectedDevice(store);
    mocks.probe.mockResolvedValue(answered(SAME_MACHINE));

    const outcome = await save.checkAndSaveHost(" 192.0.2.99 ", "192.0.2.10", { trigger: "manual" });

    expect(outcome).toEqual({ status: "saved", host: "192.0.2.99", deviceId: id, switchRequired: false });
    expect(store.getSelectedSavedDevice()).toMatchObject({
      id,
      host: "192.0.2.99",
      lastKnownHostname: "c64u-aaaaaa",
      lastKnownUniqueId: "AAAAAA",
      lastKnownProduct: "C64U",
      lastSuccessfulConnectionAt: CONNECTED_AT,
    });
    expect(mocks.discoverConnection).toHaveBeenCalledWith("manual");
    expect(mocks.declineDemoMode).not.toHaveBeenCalled();
  });

  it("keeps the identity of the saved device when the same machine answers at a new address", async () => {
    const { save, store } = await load();
    const id = seedConnectedDevice(store);
    mocks.probe.mockResolvedValue(answered({ product: "C64 Ultimate", hostname: OLD.hostname, unique_id: "AAAAAA" }));

    await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { asNewDevice: true, trigger: "manual" });

    expect(store.getSavedDevicesSnapshot().devices).toHaveLength(1);
    expect(store.getSavedDeviceById(id)).toMatchObject({
      host: "192.0.2.99",
      lastKnownHostname: OLD.hostname,
      lastKnownUniqueId: "AAAAAA",
      lastSuccessfulConnectionAt: CONNECTED_AT,
    });
  });

  it("tells the caller that the save closes the offer before it closes it, also when it saves in place", async () => {
    const { save, store } = await load();
    seedConnectedDevice(store);
    mocks.probe.mockResolvedValue(answered(SAME_MACHINE));
    const closedBefore: number[] = [];
    mocks.declineDemoMode.mockClear();

    await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", {
      dismissInterstitial: true,
      onOfferDismissedBySave: () => closedBefore.push(mocks.declineDemoMode.mock.calls.length),
    });

    expect(closedBefore).toEqual([0]);
    expect(mocks.declineDemoMode).toHaveBeenCalledTimes(1);
  });

  it("tells the Demo Mode offer to retry with the saved address", async () => {
    const { save, store } = await load();
    seedConnectedDevice(store);
    mocks.probe.mockResolvedValue(answered(SAME_MACHINE));

    await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { dismissInterstitial: true, trigger: "settings" });

    expect(mocks.declineDemoMode).toHaveBeenCalledWith({ retry: "settings" });
    expect(mocks.discoverConnection).not.toHaveBeenCalled();
  });

  it("saves the address of a C64 that asks for a password in place when the selected device never connected and has no password", async () => {
    const { save, store } = await load();
    const id = store.getSelectedSavedDevice()!.id;
    store.updateSavedDevice(id, { host: OLD.host, hasPassword: false });
    mocks.probe.mockResolvedValue(failed("auth", true));

    const outcome = await save.checkAndSaveHost("192.0.2.99", "192.0.2.10", { trigger: "manual" });

    expect(outcome).toEqual({ status: "needs-password", host: "192.0.2.99", deviceId: id, switchRequired: false });
    expect(store.getSavedDeviceById(id)?.host).toBe("192.0.2.99");
    expect(mocks.discoverConnection).toHaveBeenCalledWith("manual");
  });

  describe("the saved password", () => {
    const storeSecret = async (api: Awaited<ReturnType<typeof load>>["api"], deviceId: string) => {
      api.updateC64APIConfig(api.buildBaseUrlFromDeviceHost(OLD.host), "secret", OLD.host);
      const secure = await import("@/lib/secureStorage");
      await vi.waitFor(async () => expect(await secure.getPasswordForDevice(deviceId)).toBe("secret"));
      return secure;
    };

    const askForPasswordUnlessGiven = (password: string) =>
      mocks.probe.mockImplementation(async (options: { password: string | null }) =>
        options.password === password
          ? answered({ product: "C64 Ultimate", hostname: "c64u-aaaaaa", unique_id: "AAAAAA" })
          : failed("auth", true),
      );

    it("is not sent to an address that does not ask for one", async () => {
      const { save, store: devices, api } = await load();
      const selectedId = seedConnectedDevice(devices);
      await storeSecret(api, selectedId);

      await save.checkAndSaveHost("192.0.2.99", OLD.host, {});

      expect(mocks.probe.mock.calls.map(([options]) => options.password)).toEqual([null]);
    });

    it("is not sent to an address that asks for one when nothing ties the address to the selected device", async () => {
      const { save, store: devices, api } = await load();
      const selectedId = seedConnectedDevice(devices);
      await storeSecret(api, selectedId);
      askForPasswordUnlessGiven("secret");

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, {});

      expect(mocks.probe.mock.calls.map(([options]) => options.password)).toEqual([null]);
      expect(outcome).toMatchObject({ status: "needs-password", switchRequired: true });
      expect((outcome as { deviceId: string }).deviceId).not.toBe(selectedId);
    });

    it("is sent to the address the selected device already has", async () => {
      const { save, store: devices, api } = await load();
      const selectedId = seedConnectedDevice(devices);
      await storeSecret(api, selectedId);
      askForPasswordUnlessGiven("secret");

      const outcome = await save.checkAndSaveHost(OLD.host, OLD.host, {});

      expect(mocks.probe.mock.calls.map(([options]) => options.password)).toEqual(["secret"]);
      expect(outcome).toEqual({ status: "saved", host: OLD.host, deviceId: selectedId, switchRequired: false });
    });

    it("is sent to the hostname the selected device reported, and to an address a search found it at", async () => {
      const { save, store: devices, api } = await load();
      const selectedId = seedConnectedDevice(devices);
      await storeSecret(api, selectedId);
      askForPasswordUnlessGiven("secret");

      await save.checkAndSaveHost("c64u-aaaaaa.local", OLD.host, {});
      mocks.discovery.candidates = [
        { address: "192.0.2.77", host: null, httpPort: 80, uniqueId: "AAAAAA", hostname: "c64u-aaaaaa", addresses: [] },
      ];
      await save.checkAndSaveHost("192.0.2.77", OLD.host, {});

      expect(mocks.probe.mock.calls.map(([options]) => options.password)).toEqual(["secret", "secret"]);
      expect(devices.getSavedDeviceById(selectedId)).toBeTruthy();
    });

    it("is never sent when the address is saved as another device", async () => {
      const { save, store: devices, api } = await load();
      const selectedId = seedConnectedDevice(devices);
      await storeSecret(api, selectedId);
      askForPasswordUnlessGiven("secret");

      const outcome = await save.checkAndSaveHost("192.0.2.98", OLD.host, { asNewDevice: true });

      expect(mocks.probe.mock.calls.map(([options]) => options.password)).toEqual([null]);
      expect(outcome).toMatchObject({ status: "needs-password", switchRequired: true });
    });

    it("is kept when the address is saved while the simulated device is the running connection", async () => {
      const { save, store: devices, api } = await load();
      const selectedId = seedConnectedDevice(devices);
      const secure = await storeSecret(api, selectedId);
      api.applyC64APIRuntimeConfig("http://127.0.0.1:1", undefined, "127.0.0.1:1");
      expect(api.getC64APIConfigSnapshot().password).toBeUndefined();
      askForPasswordUnlessGiven("secret");

      const outcome = await save.checkAndSaveHost(OLD.host, "127.0.0.1:1", {});

      expect(outcome).toMatchObject({ status: "saved", deviceId: selectedId });
      await vi.waitFor(async () => expect(await secure.getPasswordForDevice(selectedId)).toBe("secret"));
      expect(devices.getSavedDeviceById(selectedId)?.hasPassword).toBe(true);
    });
  });

  describe("saving an address", () => {
    const addEntry = (store: Awaited<ReturnType<typeof load>>["store"], id: string, uniqueId: string | null) =>
      store.addSavedDevice({
        id,
        name: id,
        host: "192.0.2.99",
        httpPort: 80,
        ftpPort: 21,
        telnetPort: 23,
        lastKnownProduct: "C64U",
        lastKnownHostname: uniqueId ? `c64u-${uniqueId.toLowerCase()}` : null,
        lastKnownUniqueId: uniqueId,
        hasPassword: true,
      });

    it("keeps the stored password when secure storage has not been read yet", async () => {
      const { save, store: devices, api } = await load();
      const selectedId = seedConnectedDevice(devices);
      const secure = await import("@/lib/secureStorage");
      await secure.setPasswordForDevice(selectedId, "secret");
      secure.resetStoredPasswordCache();
      api.applyC64APIRuntimeConfig("http://127.0.0.1:1", undefined, "127.0.0.1:1");
      mocks.probe.mockResolvedValue(answered({ product: "C64 Ultimate", hostname: OLD.hostname, unique_id: "AAAAAA" }));

      const outcome = await save.checkAndSaveHost("c64u-aaaaaa.local", OLD.host, {});

      expect(outcome).toMatchObject({ status: "saved", deviceId: selectedId, switchRequired: false });
      expect(await secure.getPasswordForDevice(selectedId)).toBe("secret");
      expect(devices.getSavedDeviceById(selectedId)?.hasPassword).toBe(true);
    });

    it("saves another machine that answers at the address of the selected device as its own entry", async () => {
      const { save, store: devices } = await load();
      const selectedId = seedConnectedDevice(devices);
      await (await import("@/lib/secureStorage")).setPasswordForDevice(selectedId, "secret");
      const before = JSON.stringify(devices.getSavedDeviceById(selectedId));

      const outcome = await save.checkAndSaveHost(OLD.host, OLD.host, {});

      expect(outcome).toMatchObject({ status: "saved", switchRequired: true });
      expect((outcome as { deviceId: string }).deviceId).not.toBe(selectedId);
      expect(JSON.stringify(devices.getSavedDeviceById(selectedId))).toBe(before);
    });

    it("uses the entry at a shared address that is known to be the answering machine, not the first one", async () => {
      const { save, store: devices } = await load();
      seedConnectedDevice(devices);
      addEntry(devices, "older", null);
      addEntry(devices, "current", "BBBBBB");

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, {});

      expect(outcome).toMatchObject({ status: "saved", deviceId: "current", switchRequired: true });
      expect(devices.getSavedDevicesSnapshot().devices).toHaveLength(3);
    });

    it("saves a new entry instead of picking one of several entries at an address that asks for a password", async () => {
      const { save, store: devices } = await load();
      seedConnectedDevice(devices);
      addEntry(devices, "first", "CCCCCC");
      addEntry(devices, "second", "BBBBBB");
      mocks.probe.mockResolvedValue(failed("auth", true));

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, {});

      expect(outcome).toMatchObject({ status: "needs-password", switchRequired: true });
      expect(["first", "second"]).not.toContain((outcome as { deviceId: string }).deviceId);
      expect(devices.getSavedDevicesSnapshot().devices).toHaveLength(4);
    });

    it("saves nothing when another device was selected while the address was being checked", async () => {
      const { save, store: devices } = await load();
      const selectedId = seedConnectedDevice(devices);
      addEntry(devices, "other", "BBBBBB");
      const before = JSON.stringify(devices.getSavedDeviceById(selectedId));
      mocks.probe.mockImplementation(async () => {
        devices.selectSavedDevice("other");
        return answered(SAME_MACHINE);
      });

      const outcome = await save.checkAndSaveHost("192.0.2.55", OLD.host, {});

      expect(outcome).toEqual({ status: "cancelled", host: "192.0.2.55" });
      expect(JSON.stringify(devices.getSavedDeviceById(selectedId))).toBe(before);
      expect(devices.getSavedDevicesSnapshot().devices).toHaveLength(2);
      expect(mocks.discoverConnection).not.toHaveBeenCalled();
    });

    it("ends the check when reading the saved password stalls, and lets the next check run", async () => {
      vi.useFakeTimers();
      const { save, store: devices } = await load();
      seedConnectedDevice(devices);
      const secure = await import("@/lib/secureStorage");
      vi.spyOn(secure, "getPasswordForDevice").mockImplementationOnce(() => new Promise(() => undefined));

      const stalled = save.checkAndSaveHost(OLD.host, OLD.host, {});
      await vi.advanceTimersByTimeAsync(6_500);
      const next = save.checkAndSaveHost("192.0.2.99", OLD.host, { asNewDevice: true });
      await vi.advanceTimersByTimeAsync(10);

      await expect(stalled).resolves.toEqual({ status: "no-answer", host: OLD.host });
      await expect(next).resolves.toMatchObject({ status: "saved" });
    });
  });

  describe("as a new device", () => {
    it("adds the address as another saved device and leaves the selected one and the connection alone", async () => {
      const { save, store, api } = await load();
      const id = seedConnectedDevice(store);
      const before = JSON.stringify(store.getSelectedSavedDevice());
      const runtimeBefore = api.getC64APIConfigSnapshot();

      const outcome = await save.checkAndSaveHost("192.0.2.99:8080", OLD.host, { asNewDevice: true });

      expect(outcome).toMatchObject({ status: "saved", host: "192.0.2.99:8080", switchRequired: true });
      const { deviceId } = outcome as { deviceId: string };
      expect(deviceId).not.toBe(id);
      expect(store.getSavedDeviceById(deviceId)).toMatchObject({
        host: "192.0.2.99",
        httpPort: 8080,
        lastKnownHostname: "c64u-bbbbbb",
        lastKnownUniqueId: "BBBBBB",
        lastKnownProduct: "C64U",
        hasPassword: false,
        lastSuccessfulConnectionAt: null,
      });
      expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe(id);
      expect(JSON.stringify(store.getSelectedSavedDevice())).toBe(before);
      expect(api.getC64APIConfigSnapshot()).toEqual(runtimeBefore);
      expect(mocks.discoverConnection).not.toHaveBeenCalled();
    });

    it("uses the saved device that already has the address instead of adding a second one", async () => {
      const { save, store } = await load();
      seedConnectedDevice(store);
      store.addSavedDevice({
        id: "other",
        name: "Attic",
        host: "192.0.2.99",
        httpPort: 80,
        ftpPort: 21,
        telnetPort: 23,
        lastKnownProduct: "C64U",
        lastKnownHostname: "c64u-bbbbbb",
        lastKnownUniqueId: "BBBBBB",
        hasPassword: false,
      });

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, { asNewDevice: true });

      expect(outcome).toEqual({ status: "saved", host: "192.0.2.99", deviceId: "other", switchRequired: true });
      expect(store.getSavedDevicesSnapshot().devices).toHaveLength(2);
    });

    it("saves a machine that now has the address of another saved machine as its own entry and leaves that entry as it was", async () => {
      const { save, store } = await load();
      seedConnectedDevice(store);
      store.addSavedDevice({
        id: "attic",
        name: "Attic",
        host: "192.0.2.99",
        httpPort: 80,
        ftpPort: 2121,
        telnetPort: 2323,
        lastKnownProduct: "C64U",
        lastKnownHostname: "c64u-cccccc",
        lastKnownUniqueId: "CCCCCC",
        hasPassword: true,
      });
      const atticBefore = JSON.stringify(store.getSavedDeviceById("attic"));

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, { asNewDevice: true });

      expect(outcome).toMatchObject({ status: "saved", host: "192.0.2.99", switchRequired: true });
      const { deviceId } = outcome as { deviceId: string };
      expect(deviceId).not.toBe("attic");
      expect(store.getSavedDeviceById(deviceId)).toMatchObject({ host: "192.0.2.99", lastKnownUniqueId: "BBBBBB" });
      expect(JSON.stringify(store.getSavedDeviceById("attic"))).toBe(atticBefore);
      expect(store.getSavedDevicesSnapshot().devices).toHaveLength(3);
    });

    it("uses the entry that already has the typed address when another entry stands for the same machine", async () => {
      const { save, store } = await load();
      seedConnectedDevice(store);
      const machine = {
        lastKnownProduct: "C64U",
        lastKnownHostname: "c64u-bbbbbb",
        lastKnownUniqueId: "BBBBBB",
      } as const;
      const draft = { name: "", httpPort: 80, ftpPort: 21, telnetPort: 23, hasPassword: false, ...machine };
      store.addSavedDevice({ ...draft, id: "ethernet", host: "192.0.2.30" });
      store.addSavedDevice({ ...draft, id: "wifi", host: "192.0.2.31" });

      const outcome = await save.checkAndSaveHost("192.0.2.31", OLD.host, { asNewDevice: true });

      expect(outcome).toEqual({ status: "saved", host: "192.0.2.31", deviceId: "wifi", switchRequired: true });
      expect(store.getSavedDeviceById("ethernet")?.host).toBe("192.0.2.30");
      expect(store.getSavedDeviceById("wifi")?.host).toBe("192.0.2.31");
    });

    it("moves the entry of the machine to the typed address when no entry has that address", async () => {
      const { save, store } = await load();
      seedConnectedDevice(store);
      const machine = {
        lastKnownProduct: "C64U",
        lastKnownHostname: "c64u-bbbbbb",
        lastKnownUniqueId: "BBBBBB",
      } as const;
      store.addSavedDevice({
        ...{ name: "", httpPort: 80, ftpPort: 21, telnetPort: 23, hasPassword: false, ...machine },
        id: "ethernet",
        host: "192.0.2.30",
      });

      const outcome = await save.checkAndSaveHost("192.0.2.31", OLD.host, { asNewDevice: true });

      expect(outcome).toMatchObject({ status: "saved", deviceId: "ethernet", switchRequired: true });
      expect(store.getSavedDeviceById("ethernet")?.host).toBe("192.0.2.31");
    });

    it("saves a C64 that asks for a password as a new device without identity", async () => {
      const { save, store } = await load();
      seedConnectedDevice(store);
      mocks.probe.mockResolvedValue(failed("auth", true));

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, { asNewDevice: true });

      expect(outcome).toMatchObject({ status: "needs-password", switchRequired: true });
      expect(store.getSavedDeviceById((outcome as { deviceId: string }).deviceId)).toMatchObject({
        host: "192.0.2.99",
        lastKnownUniqueId: null,
      });
    });

    it("changes nothing when no C64 answers", async () => {
      const { save, store } = await load();
      seedConnectedDevice(store);
      const before = snapshotOf(store);
      mocks.probe.mockResolvedValue(failed("timeout"));

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, { asNewDevice: true });

      expect(outcome.status).toBe("no-answer");
      expect(snapshotOf(store)).toBe(before);
    });

    it("replaces the untouched placeholder device instead of keeping it next to the new one", async () => {
      const { save, store } = await load();
      const placeholderId = store.getSelectedSavedDevice()!.id;

      const outcome = await save.checkAndSaveHost("192.0.2.99", "c64u", { asNewDevice: true, trigger: "manual" });

      expect(outcome).toMatchObject({ status: "saved", deviceId: placeholderId, switchRequired: false });
      expect(store.getSavedDevicesSnapshot().devices).toHaveLength(1);
      expect(store.getSavedDeviceById(placeholderId)?.host).toBe("192.0.2.99");
    });
  });

  describe("another machine answers in replace mode", () => {
    it("keeps the selected device that has connected before and saves the machine as another device", async () => {
      const { save, store, api } = await load();
      const id = seedConnectedDevice(store);
      const before = JSON.stringify(store.getSelectedSavedDevice());
      const runtimeBefore = api.getC64APIConfigSnapshot();

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, { dismissInterstitial: true });

      expect(outcome).toMatchObject({ status: "saved", host: "192.0.2.99", switchRequired: true });
      const { deviceId } = outcome as { deviceId: string };
      expect(deviceId).not.toBe(id);
      expect(store.getSavedDeviceById(deviceId)).toMatchObject({
        host: "192.0.2.99",
        lastKnownUniqueId: "BBBBBB",
        lastSuccessfulConnectionAt: null,
      });
      expect(JSON.stringify(store.getSavedDeviceById(id))).toBe(before);
      expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe(id);
      expect(api.getC64APIConfigSnapshot()).toEqual(runtimeBefore);
      expect(mocks.discoverConnection).not.toHaveBeenCalled();
      expect(mocks.declineDemoMode).not.toHaveBeenCalled();
    });

    it("replaces a selected device that never connected", async () => {
      const { save, store } = await load();
      const id = store.getSelectedSavedDevice()!.id;
      store.updateSavedDevice(id, { host: OLD.host });
      store.updateSavedDevice(id, { lastKnownHostname: OLD.hostname, lastKnownUniqueId: OLD.unique_id });

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, {});

      expect(outcome).toEqual({ status: "saved", host: "192.0.2.99", deviceId: id, switchRequired: false });
      expect(store.getSavedDevicesSnapshot().devices).toHaveLength(1);
      expect(store.getSavedDeviceById(id)).toMatchObject({ host: "192.0.2.99", lastKnownUniqueId: "BBBBBB" });
    });

    it("replaces a connected device whose identity was never recorded, because nothing shows it is another machine", async () => {
      const { save, store } = await load();
      const id = store.getSelectedSavedDevice()!.id;
      store.updateSavedDevice(id, { host: OLD.host });
      store.updateSavedDevice(id, { lastSuccessfulConnectionAt: CONNECTED_AT });

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, {});

      expect(outcome).toMatchObject({ deviceId: id, switchRequired: false });
      expect(store.getSavedDeviceById(id)?.host).toBe("192.0.2.99");
    });

    it("uses the saved device that already has the address of the other machine", async () => {
      const { save, store } = await load();
      seedConnectedDevice(store);
      store.addSavedDevice({
        id: "other",
        name: "Attic",
        host: "192.0.2.99",
        httpPort: 80,
        ftpPort: 21,
        telnetPort: 23,
        lastKnownProduct: "C64U",
        lastKnownHostname: "c64u-bbbbbb",
        lastKnownUniqueId: "BBBBBB",
        hasPassword: false,
      });

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, {});

      expect(outcome).toEqual({ status: "saved", host: "192.0.2.99", deviceId: "other", switchRequired: true });
      expect(store.getSavedDevicesSnapshot().devices).toHaveLength(2);
    });
  });

  describe("a typed address that asks for a password while the selected device has connected before", () => {
    it("keeps the selected device and saves the address as another device", async () => {
      const { save, store, api } = await load();
      const id = seedConnectedDevice(store);
      await (await import("@/lib/secureStorage")).setPasswordForDevice(id, "secret");
      const before = JSON.stringify(store.getSelectedSavedDevice());
      const runtimeBefore = api.getC64APIConfigSnapshot();
      mocks.probe.mockResolvedValue(failed("auth", true));

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, {});

      expect(outcome).toMatchObject({ status: "needs-password", host: "192.0.2.99", switchRequired: true });
      const { deviceId } = outcome as { deviceId: string };
      expect(deviceId).not.toBe(id);
      expect(store.getSavedDeviceById(deviceId)).toMatchObject({ host: "192.0.2.99", lastKnownUniqueId: null });
      expect(JSON.stringify(store.getSavedDeviceById(id))).toBe(before);
      expect(api.getC64APIConfigSnapshot()).toEqual(runtimeBefore);
      expect(mocks.discoverConnection).not.toHaveBeenCalled();
    });

    it("uses the saved entry that already has the address", async () => {
      const { save, store } = await load();
      seedConnectedDevice(store);
      store.addSavedDevice({
        id: "other",
        name: "Attic",
        host: "192.0.2.99",
        httpPort: 80,
        ftpPort: 21,
        telnetPort: 23,
        lastKnownProduct: "C64U",
        lastKnownHostname: "c64u-bbbbbb",
        lastKnownUniqueId: "BBBBBB",
        hasPassword: true,
      });
      mocks.probe.mockResolvedValue(failed("auth", true));

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, {});

      expect(outcome).toEqual({
        status: "needs-password",
        host: "192.0.2.99",
        deviceId: "other",
        switchRequired: true,
      });
      expect(store.getSavedDevicesSnapshot().devices).toHaveLength(2);
    });

    it("saves in place when the selected device itself is at the address and its password was rejected", async () => {
      const { save, store } = await load();
      const id = seedConnectedDevice(store);
      mocks.probe.mockResolvedValue(failed("auth", true));

      const outcome = await save.checkAndSaveHost(OLD.host, OLD.host, {});

      expect(outcome).toEqual({ status: "needs-password", host: OLD.host, deviceId: id, switchRequired: false });
      expect(store.getSavedDeviceById(id)).toMatchObject({ lastKnownUniqueId: OLD.unique_id });
    });
  });

  describe("a machine that is already saved under another address", () => {
    const seedAttic = (store: Awaited<ReturnType<typeof load>>["store"]) => {
      store.addSavedDevice({
        id: "attic",
        name: "Attic",
        host: "192.0.2.55",
        httpPort: 80,
        ftpPort: 21,
        telnetPort: 23,
        lastKnownProduct: "C64U",
        lastKnownHostname: "c64u-bbbbbb",
        lastKnownUniqueId: "BBBBBB",
        hasPassword: true,
      });
      store.updateSavedDevice("attic", { lastSuccessfulConnectionAt: CONNECTED_AT });
    };

    it.each([
      ["as a new device", { asNewDevice: true }],
      ["in replace mode, over a device that has connected before", {}],
    ])("moves that entry to the new address instead of adding a duplicate, %s", async (_name, options) => {
      const { save, store } = await load();
      seedConnectedDevice(store);
      seedAttic(store);

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, options);

      expect(outcome).toEqual({ status: "saved", host: "192.0.2.99", deviceId: "attic", switchRequired: true });
      expect(store.getSavedDevicesSnapshot().devices).toHaveLength(2);
      expect(store.getSavedDeviceById("attic")).toMatchObject({
        host: "192.0.2.99",
        hasPassword: true,
        lastKnownHostname: "c64u-bbbbbb",
        lastKnownUniqueId: "BBBBBB",
        lastSuccessfulConnectionAt: CONNECTED_AT,
      });
    });

    it("prefers the entry of the same machine over a different entry that has the typed address", async () => {
      const { save, store } = await load();
      seedConnectedDevice(store);
      seedAttic(store);
      store.addSavedDevice({
        id: "squatter",
        name: "Squatter",
        host: "192.0.2.99",
        httpPort: 80,
        ftpPort: 21,
        telnetPort: 23,
        lastKnownProduct: "C64U",
        lastKnownHostname: "c64u-cccccc",
        lastKnownUniqueId: "CCCCCC",
        hasPassword: false,
      });

      const outcome = await save.checkAndSaveHost("192.0.2.99", OLD.host, { asNewDevice: true });

      expect(outcome).toMatchObject({ deviceId: "attic", switchRequired: true });
    });
  });

  describe("without asking again", () => {
    it("saves an address that already answered without probing it", async () => {
      const { save, store } = await load();
      const id = seedConnectedDevice(store);

      const outcome = save.saveAnsweredHost("192.0.2.99:8080", SAME_MACHINE as never, { trigger: "settings" });

      expect(outcome).toEqual({ status: "saved", host: "192.0.2.99:8080", deviceId: id, switchRequired: false });
      expect(store.getSavedDeviceById(id)).toMatchObject({ host: "192.0.2.99", httpPort: 8080 });
      expect(mocks.probe).not.toHaveBeenCalled();
      expect(mocks.discoverConnection).toHaveBeenCalledWith("settings");
    });
  });

  describe("time and concurrency", () => {
    it("reports no answer, and changes nothing, when the probe does not finish in time", async () => {
      vi.useFakeTimers();
      const { save, store } = await load();
      seedConnectedDevice(store);
      const before = snapshotOf(store);
      mocks.probe.mockReturnValue(new Promise(() => undefined));

      const pending = save.checkAndSaveHost("192.0.2.99", OLD.host, {});
      await vi.advanceTimersByTimeAsync(6_000);

      await expect(pending).resolves.toEqual({ status: "no-answer", host: "192.0.2.99" });
      expect(snapshotOf(store)).toBe(before);
      expect(mocks.addLog).toHaveBeenCalledWith(
        "warn",
        expect.stringContaining("did not finish in time"),
        expect.objectContaining({ host: "192.0.2.99" }),
      );
    });

    it("runs two checks one after the other", async () => {
      const { save, store } = await load();
      seedConnectedDevice(store);
      let running = 0;
      let mostAtOnce = 0;
      mocks.probe.mockImplementation(async () => {
        running += 1;
        mostAtOnce = Math.max(mostAtOnce, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        return failed("timeout");
      });

      await Promise.all([
        save.checkAndSaveHost("192.0.2.97", OLD.host, {}),
        save.checkAndSaveHost("192.0.2.98", OLD.host, {}),
      ]);

      expect(mocks.probe).toHaveBeenCalledTimes(2);
      expect(mostAtOnce).toBe(1);
    });

    it("still runs the next check after one failed", async () => {
      const { save, store } = await load();
      seedConnectedDevice(store);
      mocks.probe.mockRejectedValueOnce(new Error("probe exploded"));

      const first = save.checkAndSaveHost("192.0.2.97", OLD.host, {});
      const second = save.checkAndSaveHost("192.0.2.98", OLD.host, {});

      await expect(first).rejects.toThrow("probe exploded");
      await expect(second).resolves.toMatchObject({ status: "saved" });
    });
  });
});
