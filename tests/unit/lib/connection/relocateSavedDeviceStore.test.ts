/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import { relocateSelectedDevice } from "@/lib/connection/relocateSavedDevice";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";
import { savedEntryMachineIdentity } from "@/lib/savedDevices/machineIdentity";
import {
  addSavedDevice,
  getSavedDevicesSnapshot,
  resetSavedDevicesCacheForTests,
  selectSavedDevice,
} from "@/lib/savedDevices/store";

const at = (address: string): DeviceDiscoveryCandidate => ({
  id: address,
  address,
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
});

describe("relocateSelectedDevice with the real saved devices store", () => {
  beforeEach(() => {
    localStorage.clear();
    resetSavedDevicesCacheForTests();
    addSavedDevice({
      id: "d1",
      name: "",
      host: "192.168.1.146",
      httpPort: 80,
      lastKnownUniqueId: "5D0464",
      lastKnownHostname: "c64u",
    } as never);
    selectSavedDevice("d1");
  });

  it("keeps the machine's identity after moving, so a second move still finds it", async () => {
    expect(await relocateSelectedDevice(async () => [at("192.168.1.150")])).toBe(true);
    expect(savedEntryMachineIdentity(getSavedDevicesSnapshot(), "d1")).toEqual({
      uniqueId: "5D0464",
      hostname: "c64u",
    });

    expect(await relocateSelectedDevice(async () => [at("192.168.1.160")])).toBe(true);
    expect(getSavedDevicesSnapshot().devices.find((device) => device.id === "d1")?.host).toBe("192.168.1.160");
  });
});
