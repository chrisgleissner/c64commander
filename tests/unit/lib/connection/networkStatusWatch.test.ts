/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const addLog = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logging", () => ({ addLog }));

import {
  getLastNetworkStatus,
  getPhoneNetworkTransport,
  recordNetworkStatus,
  resetNetworkStatusWatchForTests,
  subscribeNetworkEdges,
  subscribeNetworkTransport,
  type NetworkTransportChange,
} from "@/lib/connection/networkStatusWatch";

const phoneNetworkLogs = () => addLog.mock.calls.filter(([, message]) => message === "Connection setup");

describe("networkStatusWatch phone network transport", () => {
  beforeEach(() => {
    resetNetworkStatusWatchForTests();
    addLog.mockClear();
  });

  it("reports unknown until a status has been recorded", () => {
    expect(getPhoneNetworkTransport()).toBe("unknown");
  });

  it("keeps the transport of the recorded status", () => {
    recordNetworkStatus({ online: true, supported: true, transport: "ethernet" });

    expect(getPhoneNetworkTransport()).toBe("ethernet");
    expect(getLastNetworkStatus()).toEqual({ online: true, supported: true, transport: "ethernet" });
  });

  it("treats a status without a transport as unknown", () => {
    recordNetworkStatus({ online: true, supported: true, transport: "wifi" });
    recordNetworkStatus({ online: true, supported: false });

    expect(getPhoneNetworkTransport()).toBe("unknown");
  });

  it("logs each change of network type once and not the repeats", () => {
    recordNetworkStatus({ online: true, supported: true, transport: "wifi" });
    recordNetworkStatus({ online: true, supported: true, transport: "wifi" });
    recordNetworkStatus({ online: true, supported: true, transport: "vpn" });
    recordNetworkStatus({ online: true, supported: true, transport: "vpn" });
    recordNetworkStatus({ online: false, supported: true, transport: "none" });
    recordNetworkStatus({ online: true, supported: true, transport: "wifi" });

    expect(phoneNetworkLogs().map(([level, , details]) => [level, details])).toEqual([
      ["info", { step: "phone-network", transport: "wifi" }],
      ["info", { step: "phone-network", transport: "vpn" }],
      ["info", { step: "phone-network", transport: "none" }],
      ["info", { step: "phone-network", transport: "wifi" }],
    ]);
  });

  it("logs a first status that reports no transport as unknown, once", () => {
    recordNetworkStatus({ online: true, supported: false });
    recordNetworkStatus({ online: true, supported: false });

    expect(phoneNetworkLogs().map(([, , details]) => details)).toEqual([
      { step: "phone-network", transport: "unknown" },
    ]);
  });

  it("fires online and offline edges exactly as before when only the transport changes", () => {
    const edges: string[] = [];
    subscribeNetworkEdges((edge) => edges.push(edge));

    recordNetworkStatus({ online: true, supported: true, transport: "wifi" });
    recordNetworkStatus({ online: true, supported: true, transport: "vpn" });
    recordNetworkStatus({ online: false, supported: true, transport: "none" });
    recordNetworkStatus({ online: true, supported: true, transport: "cellular" });

    expect(edges).toEqual(["offline", "online"]);
  });

  describe("changes of the network type", () => {
    const record = (transport: "wifi" | "cellular" | "unknown" | "none", online = true, supported = true) =>
      recordNetworkStatus({ online, supported, transport });

    const watch = () => {
      const changes: NetworkTransportChange[] = [];
      subscribeNetworkTransport((change) => changes.push(change));
      return changes;
    };

    it("reports a switch from mobile data to Wi-Fi that leaves the phone online throughout", () => {
      record("cellular");
      const changes = watch();

      record("wifi");

      expect(changes).toEqual([{ from: "cellular", to: "wifi", wasOnline: true, isOnline: true }]);
    });

    it("keeps the last known type as the departure across a report that says unknown", () => {
      record("cellular");
      const changes = watch();

      record("unknown");
      record("wifi");

      expect(changes).toEqual([
        { from: "cellular", to: "unknown", wasOnline: true, isOnline: true },
        { from: "cellular", to: "wifi", wasOnline: true, isOnline: true },
      ]);
    });

    it("forgets the last known type once the phone has been offline", () => {
      record("cellular");
      record("none", false);
      record("unknown");
      const changes = watch();

      record("wifi");

      expect(changes).toEqual([{ from: "unknown", to: "wifi", wasOnline: true, isOnline: true }]);
    });

    it("reports a switch from Wi-Fi to mobile data", () => {
      record("wifi");
      const changes = watch();

      record("cellular");

      expect(changes).toEqual([{ from: "wifi", to: "cellular", wasOnline: true, isOnline: true }]);
    });

    it("reports the first known type as a change from unknown, so a card that read unknown learns the type", () => {
      const changes = watch();

      record("cellular");
      record("cellular");

      expect(changes).toEqual([{ from: "unknown", to: "cellular", wasOnline: true, isOnline: true }]);
    });

    it("does not report a first status whose type is unknown", () => {
      const changes = watch();

      record("unknown");

      expect(changes).toEqual([]);
    });

    it("reports a type that becomes unknown as unknown, never as another type", () => {
      record("wifi");
      const changes = watch();

      record("unknown");

      expect(changes).toEqual([{ from: "wifi", to: "unknown", wasOnline: true, isOnline: true }]);
    });

    it("carries the online flags of a switch that also crosses an offline edge", () => {
      record("wifi");
      const changes = watch();

      record("none", false);
      record("cellular");

      expect(changes.map(({ wasOnline, isOnline }) => [wasOnline, isOnline])).toEqual([
        [true, false],
        [false, true],
      ]);
    });

    it("stops reporting to a listener that unsubscribed", () => {
      record("wifi");
      const listener = vi.fn();
      subscribeNetworkTransport(listener)();

      record("cellular");

      expect(listener).not.toHaveBeenCalled();
    });
  });
});
