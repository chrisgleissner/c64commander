/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  snapshot: {} as Record<string, unknown>,
  updateSavedDevice: vi.fn(),
}));
vi.mock("@/lib/savedDevices/store", () => ({
  getSavedDevicesSnapshot: () => store.snapshot,
  updateSavedDevice: store.updateSavedDevice,
}));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import { relocateSelectedDevice } from "@/lib/connection/relocateSavedDevice";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const candidate = (overrides: Partial<DeviceDiscoveryCandidate>): DeviceDiscoveryCandidate => ({
  id: "c",
  address: "192.168.1.150",
  host: null,
  httpPort: 80,
  source: [],
  product: "C64 Ultimate",
  firmwareVersion: "1.2.1",
  fpgaVersion: null,
  coreVersion: null,
  hostname: "c64u",
  uniqueId: "5D0464",
  requiresPassword: false,
  ...overrides,
});

const selectSaved = (overrides: Record<string, unknown> = {}) => {
  store.snapshot = {
    selectedDeviceId: "d1",
    devices: [
      {
        id: "d1",
        host: "192.168.1.146",
        httpPort: 80,
        lastKnownUniqueId: "5D0464",
        lastKnownHostname: "c64u",
        ...overrides,
      },
    ],
    verifiedByDeviceId: {},
  };
};

describe("relocateSelectedDevice", () => {
  beforeEach(() => store.updateSavedDevice.mockClear());

  it("moves the saved entry to the address where the same C64 now answers", async () => {
    selectSaved();
    const moved = await relocateSelectedDevice(async () => [
      candidate({ address: "192.168.1.97", uniqueId: "F13E69", hostname: "u2" }),
      candidate({}),
    ]);
    expect(moved).toBe(true);
    expect(store.updateSavedDevice).toHaveBeenCalledWith("d1", { host: "192.168.1.150", httpPort: 80 });
  });

  it("does not move the entry to a different machine, or when the C64 is still at its address", async () => {
    selectSaved();
    expect(await relocateSelectedDevice(async () => [candidate({ uniqueId: "OTHER1" })])).toBe(false);
    expect(await relocateSelectedDevice(async () => [candidate({ hostname: "c64u-two" })])).toBe(false);
    expect(await relocateSelectedDevice(async () => [candidate({ address: "192.168.1.146" })])).toBe(false);
    expect(store.updateSavedDevice).not.toHaveBeenCalled();
  });

  it("leaves a manually edited address alone when an earlier scan returns", async () => {
    selectSaved();
    const moved = await relocateSelectedDevice(async () => {
      selectSaved({ host: "192.168.1.199" });
      return [candidate({})];
    });

    expect(moved).toBe(false);
    expect(store.updateSavedDevice).not.toHaveBeenCalled();
  });

  it("does not search for a C64 whose identity it never learned", async () => {
    selectSaved({ lastKnownUniqueId: null });
    const discover = vi.fn(async () => [candidate({})]);
    expect(await relocateSelectedDevice(discover)).toBe(false);
    expect(discover).not.toHaveBeenCalled();
  });
});
