/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const mocks = vi.hoisted(() => ({ pinnedByUser: false }));

vi.mock("@/lib/connection/connectionManager", () => ({
  isDemoModePinnedByUser: () => mocks.pinnedByUser,
  pinDemoModeByUserChoice: vi.fn(),
}));

const candidate = (overrides: Partial<DeviceDiscoveryCandidate> = {}): DeviceDiscoveryCandidate =>
  ({
    id: "id:AAAAAA",
    address: "192.0.2.10",
    httpPort: 80,
    source: ["lan-scan"],
    product: "C64 Ultimate",
    hostname: "c64u-aaaaaa",
    uniqueId: "AAAAAA",
    requiresPassword: false,
    ...overrides,
  }) as DeviceDiscoveryCandidate;

const draft = {
  name: "Desk",
  httpPort: 80,
  ftpPort: 21,
  telnetPort: 23,
  hasPassword: false,
  lastKnownProduct: "C64U",
};

describe("connecting to the only C64 that was found", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    mocks.pinnedByUser = false;
  });

  const load = async () => ({
    auto: await import("@/lib/connection/autoConnectSingle"),
    store: await import("@/lib/savedDevices/store"),
    appMode: await import("@/lib/appMode/appModeStore"),
  });

  describe("which search results it takes", () => {
    it("takes exactly one C64 that needs no password, for somebody who never connected", async () => {
      const { auto } = await load();
      const only = candidate();

      expect(auto.soleCandidateToAutoConnect([only], "complete")).toBe(only);
    });

    it.each(["idle", "scanning", "error"] as const)(
      "takes nothing while the search is in the %s phase, because a second C64 may still answer",
      async (phase) => {
        const { auto } = await load();

        expect(auto.soleCandidateToAutoConnect([candidate()], phase)).toBeNull();
      },
    );

    it("still holds the found C64 back from other screens while the search runs", async () => {
      const { auto } = await load();

      expect(auto.isAutoConnectPending([candidate()], "OFFLINE_NO_DEMO", "scanning")).toBe(true);
    });

    it.each([
      ["no C64 was found", []],
      ["two C64s were found", [candidate(), candidate({ id: "id:BBBBBB", uniqueId: "BBBBBB", address: "192.0.2.11" })]],
      ["the C64 needs a password", [candidate({ requiresPassword: true })]],
    ])("takes nothing when %s", async (_name, found) => {
      const { auto } = await load();

      expect(auto.soleCandidateToAutoConnect(found, "complete")).toBeNull();
    });

    it("takes nothing once the user has connected to a C64 before", async () => {
      const { auto, store } = await load();
      store.addSavedDevice({ ...draft, id: "known", host: "192.0.2.50" });
      store.updateSavedDevice("known", { lastSuccessfulConnectionAt: "2026-12-01T10:00:00Z" });

      expect(auto.soleCandidateToAutoConnect([candidate()], "complete")).toBeNull();
    });

    it("takes nothing when the user chose Demo Mode on purpose", async () => {
      const { auto } = await load();
      mocks.pinnedByUser = true;

      expect(auto.soleCandidateToAutoConnect([candidate()], "complete")).toBeNull();
    });

    it.each(["demo", "sid-player"] as const)("takes nothing when the start-up mode is %s", async (mode) => {
      const { auto, appMode } = await load();
      appMode.saveStartupModeByUser(mode);

      expect(auto.soleCandidateToAutoConnect([candidate()], "complete")).toBeNull();
    });

    it("takes nothing for a C64 the user declined earlier in this session, and still takes another one", async () => {
      const { auto } = await load();
      const declined = candidate();
      auto.beginAutoConnect(declined);
      auto.takeBackAutoConnected();

      expect(auto.soleCandidateToAutoConnect([declined], "complete")).toBeNull();
      const another = candidate({ id: "id:BBBBBB", uniqueId: "BBBBBB", address: "192.0.2.11" });
      expect(auto.soleCandidateToAutoConnect([another], "complete")).toBe(another);
    });
  });

  describe("when screens that would ask about the C64 keep quiet", () => {
    it.each(["UNKNOWN", "DISCOVERING", "OFFLINE_NO_DEMO"] as const)(
      "is pending while the connection is %s",
      async (state) => {
        const { auto } = await load();

        expect(auto.isAutoConnectPending([candidate()], state, "complete")).toBe(true);
      },
    );

    it.each(["REAL_CONNECTED", "DEMO_ACTIVE"] as const)("is not pending while the connection is %s", async (state) => {
      const { auto } = await load();

      expect(auto.isAutoConnectPending([candidate()], state, "complete")).toBe(false);
    });

    it("is not pending when two C64s were found", async () => {
      const { auto } = await load();

      expect(
        auto.isAutoConnectPending(
          [candidate(), candidate({ id: "id:B", uniqueId: "B" })],
          "OFFLINE_NO_DEMO",
          "complete",
        ),
      ).toBe(false);
    });

    it.each(["idle", "error"] as const)(
      "is not pending in the %s phase, because nothing will connect",
      async (phase) => {
        const { auto } = await load();

        expect(auto.isAutoConnectPending([candidate()], "OFFLINE_NO_DEMO", phase)).toBe(false);
      },
    );
  });

  describe("taking the C64 back", () => {
    it("removes the entry that was added, selects the earlier device again and leaves no entry behind on a fresh install", async () => {
      const { auto, store } = await load();
      const before = auto.captureSavedDevices();
      auto.beginAutoConnect(candidate());
      store.addSavedDevice({ ...draft, id: "found", host: "192.0.2.10" });
      auto.recordAutoConnectAttempt("found");
      store.updateSavedDevice("found", { lastSuccessfulConnectionAt: "2026-12-17T10:00:00Z" });
      store.selectSavedDevice("found");

      auto.takeBackAutoConnected();

      const after = store.getSavedDevicesSnapshot();
      expect(after.devices.map((device) => device.id)).toEqual(before.devices.map((device) => device.id));
      expect(after.selectedDeviceId).toBe(before.selectedDeviceId);
      expect(after.devices.some((device) => Boolean(device.lastSuccessfulConnectionAt))).toBe(false);
      expect(auto.getAutoConnect().phase).toBe("idle");
    });

    it("gives a changed entry its earlier values back, including the address it had", async () => {
      const { auto, store } = await load();
      store.addSavedDevice({ ...draft, id: "mine", host: "192.0.2.50" });
      store.selectSavedDevice("mine");
      const before = auto.captureSavedDevices();
      auto.beginAutoConnect(candidate());
      store.updateSavedDevice("mine", { host: "192.0.2.10", lastKnownUniqueId: "AAAAAA" });
      auto.recordAutoConnectAttempt("mine");

      auto.takeBackAutoConnected();

      const after = store.getSavedDevicesSnapshot();
      expect(after.devices.map((device) => device.id)).toEqual(before.devices.map((device) => device.id));
      expect(after.selectedDeviceId).toBe("mine");
      expect(after.devices.find((device) => device.id === "mine")).toMatchObject({ host: "192.0.2.50" });
      expect(after.devices.find((device) => device.id === "mine")?.lastKnownUniqueId ?? null).toBeNull();
    });
  });

  describe("taking the C64 back while other saved-device changes were made", () => {
    it("keeps an entry another action added after the connection began, and removes only the one the connection added", async () => {
      const { auto, store } = await load();
      auto.beginAutoConnect(candidate());
      store.addSavedDevice({ ...draft, id: "found", host: "192.0.2.10" });
      auto.recordAutoConnectAttempt("found");
      store.selectSavedDevice("found");
      store.addSavedDevice({ ...draft, id: "typed", name: "Attic", host: "192.0.2.77" });

      auto.takeBackAutoConnected();

      const ids = store.getSavedDevicesSnapshot().devices.map((device) => device.id);
      expect(ids).toContain("typed");
      expect(ids).not.toContain("found");
    });

    it("does not select the earlier device again when the user selected another one since", async () => {
      const { auto, store } = await load();
      const earlierId = store.getSavedDevicesSnapshot().selectedDeviceId;
      auto.beginAutoConnect(candidate());
      store.addSavedDevice({ ...draft, id: "found", host: "192.0.2.10" });
      auto.recordAutoConnectAttempt("found");
      store.selectSavedDevice("found");
      store.addSavedDevice({ ...draft, id: "typed", name: "Attic", host: "192.0.2.77" });
      store.selectSavedDevice("typed");

      auto.takeBackAutoConnected();

      expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe("typed");
      expect(store.getSavedDevicesSnapshot().selectedDeviceId).not.toBe(earlierId);
    });

    it("leaves other entries alone that changed since the connection began", async () => {
      const { auto, store } = await load();
      store.addSavedDevice({ ...draft, id: "mine", name: "Desk", host: "192.0.2.50" });
      const before = auto.captureSavedDevices();
      auto.beginAutoConnect(candidate());
      store.addSavedDevice({ ...draft, id: "found", host: "192.0.2.10" });
      auto.recordAutoConnectAttempt("found");
      store.updateSavedDevice("mine", { name: "Renamed", nameSource: "USER" });

      auto.takeBackAutoConnected();

      expect(store.getSavedDeviceById("mine")?.name).toBe("Renamed");
      expect(before.devices.find((device) => device.id === "mine")?.name).toBe("Desk");
    });

    it("changes nothing when the connection never wrote an entry", async () => {
      const { auto, store } = await load();
      auto.beginAutoConnect(candidate());
      store.addSavedDevice({ ...draft, id: "typed", name: "Attic", host: "192.0.2.77" });

      auto.takeBackAutoConnected();

      expect(store.getSavedDeviceById("typed")).not.toBeNull();
    });
  });

  describe("taking back an entry that the connection verified", () => {
    it("keeps the entry's firmware, verification summary and identity, and does not recreate the entry", async () => {
      const { auto, store } = await load();
      store.addSavedDevice({ ...draft, id: "mine", host: "192.0.2.50" });
      store.selectSavedDevice("mine");
      store.completeSavedDeviceVerification(
        "mine",
        { product: "C64 Ultimate", hostname: "c64u-mine", unique_id: "MINE01", firmware_version: "1.1.0" },
        "192.0.2.50",
      );
      const before = auto.captureSavedDevices();
      auto.beginAutoConnect(candidate());
      store.updateSavedDevice("mine", { host: "192.0.2.10" });
      auto.recordAutoConnectAttempt("mine");
      store.completeSavedDeviceVerification(
        "mine",
        { product: "C64 Ultimate", hostname: "c64u-aaaaaa", unique_id: "AAAAAA", firmware_version: "1.2.0" },
        "192.0.2.10",
      );

      auto.takeBackAutoConnected();

      const after = store.getSavedDevicesSnapshot();
      expect(after.devices.find((device) => device.id === "mine")).toEqual(
        before.devices.find((device) => device.id === "mine"),
      );
      expect(after.devices.find((device) => device.id === "mine")).toMatchObject({
        host: "192.0.2.50",
        lastKnownFirmware: "1.1.0",
        lastKnownUniqueId: "MINE01",
      });
      expect(after.summaries.mine).toEqual(before.summaries.mine);
      expect(after.summaries.mine).toMatchObject({ lastVerifiedFirmware: "1.1.0", lastVerifiedUniqueId: "MINE01" });
    });

    it("gives the entry the verification data it had, so its machine identity is the earlier one", async () => {
      const { auto, store } = await load();
      const { savedEntryMachineIdentity } = await import("@/lib/savedDevices/machineIdentity");
      store.addSavedDevice({ ...draft, id: "mine", host: "192.0.2.10" });
      store.selectSavedDevice("mine");
      store.completeSavedDeviceVerification(
        "mine",
        { product: "C64 Ultimate", hostname: "c64u-mine", unique_id: "MINE01", firmware_version: "1.1.0" },
        "192.0.2.10",
      );
      auto.beginAutoConnect(candidate());
      auto.recordAutoConnectAttempt("mine");
      store.completeSavedDeviceVerification(
        "mine",
        { product: "C64 Ultimate", hostname: "c64u-aaaaaa", unique_id: "AAAAAA", firmware_version: "1.2.0" },
        "192.0.2.10",
      );
      expect(savedEntryMachineIdentity(store.getSavedDevicesSnapshot(), "mine").uniqueId).toBe("AAAAAA");

      auto.takeBackAutoConnected();

      const after = store.getSavedDevicesSnapshot();
      expect(savedEntryMachineIdentity(after, "mine")).toEqual({ uniqueId: "MINE01", hostname: "c64u-mine" });
      expect(after.verifiedByDeviceId.mine).toMatchObject({ uniqueId: "MINE01" });
    });

    it("leaves no verification data behind for an entry the connection added and verified", async () => {
      const { auto, store } = await load();
      auto.beginAutoConnect(candidate());
      store.addSavedDevice({ ...draft, id: "found", host: "192.0.2.10" });
      auto.recordAutoConnectAttempt("found");
      store.selectSavedDevice("found");
      store.completeSavedDeviceVerification(
        "found",
        { product: "C64 Ultimate", hostname: "c64u-aaaaaa", unique_id: "AAAAAA", firmware_version: "1.2.0" },
        "192.0.2.10",
      );

      auto.takeBackAutoConnected();

      const after = store.getSavedDevicesSnapshot();
      expect(after.verifiedByDeviceId.found ?? null).toBeNull();
      expect(after.runtimeStatuses.found ?? null).toBeNull();
    });
  });

  describe("whether taking the C64 back owned the connection", () => {
    it("reports that the earlier device is selected again when the attempt's entry was the selected one", async () => {
      const { auto, store } = await load();
      auto.beginAutoConnect(candidate());
      store.addSavedDevice({ ...draft, id: "found", host: "192.0.2.10" });
      auto.recordAutoConnectAttempt("found");
      store.selectSavedDevice("found");

      expect(auto.takeBackAutoConnected()).toBe(true);
    });

    it("reports that it did not own the connection when the user selected another device since", async () => {
      const { auto, store } = await load();
      auto.beginAutoConnect(candidate());
      store.addSavedDevice({ ...draft, id: "found", host: "192.0.2.10" });
      auto.recordAutoConnectAttempt("found");
      store.selectSavedDevice("found");
      store.addSavedDevice({ ...draft, id: "typed", name: "Attic", host: "192.0.2.77" });
      store.selectSavedDevice("typed");

      expect(auto.takeBackAutoConnected()).toBe(false);
      expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe("typed");
    });

    it("keeps an entry whose address was changed by the user after the connection wrote it", async () => {
      const { auto, store } = await load();
      auto.beginAutoConnect(candidate());
      store.addSavedDevice({ ...draft, id: "found", host: "192.0.2.10" });
      auto.recordAutoConnectAttempt("found");
      store.selectSavedDevice("found");
      store.updateSavedDevice("found", { host: "192.0.2.99" });

      expect(auto.takeBackAutoConnected()).toBe(false);

      expect(store.getSavedDeviceById("found")).toMatchObject({ host: "192.0.2.99" });
      expect(store.getSavedDevicesSnapshot().selectedDeviceId).toBe("found");
    });

    it("keeps no decline when the screen that started the connection was left", async () => {
      const { auto, store } = await load();
      const found = candidate();
      auto.beginAutoConnect(found);
      store.addSavedDevice({ ...draft, id: "found", host: "192.0.2.10" });
      auto.recordAutoConnectAttempt("found");
      store.selectSavedDevice("found");

      expect(auto.abandonAutoConnect()).toBe(true);

      expect(auto.getAutoConnect().phase).toBe("idle");
      expect(store.getSavedDeviceById("found")).toBeNull();
      expect(auto.soleCandidateToAutoConnect([found], "complete")).toBe(found);
    });
  });

  describe("the confirmation", () => {
    it("moves from connecting to confirming to idle, and keeping the C64 declines nothing", async () => {
      const { auto } = await load();
      const found = candidate();

      expect(auto.beginAutoConnect(found)).toBe(true);
      expect(auto.getAutoConnect()).toMatchObject({ phase: "connecting", candidate: found });
      auto.markAutoConnected();
      expect(auto.getAutoConnect().phase).toBe("confirming");
      auto.keepAutoConnected();

      expect(auto.getAutoConnect().phase).toBe("idle");
      expect(auto.soleCandidateToAutoConnect([found], "complete")).toBe(found);
    });

    it("starts only one connection at a time", async () => {
      const { auto } = await load();

      expect(auto.beginAutoConnect(candidate())).toBe(true);
      expect(auto.beginAutoConnect(candidate({ id: "id:B", uniqueId: "B" }))).toBe(false);
    });

    it("tells its listeners about every change", async () => {
      const { auto } = await load();
      const listener = vi.fn();
      const unsubscribe = auto.subscribeAutoConnect(listener);

      auto.beginAutoConnect(candidate());
      auto.markAutoConnected();
      auto.keepAutoConnected();
      unsubscribe();
      auto.beginAutoConnect(candidate());

      expect(listener).toHaveBeenCalledTimes(3);
    });
  });
});

describe("isAutomaticResultFresh", () => {
  const completedAgo = (ms: number, nowMs: number) => new Date(nowMs - ms).toISOString();
  const NOW = 1_800_000_000_000;

  it.each(["startup", "resume"])("accepts a %s search that ended a moment ago", async (trigger) => {
    const auto = await import("@/lib/connection/autoConnectSingle");
    expect(
      auto.isAutomaticResultFresh({ trigger, phase: "complete", completedAt: completedAgo(5_000, NOW) }, NOW),
    ).toBe(true);
  });

  it("accepts a search that is still running", async () => {
    const auto = await import("@/lib/connection/autoConnectSingle");
    expect(auto.isAutomaticResultFresh({ trigger: "startup", phase: "scanning", completedAt: null }, NOW)).toBe(true);
  });

  it.each(["settings", "manual", "background", null])("refuses a search started by %s", async (trigger) => {
    const auto = await import("@/lib/connection/autoConnectSingle");
    expect(
      auto.isAutomaticResultFresh(
        { trigger: trigger as never, phase: "complete", completedAt: completedAgo(1_000, NOW) },
        NOW,
      ),
    ).toBe(false);
  });

  it("refuses a result that ended more than a minute ago, and one without an end time", async () => {
    const auto = await import("@/lib/connection/autoConnectSingle");
    const old = completedAgo(auto.AUTO_CONNECT_RESULT_MAX_AGE_MS + 1, NOW);
    expect(auto.isAutomaticResultFresh({ trigger: "startup", phase: "complete", completedAt: old }, NOW)).toBe(false);
    expect(auto.isAutomaticResultFresh({ trigger: "startup", phase: "complete", completedAt: null }, NOW)).toBe(false);
  });
});
