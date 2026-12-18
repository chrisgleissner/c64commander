/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging", () => ({ addLog: vi.fn(), buildErrorLogDetails: () => ({}) }));

import {
  declineMachineSwitchOffer,
  publishPendingMachineSwitchOffer,
  pickFallbackDevice,
  resetMachineSwitchOfferForTests,
} from "@/lib/connection/machineSwitchOffer";
import { relocateSelectedDevice } from "@/lib/connection/relocateSavedDevice";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";
import {
  addSavedDevice,
  completeSavedDeviceVerification,
  resetSavedDevicesCacheForTests,
  selectSavedDevice,
  updateSavedDevice,
  updateSelectedSavedDeviceConnection,
} from "@/lib/savedDevices/store";

const attic = { device: { id: "attic" }, identity: { uniqueId: "ATTIC1", hostname: "attic" } };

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
  hostname: "desk",
  uniqueId: "DESK01",
  requiresPassword: false,
});

const answeredStay = () => {
  expect(pickFallbackDevice("d1", [attic])).toBeNull();
  expect(publishPendingMachineSwitchOffer()).toBe(true);
  declineMachineSwitchOffer();
};

const isAskedAbout = () => {
  pickFallbackDevice("d1", [attic]);
  return publishPendingMachineSwitchOffer();
};

describe("an answer to the machine switch question, with the real saved devices store", () => {
  beforeEach(() => {
    localStorage.clear();
    resetSavedDevicesCacheForTests();
    resetMachineSwitchOfferForTests();
    addSavedDevice({
      id: "d1",
      name: "Desk",
      host: "192.168.1.146",
      httpPort: 80,
      lastKnownUniqueId: "DESK01",
      lastKnownHostname: "desk",
    } as never);
    addSavedDevice({
      id: "attic",
      name: "Attic",
      host: "192.168.1.147",
      httpPort: 80,
      lastKnownUniqueId: "ATTIC1",
      lastKnownHostname: "attic",
    } as never);
    selectSavedDevice("d1");
    answeredStay();
  });

  it("still applies after the same C64 was found at a new address by relocation", async () => {
    expect(await relocateSelectedDevice(async () => [at("192.168.1.150")])).toBe(true);

    expect(isAskedAbout()).toBe(false);
  });

  it("still applies after the address was typed again and the same C64 answered", () => {
    updateSelectedSavedDeviceConnection({ deviceHost: "192.168.1.151", passwordPresent: false });
    completeSavedDeviceVerification("d1", { product: "C64 Ultimate", hostname: "desk", unique_id: "DESK01" });

    expect(isAskedAbout()).toBe(false);
  });

  it("still applies after the user renamed the saved device", () => {
    updateSavedDevice("d1", { name: "Living room" });

    expect(isAskedAbout()).toBe(false);
  });

  it("asks again once the entry was edited to another C64 and that C64 has answered", () => {
    updateSavedDevice("d1", { host: "192.168.1.152" });
    completeSavedDeviceVerification("d1", { product: "C64 Ultimate", hostname: "cellar", unique_id: "CELLAR1" });

    expect(isAskedAbout()).toBe(true);
  });

  it("asks rather than hides the offer while the identity after the edit is not known yet", () => {
    updateSavedDevice("d1", { host: "192.168.1.152" });

    expect(isAskedAbout()).toBe(true);
  });
});
