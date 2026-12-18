/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const snapshot = vi.hoisted(() => ({
  value: { devices: [] as Array<Record<string, unknown>>, verifiedByDeviceId: {} },
}));
vi.mock("@/lib/savedDevices/store", () => ({ getSavedDevicesSnapshot: () => snapshot.value }));
vi.mock("@/lib/logging", () => ({
  addLog: vi.fn(),
  buildErrorLogDetails: (error: Error) => ({ error: error.message }),
}));

import { machineIdentityKey } from "@/lib/savedDevices/machineIdentity";
import {
  clearMachineSwitchOffer,
  compareMachines,
  offerMachineSwitch,
  declineMachineSwitchOffer,
  dropPendingMachineSwitchOffer,
  getMachineSwitchOffer,
  pickFallbackDevice,
  dismissMachineSwitchOffer,
  publishPendingMachineSwitchOffer,
  publishPendingMachineSwitchOfferUnlessOthersFound,
  resetMachineSwitchOfferForTests,
  subscribeMachineSwitchOffer,
} from "@/lib/connection/machineSwitchOffer";

const keyOf = (uniqueId: string, hostname: string) => machineIdentityKey({ uniqueId, hostname });

const entry = (id: string, uniqueId: string | null, hostname: string | null = null) => ({
  device: { id },
  identity: { uniqueId, hostname },
});

describe("compareMachines", () => {
  it("names the same machine only when unique id and hostname both match", () => {
    expect(compareMachines({ uniqueId: "A1", hostname: "desk" }, { uniqueId: "a1", hostname: "Desk" })).toBe("same");
  });

  it("names a different machine when both unique ids are known and unequal", () => {
    expect(compareMachines({ uniqueId: "A1", hostname: "desk" }, { uniqueId: "B2", hostname: "attic" })).toBe(
      "different",
    );
  });

  it("names a different machine when the unique ids are equal and both hostnames are known and differ", () => {
    expect(compareMachines({ uniqueId: "A1", hostname: "desk" }, { uniqueId: "a1", hostname: "Attic" })).toBe(
      "different",
    );
  });

  it("does not mistake a hostname that differs only in case or spacing for a conflict", () => {
    expect(compareMachines({ uniqueId: "A1", hostname: "desk" }, { uniqueId: "A1", hostname: " Desk " })).toBe("same");
  });

  it.each([
    ["the answering device has no unique id", { uniqueId: "A1", hostname: "desk" }, { uniqueId: null }],
    ["neither has a unique id", {}, {}],
    [
      "the ids are equal and the answering machine has no hostname",
      { uniqueId: "A1", hostname: "desk" },
      { uniqueId: "A1", hostname: null },
    ],
    [
      "the ids are equal and the selected entry has no hostname",
      { uniqueId: "A1", hostname: null },
      { uniqueId: "A1", hostname: "attic" },
    ],
  ])("cannot tell when %s", (_name, selected, answered) => {
    expect(compareMachines(selected, answered)).toBe("unknown");
  });
});

describe("compareMachines for an entry that was never identified", () => {
  it("asks when the answering machine has a unique id, because the entry may be any machine", () => {
    expect(compareMachines({ uniqueId: null }, { uniqueId: "B2", hostname: "attic" })).toBe("unverified");
  });
});

describe("pickFallbackDevice", () => {
  beforeEach(() => {
    resetMachineSwitchOfferForTests();
    snapshot.value = {
      devices: [{ id: "selected", lastKnownUniqueId: "DESK01", lastKnownHostname: "desk" }],
      verifiedByDeviceId: {},
    };
  });

  it("takes the selected machine's other address before anything else", () => {
    const sameMachine = entry("other-address", "DESK01", "desk");

    expect(pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic"), sameMachine])).toBe(sameMachine);
    expect(publishPendingMachineSwitchOffer()).toBe(false);
  });

  it("takes a device of unknown identity as before, without asking", () => {
    const unknown = entry("legacy", null);

    expect(pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic"), unknown])).toBe(unknown);
    expect(publishPendingMachineSwitchOffer()).toBe(false);
  });

  it("holds back an identified device when the selected one has no recorded identity", () => {
    snapshot.value = { devices: [{ id: "selected" }], verifiedByDeviceId: {} };

    expect(pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")])).toBeNull();
    expect(publishPendingMachineSwitchOffer()).toBe(true);
  });

  it("asks about a machine that shares the selected machine's unique id, and Stay is remembered for it", () => {
    snapshot.value = {
      devices: [{ id: "selected", lastKnownUniqueId: "SHARED1", lastKnownHostname: "desk" }],
      verifiedByDeviceId: {},
    };

    expect(pickFallbackDevice("selected", [entry("attic", "SHARED1", "attic")])).toBeNull();
    expect(publishPendingMachineSwitchOffer()).toBe(true);
    expect(getMachineSwitchOffer()).toEqual({
      deviceId: "attic",
      fromDeviceId: "selected",
      machineKey: keyOf("SHARED1", "attic"),
    });
    declineMachineSwitchOffer();

    expect(pickFallbackDevice("selected", [entry("attic", "SHARED1", "attic")])).toBeNull();
    expect(publishPendingMachineSwitchOffer()).toBe(false);
  });

  it("still takes any answering device when no device is selected", () => {
    const attic = entry("attic", "ATTIC1", "attic");

    expect(pickFallbackDevice(null, [attic])).toBe(attic);
  });

  it("does not offer that machine again for that saved device after a restart", async () => {
    pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")]);
    publishPendingMachineSwitchOffer();
    declineMachineSwitchOffer();
    vi.resetModules();
    const restarted = await import("@/lib/connection/machineSwitchOffer");

    expect(restarted.pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")])).toBeNull();
    expect(restarted.publishPendingMachineSwitchOffer()).toBe(false);
  });

  it("offers the machine that was declined for one saved device when another saved device is selected", () => {
    snapshot.value = {
      devices: [
        { id: "selected", lastKnownUniqueId: "DESK01", lastKnownHostname: "desk" },
        { id: "second", lastKnownUniqueId: "DESK02", lastKnownHostname: "desk2" },
      ],
      verifiedByDeviceId: {},
    };
    pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")]);
    publishPendingMachineSwitchOffer();
    declineMachineSwitchOffer();

    pickFallbackDevice("second", [entry("attic", "ATTIC1", "attic")]);

    expect(publishPendingMachineSwitchOffer()).toBe(true);
    expect(getMachineSwitchOffer()).toMatchObject({ fromDeviceId: "second" });
  });

  it("holds back a device known to be different and publishes nothing until asked to", () => {
    expect(pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")])).toBeNull();
    expect(getMachineSwitchOffer()).toBeNull();

    expect(publishPendingMachineSwitchOffer()).toBe(true);
    expect(getMachineSwitchOffer()).toEqual({
      deviceId: "attic",
      fromDeviceId: "selected",
      machineKey: keyOf("ATTIC1", "attic"),
    });
    expect(publishPendingMachineSwitchOffer()).toBe(false);
  });

  it("forgets a held offer when asked, so an old sweep cannot be published later", () => {
    pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")]);
    dropPendingMachineSwitchOffer();

    expect(publishPendingMachineSwitchOffer()).toBe(false);
    expect(getMachineSwitchOffer()).toBeNull();
  });

  it("forgets an offer held back by an earlier pick when a later pick takes a machine instead", () => {
    pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")]);

    expect(pickFallbackDevice("selected", [entry("unknown-id", null, "other")])?.device.id).toBe("unknown-id");

    expect(publishPendingMachineSwitchOffer()).toBe(false);
    expect(getMachineSwitchOffer()).toBeNull();
  });

  it("does not offer that machine again once the user declined it", () => {
    pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")]);
    publishPendingMachineSwitchOffer();
    declineMachineSwitchOffer();

    expect(pickFallbackDevice("selected", [entry("attic-other-address", "attic1", "attic")])).toBeNull();
    expect(publishPendingMachineSwitchOffer()).toBe(false);
  });

  it("still offers another different machine after one was declined", () => {
    pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")]);
    publishPendingMachineSwitchOffer();
    declineMachineSwitchOffer();

    pickFallbackDevice("selected", [entry("cellar", "CELLAR1", "cellar")]);

    expect(publishPendingMachineSwitchOffer()).toBe(true);
  });

  it("withdraws a published offer when a sweep no longer finds a different machine answering", () => {
    pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")]);
    publishPendingMachineSwitchOffer();

    expect(pickFallbackDevice("selected", [])).toBeNull();

    expect(getMachineSwitchOffer()).toBeNull();
  });

  it("announces an offer once to a listener, not again for the same device", () => {
    const listener = vi.fn();
    subscribeMachineSwitchOffer(listener);

    pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")]);
    publishPendingMachineSwitchOffer();
    pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")]);
    publishPendingMachineSwitchOffer();
    clearMachineSwitchOffer();

    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("takes an answering device as before when none is selected", () => {
    const attic = entry("attic", "ATTIC1", "attic");

    expect(pickFallbackDevice(null, [attic])).toBe(attic);
  });
});

describe("offers, declines and dismissals name a machine by unique id and hostname together", () => {
  beforeEach(() => {
    resetMachineSwitchOfferForTests();
    localStorage.clear();
    snapshot.value = {
      devices: [{ id: "selected", lastKnownUniqueId: "DESK01", lastKnownHostname: "desk" }],
      verifiedByDeviceId: {},
    };
  });

  it("keeps offering a machine that shares the unique id of one the user turned down", () => {
    pickFallbackDevice("selected", [entry("attic", "SHARED1", "attic")]);
    publishPendingMachineSwitchOffer();
    declineMachineSwitchOffer();

    expect(pickFallbackDevice("selected", [entry("cellar", "SHARED1", "cellar")])).toBeNull();
    expect(publishPendingMachineSwitchOffer()).toBe(true);
    expect(getMachineSwitchOffer()).toMatchObject({ deviceId: "cellar", machineKey: keyOf("SHARED1", "cellar") });
  });

  it("keeps offering a machine that shares the unique id of one whose question was closed", () => {
    pickFallbackDevice("selected", [entry("attic", "SHARED1", "attic")]);
    publishPendingMachineSwitchOffer();
    dismissMachineSwitchOffer();

    expect(pickFallbackDevice("selected", [entry("cellar", "SHARED1", "cellar")])).toBeNull();
    expect(publishPendingMachineSwitchOffer()).toBe(true);
  });

  it("honors a decline stored by an earlier version as the unique id alone", () => {
    localStorage.setItem("c64u_machine_switch_declined_by_device", JSON.stringify({ selected: ["attic1"] }));

    expect(pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")])).toBeNull();
    expect(publishPendingMachineSwitchOffer()).toBe(false);
  });

  it("ignores a stored decline of the unique id alone when another saved device also has that id", () => {
    snapshot.value = {
      devices: [
        { id: "selected", lastKnownUniqueId: "DESK01", lastKnownHostname: "desk" },
        { id: "attic", lastKnownUniqueId: "ATTIC1", lastKnownHostname: "attic" },
        { id: "cellar", lastKnownUniqueId: "ATTIC1", lastKnownHostname: "cellar" },
      ],
      verifiedByDeviceId: {},
    };
    localStorage.setItem("c64u_machine_switch_declined_by_device", JSON.stringify({ selected: ["attic1"] }));

    expect(pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")])).toBeNull();
    expect(publishPendingMachineSwitchOffer()).toBe(true);
  });
});

describe("a machine the user closed the question about does not hide the others", () => {
  beforeEach(() => {
    resetMachineSwitchOfferForTests();
    localStorage.clear();
    snapshot.value = {
      devices: [{ id: "selected", lastKnownUniqueId: "DESK01", lastKnownHostname: "desk" }],
      verifiedByDeviceId: {},
    };
  });

  it("offers the next machine when the first answering one was closed", () => {
    const answers = [entry("attic", "ATTIC1", "attic"), entry("cellar", "CELLAR1", "cellar")];
    pickFallbackDevice("selected", answers);
    publishPendingMachineSwitchOffer();
    dismissMachineSwitchOffer();

    expect(pickFallbackDevice("selected", answers)).toBeNull();

    expect(publishPendingMachineSwitchOffer()).toBe(true);
    expect(getMachineSwitchOffer()).toMatchObject({ deviceId: "cellar" });
  });

  it("reports that nothing was asked when the question for a closed machine is raised again", () => {
    const question = { deviceId: "attic", fromDeviceId: "selected", machineKey: keyOf("ATTIC1", "attic") };
    expect(offerMachineSwitch(question)).toBe(true);
    dismissMachineSwitchOffer();

    expect(offerMachineSwitch(question)).toBe(false);
    expect(getMachineSwitchOffer()).toBeNull();
  });

  it("reports no question when the only answering machine was closed", () => {
    pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")]);
    publishPendingMachineSwitchOffer();
    dismissMachineSwitchOffer();

    pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")]);

    expect(publishPendingMachineSwitchOffer()).toBe(false);
    expect(getMachineSwitchOffer()).toBeNull();
  });
});

describe("the search results held against the selected and the held-back machine", () => {
  const selectedEntry = {
    id: "selected",
    host: "198.51.100.20",
    httpPort: 80,
    lastKnownUniqueId: "DESK01",
    lastKnownHostname: "desk",
  };
  const candidate = (address: string, httpPort: number, uniqueId: string, hostname: string) => ({
    address,
    httpPort,
    source: ["lan-scan" as const],
    uniqueId,
    hostname,
  });

  beforeEach(() => {
    resetMachineSwitchOfferForTests();
    localStorage.clear();
    snapshot.value = {
      selectedDeviceId: "selected",
      devices: [
        selectedEntry,
        { id: "attic", host: "203.0.113.40", httpPort: 80, lastKnownUniqueId: "ATTIC1", lastKnownHostname: "attic" },
      ],
      verifiedByDeviceId: {},
    } as unknown as typeof snapshot.value;
    pickFallbackDevice("selected", [entry("attic", "ATTIC1", "attic")]);
  });

  it("asks when the only candidate is the held-back machine", () => {
    const outcome = publishPendingMachineSwitchOfferUnlessOthersFound([
      candidate("203.0.113.40", 80, "ATTIC1", "attic"),
    ]);

    expect(outcome).toBe("asked");
  });

  it("still asks when the selected machine is among the candidates but was not connected to", () => {
    const outcome = publishPendingMachineSwitchOfferUnlessOthersFound([
      candidate("203.0.113.40", 80, "ATTIC1", "attic"),
      candidate("198.51.100.99", 80, "DESK01", "desk"),
    ]);

    expect(outcome).toBe("asked");
    expect(getMachineSwitchOffer()?.deviceId).toBe("attic");
  });

  it("reports other machines even when the selected machine is among the candidates", () => {
    const outcome = publishPendingMachineSwitchOfferUnlessOthersFound([
      candidate("203.0.113.40", 80, "ATTIC1", "attic"),
      candidate("198.51.100.99", 80, "DESK01", "desk"),
      candidate("203.0.113.77", 80, "CELLAR1", "cellar"),
    ]);

    expect(outcome).toBe("others-found");
    expect(getMachineSwitchOffer()).toBeNull();
  });

  it("drops the offer and reports other machines when a C64 nobody asked about answers as well", () => {
    const outcome = publishPendingMachineSwitchOfferUnlessOthersFound([
      candidate("203.0.113.40", 80, "ATTIC1", "attic"),
      candidate("203.0.113.77", 80, "CELLAR1", "cellar"),
    ]);

    expect(outcome).toBe("others-found");
    expect(getMachineSwitchOffer()).toBeNull();
    expect(publishPendingMachineSwitchOffer()).toBe(false);
  });

  it("does not take another C64 at the selected address and a different port for the selected machine", () => {
    const outcome = publishPendingMachineSwitchOfferUnlessOthersFound([
      candidate("198.51.100.20", 8080, "ATTIC1", "attic"),
    ]);

    expect(outcome).toBe("asked");
  });

  it("does not take a machine known to be different at the selected address for the selected machine", () => {
    const outcome = publishPendingMachineSwitchOfferUnlessOthersFound([
      candidate("198.51.100.20", 80, "ATTIC1", "attic"),
    ]);

    expect(outcome).toBe("asked");
  });
});
