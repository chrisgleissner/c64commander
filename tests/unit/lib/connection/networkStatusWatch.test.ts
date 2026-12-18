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
  getPhoneNetwork,
  getPhoneNetworkTransport,
  getWifiSettingsAvailable,
  noteWifiSettingsFailedToOpen,
  subscribeWifiSettings,
  recordNetworkStatus,
  resetNetworkStatusWatchForTests,
  subscribeNetworkEdges,
  subscribeNetworkTransport,
  subscribePhoneNetwork,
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
    expect(getLastNetworkStatus()).toEqual({
      online: true,
      supported: true,
      transport: "ethernet",
      wifiWithoutInternet: false,
      wifiSettingsAllowed: true,
    });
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

describe("networkStatusWatch Wi-Fi without internet", () => {
  beforeEach(() => {
    resetNetworkStatusWatchForTests();
    addLog.mockClear();
  });

  const report = (
    transport: "wifi" | "cellular" | "ethernet" | "vpn",
    wifiWithoutInternet?: boolean,
    linkWithoutInternet?: "wifi" | "ethernet",
  ) => recordNetworkStatus({ online: true, supported: true, transport, wifiWithoutInternet, linkWithoutInternet });

  it("names the state where the app's traffic goes over mobile data although the Wi-Fi is up", () => {
    report("cellular", true);

    expect(getPhoneNetwork()).toBe("wifi-unused");
    expect(getPhoneNetworkTransport()).toBe("cellular");
  });

  it("names the state where the app uses a Wi-Fi network or an Ethernet network that has no internet", () => {
    report("wifi", true);
    expect(getPhoneNetwork()).toBe("wifi-no-internet");

    report("ethernet", true);
    expect(getPhoneNetwork()).toBe("ethernet-no-internet");
  });

  it("names an Ethernet network without internet that the app does not use, as the platform reports it", () => {
    report("cellular", true, "ethernet");
    expect(getPhoneNetwork()).toBe("ethernet-unused");

    report("cellular", true, "wifi");
    expect(getPhoneNetwork()).toBe("wifi-unused");

    report("cellular", true);
    expect(getPhoneNetwork()).toBe("wifi-unused");
  });

  it("forgets the kind of network once it has internet again", () => {
    report("cellular", true, "ethernet");
    report("cellular", false, "ethernet");

    expect(getPhoneNetwork()).toBe("cellular");
    expect(getLastNetworkStatus()).not.toHaveProperty("linkWithoutInternet");
  });

  it("names a VPN as it is, whatever is said about the network beneath it", () => {
    report("vpn", true);

    expect(getPhoneNetwork()).toBe("vpn");
  });

  it("names the transport when the Wi-Fi has internet", () => {
    report("cellular", false);
    expect(getPhoneNetwork()).toBe("cellular");

    report("wifi");
    expect(getPhoneNetwork()).toBe("wifi");
  });

  it("tells subscribers when only the Wi-Fi's internet changes, and not about repeats", () => {
    const listener = vi.fn();
    report("cellular", false);
    subscribePhoneNetwork(listener);

    report("cellular", true);
    report("cellular", true);
    report("cellular", false);

    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("logs the state once, with the flag only while it is set", () => {
    report("cellular", true);
    report("cellular", true);
    report("cellular", false);

    expect(phoneNetworkLogs().map(([, , details]) => details)).toEqual([
      { step: "phone-network", transport: "cellular", wifiWithoutInternet: true },
      { step: "phone-network", transport: "cellular" },
    ]);
  });
});

describe("networkStatusWatch Wi-Fi settings availability", () => {
  beforeEach(() => {
    resetNetworkStatusWatchForTests();
    addLog.mockClear();
  });

  it("is available until the platform says that a device policy forbids changing Wi-Fi", () => {
    expect(getWifiSettingsAvailable()).toBe(true);

    recordNetworkStatus({ online: true, supported: true, transport: "wifi" });
    expect(getWifiSettingsAvailable()).toBe(true);

    recordNetworkStatus({ online: true, supported: true, transport: "wifi", wifiSettingsAllowed: false });
    expect(getWifiSettingsAvailable()).toBe(false);

    recordNetworkStatus({ online: true, supported: true, transport: "wifi", wifiSettingsAllowed: true });
    expect(getWifiSettingsAvailable()).toBe(true);
  });

  it("is unavailable once the settings screen has failed to open", () => {
    recordNetworkStatus({ online: true, supported: true, transport: "wifi", wifiSettingsAllowed: true });

    noteWifiSettingsFailedToOpen();

    expect(getWifiSettingsAvailable()).toBe(false);
    recordNetworkStatus({ online: true, supported: true, transport: "wifi", wifiSettingsAllowed: true });
    expect(getWifiSettingsAvailable()).toBe(false);
  });

  it("offers the settings screen again once the phone has moved to another network", () => {
    const listener = vi.fn();
    recordNetworkStatus({ online: true, supported: true, transport: "cellular", wifiSettingsAllowed: true });
    noteWifiSettingsFailedToOpen();
    subscribeWifiSettings(listener);

    recordNetworkStatus({ online: true, supported: true, transport: "wifi", wifiSettingsAllowed: true });

    expect(getWifiSettingsAvailable()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("keeps the settings screen unavailable across a report that says unknown and back to the same network", () => {
    recordNetworkStatus({ online: true, supported: true, transport: "cellular", wifiSettingsAllowed: true });
    noteWifiSettingsFailedToOpen();

    recordNetworkStatus({ online: true, supported: true, transport: "unknown", wifiSettingsAllowed: true });
    recordNetworkStatus({ online: true, supported: true, transport: "cellular", wifiSettingsAllowed: true });

    expect(getWifiSettingsAvailable()).toBe(false);
  });

  it("does not offer the settings screen again when the policy forbids it, whatever the network", () => {
    recordNetworkStatus({ online: true, supported: true, transport: "cellular", wifiSettingsAllowed: false });
    noteWifiSettingsFailedToOpen();

    recordNetworkStatus({ online: true, supported: true, transport: "wifi", wifiSettingsAllowed: false });

    expect(getWifiSettingsAvailable()).toBe(false);
  });

  it("tells subscribers about each change of availability and about nothing else", () => {
    const listener = vi.fn();
    subscribeWifiSettings(listener);

    recordNetworkStatus({ online: true, supported: true, transport: "wifi" });
    recordNetworkStatus({ online: true, supported: true, transport: "cellular" });
    expect(listener).not.toHaveBeenCalled();

    recordNetworkStatus({ online: true, supported: true, transport: "cellular", wifiSettingsAllowed: false });
    expect(listener).toHaveBeenCalledTimes(1);

    noteWifiSettingsFailedToOpen();
    expect(listener).toHaveBeenCalledTimes(1);

    recordNetworkStatus({ online: true, supported: true, transport: "cellular", wifiSettingsAllowed: true });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("tells subscribers when the screen fails to open while the policy allows it", () => {
    const listener = vi.fn();
    subscribeWifiSettings(listener);

    noteWifiSettingsFailedToOpen();
    noteWifiSettingsFailedToOpen();

    expect(listener).toHaveBeenCalledTimes(1);
  });
});
