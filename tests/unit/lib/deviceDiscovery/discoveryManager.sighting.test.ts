/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

vi.mock("@/lib/native/deviceDiscovery", () => ({
  DeviceDiscovery: { discover: vi.fn() },
}));

vi.mock("@/lib/logging", () => ({
  addLog: vi.fn(),
  buildErrorLogDetails: vi.fn((error: Error, details: Record<string, unknown> = {}) => ({ ...details, error })),
}));

const candidate = (overrides: Partial<DeviceDiscoveryCandidate> = {}): DeviceDiscoveryCandidate => ({
  id: "id:5d4e12",
  address: "192.0.2.50",
  host: null,
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  firmwareVersion: "1.1.0",
  fpgaVersion: "122",
  coreVersion: "1.49",
  hostname: "c64u-5d4e12",
  uniqueId: "5D4E12",
  requiresPassword: false,
  alreadySavedDeviceId: null,
  confidence: "verified",
  lastSeenAt: "2026-12-17T00:00:00.000Z",
  ...overrides,
});

const load = async () => {
  vi.resetModules();
  const store = await import("@/lib/savedDevices/store");
  const { persistDiscoveredDevice } = await import("@/lib/deviceDiscovery/discoveryManager");
  return { store, persistDiscoveredDevice };
};

const savedEntry = {
  id: "saved-1",
  name: "",
  host: "192.0.2.10",
  httpPort: 80,
  ftpPort: 21,
  telnetPort: 23,
  lastKnownProduct: "C64U" as const,
  lastKnownHostname: "c64u-5d4e12",
  lastKnownUniqueId: "5D4E12",
  hasPassword: false,
};

describe("saving a device that a search found", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("stores the address and identity of a new device without recording a connection or a verification", async () => {
    const { store, persistDiscoveredDevice } = await load();

    const persisted = persistDiscoveredDevice(candidate(), { select: false });

    const saved = store.getSavedDeviceById(persisted.deviceId);
    expect(saved).toMatchObject({ host: "192.0.2.50", lastKnownUniqueId: "5D4E12", lastKnownProduct: "C64U" });
    expect(saved?.lastSuccessfulConnectionAt).toBeNull();
    const snapshot = store.getSavedDevicesSnapshot();
    expect(snapshot.summaries[persisted.deviceId]).toBeUndefined();
    expect(snapshot.verifiedByDeviceId[persisted.deviceId]).toBeUndefined();
    expect(snapshot.runtimeStatuses[persisted.deviceId]).toBeUndefined();
  });

  it("keeps the identity of a never-connected device that is found at a new address, and does not record a connection", async () => {
    const { store, persistDiscoveredDevice } = await load();
    store.addSavedDevice(savedEntry);

    persistDiscoveredDevice(candidate({ address: "192.0.2.77", alreadySavedDeviceId: "saved-1" }), { select: false });

    const saved = store.getSavedDeviceById("saved-1");
    expect(saved).toMatchObject({
      host: "192.0.2.77",
      lastKnownProduct: "C64U",
      lastKnownHostname: "c64u-5d4e12",
      lastKnownUniqueId: "5D4E12",
      type: "C64U",
    });
    expect(saved?.lastSuccessfulConnectionAt).toBeNull();
  });

  it("keeps the time of the last real connection when a known device is found at a new address", async () => {
    const { store, persistDiscoveredDevice } = await load();
    store.addSavedDevice(savedEntry);
    store.updateSavedDevice("saved-1", { lastSuccessfulConnectionAt: "2026-12-01T10:00:00.000Z" });

    persistDiscoveredDevice(candidate({ address: "192.0.2.77", alreadySavedDeviceId: "saved-1" }), { select: false });

    expect(store.getSavedDeviceById("saved-1")).toMatchObject({
      host: "192.0.2.77",
      lastKnownUniqueId: "5D4E12",
      lastSuccessfulConnectionAt: "2026-12-01T10:00:00.000Z",
    });
  });

  it("does not overwrite a device type the user chose", async () => {
    const { store, persistDiscoveredDevice } = await load();
    store.addSavedDevice({ ...savedEntry, type: "My own type", typeSource: "USER" });

    persistDiscoveredDevice(candidate({ address: "192.0.2.77", alreadySavedDeviceId: "saved-1" }), { select: false });

    expect(store.getSavedDeviceById("saved-1")).toMatchObject({ type: "My own type", typeSource: "USER" });
  });

  describe("a password-protected C64 that reports no unique id, hostname or product", () => {
    const silent = { uniqueId: null, hostname: null, requiresPassword: true };

    it("keeps the stored identity when it is found at the address the entry already has", async () => {
      const { store, persistDiscoveredDevice } = await load();
      store.addSavedDevice({ ...savedEntry, hasPassword: true });

      persistDiscoveredDevice(candidate({ ...silent, address: "192.0.2.10" }), { select: false });

      expect(store.getSavedDeviceById("saved-1")).toMatchObject({
        host: "192.0.2.10",
        lastKnownHostname: "c64u-5d4e12",
        lastKnownUniqueId: "5D4E12",
        lastKnownProduct: "C64U",
      });
    });

    it("keeps the stored identity when the entry is matched by its saved device id at a new address", async () => {
      const { store, persistDiscoveredDevice } = await load();
      store.addSavedDevice({ ...savedEntry, hasPassword: true });

      persistDiscoveredDevice(candidate({ ...silent, address: "192.0.2.77", alreadySavedDeviceId: "saved-1" }), {
        select: false,
      });

      expect(store.getSavedDeviceById("saved-1")).toMatchObject({
        host: "192.0.2.77",
        lastKnownHostname: "c64u-5d4e12",
        lastKnownUniqueId: "5D4E12",
        lastKnownProduct: "C64U",
      });
    });

    it("keeps the stored product when the candidate reports none and the address is unchanged", async () => {
      const { store, persistDiscoveredDevice } = await load();
      store.addSavedDevice(savedEntry);

      persistDiscoveredDevice(candidate({ product: "", address: "192.0.2.10" }), { select: false });

      expect(store.getSavedDeviceById("saved-1")).toMatchObject({ lastKnownProduct: "C64U", type: "C64U" });
    });

    it("clears the stored unique id when the address changed and only a name matched the entry", async () => {
      const { store, persistDiscoveredDevice } = await load();
      store.addSavedDevice({ ...savedEntry, lastKnownHostname: "c64u-5d4e12" });

      persistDiscoveredDevice(
        candidate({ uniqueId: null, hostname: "c64u-5d4e12", requiresPassword: true, address: "192.0.2.77" }),
        { select: false },
      );

      expect(store.getSavedDeviceById("saved-1")).toMatchObject({
        host: "192.0.2.77",
        lastKnownHostname: "c64u-5d4e12",
        lastKnownUniqueId: null,
      });
    });
  });
});
