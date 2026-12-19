/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

vi.mock("@/lib/native/deviceDiscovery", () => ({
  DeviceDiscovery: { discover: vi.fn() },
}));

const found = (overrides: Partial<DeviceDiscoveryCandidate> = {}): DeviceDiscoveryCandidate => ({
  id: "id:aaaaaa@c64u-aaaaaa",
  address: "192.0.2.10",
  host: "192.0.2.10",
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  firmwareVersion: "1.1.0",
  fpgaVersion: null,
  coreVersion: null,
  hostname: "c64u-aaaaaa",
  uniqueId: "AAAAAA",
  requiresPassword: false,
  addresses: ["192.0.2.10", "198.51.100.10"],
  alreadySavedDeviceId: null,
  confidence: "verified",
  lastSeenAt: "2026-12-01T10:00:00.000Z",
  ...overrides,
});

describe("the found C64 as the C64 that answered the check", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
  });

  it("is the search result itself when the same machine answered", async () => {
    const { candidateAsAnswered } = await import("@/lib/deviceDiscovery/discoveryManager");
    const candidate = found();

    expect(candidateAsAnswered(candidate, { unique_id: "AAAAAA", hostname: "c64u-aaaaaa" } as never)).toBe(candidate);
  });

  it("is the C64 that answered when another machine now holds the address", async () => {
    const { candidateAsAnswered } = await import("@/lib/deviceDiscovery/discoveryManager");

    const answered = candidateAsAnswered(found(), {
      unique_id: "BBBBBB",
      hostname: "c64u-bbbbbb",
      product: "C64 Ultimate",
      firmware_version: "1.2.0",
    } as never);

    expect(answered).toMatchObject({
      uniqueId: "BBBBBB",
      hostname: "c64u-bbbbbb",
      firmwareVersion: "1.2.0",
      addresses: ["192.0.2.10"],
      id: "id:bbbbbb@c64u-bbbbbb",
    });
  });

  it("takes the identity a password-protected C64 reports once it answers", async () => {
    const { candidateAsAnswered } = await import("@/lib/deviceDiscovery/discoveryManager");

    const answered = candidateAsAnswered(found({ uniqueId: null, requiresPassword: true }), {
      unique_id: "AAAAAA",
      hostname: "c64u-aaaaaa",
    } as never);

    expect(answered).toMatchObject({ uniqueId: "AAAAAA", addresses: ["192.0.2.10", "198.51.100.10"] });
  });

  it("is the search result when the answer carries no identity", async () => {
    const { candidateAsAnswered } = await import("@/lib/deviceDiscovery/discoveryManager");
    const candidate = found();

    expect(candidateAsAnswered(candidate, null)).toBe(candidate);
    expect(candidateAsAnswered(candidate, { product: "C64 Ultimate" } as never)).toBe(candidate);
  });
});
