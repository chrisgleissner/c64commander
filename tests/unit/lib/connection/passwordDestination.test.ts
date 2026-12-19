/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const discovery = vi.hoisted(() => ({ candidates: [] as Array<Record<string, unknown>> }));
const secure = vi.hoisted(() => ({
  passwords: {} as Record<string, string>,
  onRead: null as (() => void) | null,
}));

vi.mock("@/lib/secureStorage", () => ({
  getPasswordForDevice: vi.fn(async (deviceId: string) => {
    secure.onRead?.();
    secure.onRead = null;
    return secure.passwords[deviceId] ?? null;
  }),
}));

vi.mock("@/lib/deviceDiscovery/discoveryManager", () => ({
  getDeviceDiscoveryState: () => ({ candidates: discovery.candidates }),
}));

const entry = (overrides: Record<string, unknown> = {}) => ({
  id: "selected",
  name: "Selected",
  host: "192.0.2.10",
  httpPort: 80,
  ftpPort: 21,
  telnetPort: 23,
  hasPassword: true,
  lastKnownProduct: "C64U",
  lastKnownHostname: "c64u-aaaaaa",
  lastKnownUniqueId: "AAAAAA",
  ...overrides,
});

const candidate = (overrides: Record<string, unknown> = {}) => ({
  address: "192.0.2.77",
  host: "192.0.2.77",
  httpPort: 80,
  hostname: "c64u-aaaaaa",
  uniqueId: "AAAAAA",
  ...overrides,
});

const load = async () => {
  vi.resetModules();
  localStorage.clear();
  const store = await import("@/lib/savedDevices/store");
  const destination = await import("@/lib/connection/passwordDestination");
  const selected = store.getSelectedSavedDevice()!;
  store.updateSavedDevice(selected.id, { host: "192.0.2.10", hasPassword: true });
  store.updateSavedDevice(selected.id, {
    lastKnownProduct: "C64U",
    lastKnownHostname: "c64u-aaaaaa",
    lastKnownUniqueId: "AAAAAA",
  });
  return { store, destination, selected: store.getSelectedSavedDevice()! };
};

describe("whether the password of a saved entry may go to an address", () => {
  beforeEach(() => {
    discovery.candidates = [];
  });

  it("allows the entry's own address", async () => {
    const { destination, selected } = await load();
    expect(destination.mayPasswordGoTo(selected, "192.0.2.10")).toBe(true);
  });

  it("allows another address where a search found the same machine", async () => {
    const { destination, selected } = await load();
    discovery.candidates = [candidate()];
    expect(destination.mayPasswordGoTo(selected, "192.0.2.77")).toBe(true);
  });

  it("refuses an address where a search found another machine, even by the entry's hostname", async () => {
    const { destination, selected } = await load();
    discovery.candidates = [candidate({ uniqueId: "BBBBBB", hostname: "c64u-bbbbbb", addresses: ["c64u-aaaaaa"] })];
    expect(destination.mayPasswordGoTo(selected, "c64u-aaaaaa")).toBe(false);
  });

  it("refuses the entry's own address when a search found another machine there", async () => {
    const { destination, selected } = await load();
    discovery.candidates = [candidate({ address: "192.0.2.10", host: "192.0.2.10", uniqueId: "BBBBBB" })];
    expect(destination.mayPasswordGoTo(selected, "192.0.2.10")).toBe(false);
  });

  it("refuses another port", async () => {
    const { destination, selected } = await load();
    expect(destination.mayPasswordGoTo(selected, "c64u-aaaaaa:8080")).toBe(false);
  });
});

describe("the saved password of the entry a found C64 belongs to", () => {
  beforeEach(() => {
    discovery.candidates = [];
    secure.passwords = {};
  });

  it("is returned when the found address is the entry's own address", async () => {
    const { destination, selected } = await load();
    secure.passwords[selected.id] = "secret";

    await expect(
      destination.readSavedPasswordFor({ alreadySavedDeviceId: selected.id, address: "192.0.2.10", httpPort: 80 }),
    ).resolves.toBe("secret");
  });

  it("is withheld from an address with no tie to the entry", async () => {
    const { destination, selected } = await load();
    secure.passwords[selected.id] = "secret";

    await expect(
      destination.readSavedPasswordFor({ alreadySavedDeviceId: selected.id, address: "192.0.2.99", httpPort: 80 }),
    ).resolves.toBeUndefined();
  });

  it("is withheld when the entry's address was edited while the password was being read", async () => {
    const { destination, store, selected } = await load();
    secure.passwords[selected.id] = "secret";
    secure.onRead = () => store.updateSavedDevice(selected.id, { host: "192.0.2.50" });

    await expect(
      destination.readSavedPasswordFor({ alreadySavedDeviceId: selected.id, address: "192.0.2.10", httpPort: 80 }),
    ).resolves.toBeUndefined();
  });
});
