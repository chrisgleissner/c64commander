/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import type { DeviceInfo } from "@/lib/c64api";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";
import {
  deviceNameOf,
  findWelcomeDeviceForHost,
  foundDevicesFor,
  supportsLiveView,
  withoutConnectedDevice,
} from "@/lib/welcome/welcomeDevice";

const candidate = (overrides: Partial<DeviceDiscoveryCandidate> = {}): DeviceDiscoveryCandidate => ({
  id: "id:38c1ba",
  address: "192.0.2.13",
  host: null,
  httpPort: 80,
  source: ["lan-scan"],
  product: "Ultimate 64 Elite",
  firmwareVersion: "3.14e",
  fpgaVersion: null,
  coreVersion: "1.4B",
  hostname: "u64",
  uniqueId: "38C1BA",
  requiresPassword: false,
  alreadySavedDeviceId: null,
  confidence: "verified",
  lastSeenAt: "2026-06-21T00:00:00.000Z",
  ...overrides,
});

const info = (overrides: Partial<DeviceInfo> = {}): DeviceInfo => ({ errors: [], ...overrides });

describe("deviceNameOf", () => {
  it("joins the product and the name the device gives itself", () => {
    expect(deviceNameOf(info({ product: "C64 Ultimate", hostname: "c64u" }))).toBe("C64 Ultimate · c64u");
  });
  it("falls back to the product, then to a plain phrase", () => {
    expect(deviceNameOf(info({ product: "Ultimate-II+" }))).toBe("Ultimate-II+");
    expect(deviceNameOf(null)).toBe("your C64");
  });
});

describe("foundDevicesFor", () => {
  it("lists every search result with its whole name", () => {
    const [first] = foundDevicesFor([candidate()], null);
    expect(first).toMatchObject({ id: "id:38c1ba", title: "Ultimate 64 Elite · u64", requiresPassword: false });
  });
  it("carries the password requirement of a result", () => {
    expect(foundDevicesFor([candidate({ requiresPassword: true })], null)[0].requiresPassword).toBe(true);
  });
  it("offers the device the app already reached when the search found nothing", () => {
    expect(foundDevicesFor([], info({ product: "C64 Ultimate", hostname: "c64u" }))).toEqual([
      { id: "connected", title: "C64 Ultimate · c64u", requiresPassword: false, candidate: null },
    ]);
  });
  it("offers nothing when nothing was found and nothing is connected", () => {
    expect(foundDevicesFor([], null)).toEqual([]);
  });
});

describe("findWelcomeDeviceForHost", () => {
  it("uses the address of a uniquely matching discovered name when the address is different", () => {
    const found = candidate({ hostname: "C64U" });
    expect(findWelcomeDeviceForHost(foundDevicesFor([found], null), "c64u")).toBe(found);
  });

  it("leaves a different name, same-name devices and a password challenge for the user to choose", () => {
    expect(findWelcomeDeviceForHost(foundDevicesFor([candidate()], null), "c64u")).toBeNull();
    const found = candidate({ hostname: "c64u" });
    const duplicate = candidate({ id: "duplicate", hostname: "c64u", requiresPassword: true });
    expect(findWelcomeDeviceForHost(foundDevicesFor([found, duplicate], null), "c64u")).toBeNull();
    expect(findWelcomeDeviceForHost(foundDevicesFor([duplicate], null), "c64u")).toBeNull();
  });
});

describe("supportsLiveView", () => {
  it("is true for an integrated computer, which reports a core version", () => {
    expect(supportsLiveView(info({ product: "C64 Ultimate", core_version: "1.4B" }))).toBe(true);
  });
  it("is false for a cartridge, which reports none, and for an unknown device", () => {
    expect(supportsLiveView(info({ product: "Ultimate-II+" }))).toBe(false);
    expect(supportsLiveView(null)).toBe(false);
  });
});

describe("withoutConnectedDevice", () => {
  const connected = info({ product: "Ultimate 64 Elite", hostname: "u64", unique_id: "38C1BA" });
  const devicesOf = (...candidates: DeviceDiscoveryCandidate[]) => foundDevicesFor(candidates, null);
  const ids = (devices: ReturnType<typeof devicesOf>) => devices.map((device) => device.id);

  it("drops the connected C64 when it answers at the address the app uses", () => {
    const devices = devicesOf(candidate({ id: "same", address: "192.0.2.13", uniqueId: null, hostname: null }));
    expect(ids(withoutConnectedDevice(devices, connected, "192.0.2.13"))).toEqual([]);
  });

  it("drops the connected C64 when it answers at another address, as one machine with two network ports", () => {
    const devices = devicesOf(candidate({ id: "wifi", address: "192.0.2.77", host: "192.0.2.77" }));
    expect(ids(withoutConnectedDevice(devices, connected, "192.0.2.13"))).toEqual([]);
  });

  it("drops it when the app reaches it by name and the search found it by that name", () => {
    const devices = devicesOf(candidate({ id: "named", address: "192.0.2.77", uniqueId: null, hostname: "u64" }));
    expect(ids(withoutConnectedDevice(devices, connected, "u64"))).toEqual([]);
  });

  it("keeps a different C64", () => {
    const other = candidate({ id: "other", address: "192.0.2.14", uniqueId: "AAAAAA", hostname: "c64u-aaaaaa" });
    expect(ids(withoutConnectedDevice(devicesOf(other), connected, "192.0.2.13"))).toEqual(["other"]);
  });

  it("keeps everything when nothing is connected", () => {
    expect(ids(withoutConnectedDevice(devicesOf(candidate()), null, "192.0.2.13"))).toEqual(["id:38c1ba"]);
  });
});
