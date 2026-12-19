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

    it("takes nothing, and holds nothing back from other screens, while a person works in the picker or the step", async () => {
      const { auto } = await load();
      const { setCandidateInteraction } = await import("@/lib/deviceDiscovery/candidateInteraction");
      const only = candidate();
      expect(auto.soleCandidateToAutoConnect([only], "complete")).toBe(only);

      setCandidateInteraction("picker", true);

      expect(auto.soleCandidateToAutoConnect([only], "complete")).toBeNull();
      expect(auto.isAutoConnectPending([only], "OFFLINE_NO_DEMO", "complete")).toBe(false);
      setCandidateInteraction("picker", false);
      expect(auto.soleCandidateToAutoConnect([only], "complete")).toBe(only);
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
    it("names the earlier device to switch back to while the connection's entry is still the selected one", async () => {
      const { auto, store } = await load();
      const earlierId = store.getSavedDevicesSnapshot().selectedDeviceId;
      store.addSavedDevice({ ...draft, id: "found", host: "192.0.2.10" });
      auto.beginAutoConnect(candidate());
      auto.recordAutoConnectedDevice({ deviceId: "found", created: false });
      store.selectSavedDevice("found");

      expect(auto.takeBackAutoConnected()).toEqual({ switchBackTo: earlierId, removeDeviceId: null });
      expect(auto.getAutoConnect().phase).toBe("idle");
    });

    it("names no device when the user selected another one since, so that choice is not undone", async () => {
      const { auto, store } = await load();
      store.addSavedDevice({ ...draft, id: "found", host: "192.0.2.10" });
      store.addSavedDevice({ ...draft, id: "mine", host: "192.0.2.77" });
      auto.beginAutoConnect(candidate());
      auto.recordAutoConnectedDevice({ deviceId: "found", created: false });
      store.selectSavedDevice("mine");

      expect(auto.takeBackAutoConnected()).toEqual({ switchBackTo: null, removeDeviceId: null });
    });

    it("names no device when the connection never reached an entry, and still declines the C64", async () => {
      const { auto } = await load();
      const found = candidate();
      auto.beginAutoConnect(found);

      expect(auto.takeBackAutoConnected()).toEqual({ switchBackTo: null, removeDeviceId: null });
      expect(auto.soleCandidateToAutoConnect([found], "complete")).toBeNull();
    });

    it("names the entry the connection added for removal, and no entry that existed before", async () => {
      const { auto, store } = await load();
      store.addSavedDevice({ ...draft, id: "found", host: "192.0.2.10" });
      auto.beginAutoConnect(candidate());
      auto.recordAutoConnectedDevice({ deviceId: "found", created: true });
      store.selectSavedDevice("found");

      expect(auto.takeBackAutoConnected()).toMatchObject({ removeDeviceId: "found" });

      auto.beginAutoConnect(candidate());
      auto.recordAutoConnectedDevice({ deviceId: "found", created: false });
      expect(auto.takeBackAutoConnected()).toMatchObject({ removeDeviceId: null });
    });

    it("changes no saved entry", async () => {
      const { auto, store } = await load();
      store.addSavedDevice({ ...draft, id: "found", host: "192.0.2.10" });
      auto.beginAutoConnect(candidate());
      auto.recordAutoConnectedDevice({ deviceId: "found", created: false });
      store.selectSavedDevice("found");
      const before = JSON.stringify(store.getSavedDevicesSnapshot().devices);

      auto.takeBackAutoConnected();

      expect(JSON.stringify(store.getSavedDevicesSnapshot().devices)).toBe(before);
    });

    it("keeps no decline when the screen that started the connection was left", async () => {
      const { auto } = await load();
      const found = candidate();
      auto.beginAutoConnect(found);

      auto.abandonAutoConnect();

      expect(auto.getAutoConnect().phase).toBe("idle");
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
