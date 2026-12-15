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
});
