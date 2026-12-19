/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

// A password-protected Ultimate answers /v1/info only with the password; each host maps to its answer.
const infoByHost = vi.hoisted(() => new Map<string, { product: string; hostname: string; unique_id: string }>());
const requestedHosts = vi.hoisted(() => [] as Array<{ host: string; password: string | undefined }>);
const answerGates = vi.hoisted(() => new Map<string, Promise<void>>());

vi.mock("@/lib/c64api", () => ({
  C64API: class {
    constructor(
      _baseUrl: string,
      private readonly password: string | undefined,
      private readonly deviceHost: string,
    ) {}
    async getInfo() {
      requestedHosts.push({ host: this.deviceHost, password: this.password });
      await answerGates.get(this.deviceHost);
      const info = infoByHost.get(this.deviceHost);
      if (!info) throw new Error(`Host unreachable: ${this.deviceHost}`);
      return info;
    }
  },
}));

const discover = vi.hoisted(() => vi.fn());
vi.mock("@/lib/native/deviceDiscovery", () => ({ DeviceDiscovery: { discover } }));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn(), buildErrorLogDetails: vi.fn() }));

// One protected Ultimate on Ethernet (192.0.2.0/24) and Wi-Fi (198.51.100.0/24).
const ETHERNET = "192.0.2.10";
const WIFI = "198.51.100.20";
const DUAL = { product: "Ultimate 64 Elite", hostname: "ultimate", unique_id: "DUAL01" };
// A second, separate protected Ultimate whose user gave it the first one's custom unique id.
const ATTIC = "203.0.113.40";

const protectedCandidate = (address: string): DeviceDiscoveryCandidate => ({
  id: `address:${address}`,
  address,
  host: null,
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  firmwareVersion: null,
  fpgaVersion: null,
  coreVersion: null,
  hostname: null,
  uniqueId: null,
  requiresPassword: true,
  addresses: [address],
  alreadySavedDeviceId: null,
  confidence: "verified",
  lastSeenAt: "2026-09-26T00:00:00.000Z",
});

const savedEntries = async () => (await import("@/lib/savedDevices/store")).getSavedDevicesSnapshot().devices;

describe("saving a password-protected device found at two addresses", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    infoByHost.clear();
    requestedHosts.length = 0;
    answerGates.clear();
    discover.mockReset();
    infoByHost.set(ETHERNET, DUAL);
    infoByHost.set(WIFI, DUAL);
  });

  it("does not create a second saved entry when the device's other address is saved with the password", async () => {
    const { persistDiscoveredDevice, resolveDiscoveredCandidateIdentity } =
      await import("@/lib/deviceDiscovery/discoveryManager");
    const first = persistDiscoveredDevice(
      await resolveDiscoveredCandidateIdentity(protectedCandidate(ETHERNET), "pw"),
      {
        passwordPresent: true,
      },
    );
    const countAfterFirst = (await savedEntries()).length;

    const second = persistDiscoveredDevice(await resolveDiscoveredCandidateIdentity(protectedCandidate(WIFI), "pw"), {
      passwordPresent: true,
    });

    expect(second.deviceId).toBe(first.deviceId);
    expect(await savedEntries()).toHaveLength(countAfterFirst);
    expect((await savedEntries()).filter((device) => device.lastKnownUniqueId === "DUAL01")).toHaveLength(1);
  });

  it("keeps the saved address when it still answers with the same id", async () => {
    const { persistDiscoveredDevice, resolveDiscoveredCandidateIdentity } =
      await import("@/lib/deviceDiscovery/discoveryManager");
    persistDiscoveredDevice(await resolveDiscoveredCandidateIdentity(protectedCandidate(ETHERNET), "pw"), {
      passwordPresent: true,
    });

    const identified = await resolveDiscoveredCandidateIdentity(protectedCandidate(WIFI), "pw");
    const persisted = persistDiscoveredDevice(identified, { passwordPresent: true });

    expect(identified.addresses).toEqual([WIFI, ETHERNET]);
    expect(persisted.host).toBe(ETHERNET);
    expect(requestedHosts.every((request) => request.password === "pw")).toBe(true);
  });

  it("saves a device that shares the saved device's custom unique id but not its hostname as a separate entry", async () => {
    infoByHost.set(ATTIC, { ...DUAL, hostname: "ultimate-attic" });
    const { persistDiscoveredDevice, resolveDiscoveredCandidateIdentity } =
      await import("@/lib/deviceDiscovery/discoveryManager");
    const first = persistDiscoveredDevice(
      await resolveDiscoveredCandidateIdentity(protectedCandidate(ETHERNET), "pw"),
      {
        passwordPresent: true,
      },
    );

    const identified = await resolveDiscoveredCandidateIdentity(protectedCandidate(ATTIC), "pw");
    const second = persistDiscoveredDevice(identified, { passwordPresent: true });

    expect(identified.addresses).toEqual([ATTIC]);
    expect(second.deviceId).not.toBe(first.deviceId);
    expect((await savedEntries()).find((device) => device.id === first.deviceId)?.host).toBe(ETHERNET);
  });

  it("leaves the candidate unchanged without a password or when the device does not answer", async () => {
    const { resolveDiscoveredCandidateIdentity } = await import("@/lib/deviceDiscovery/discoveryManager");
    const candidate = protectedCandidate(WIFI);

    await expect(resolveDiscoveredCandidateIdentity(candidate, undefined)).resolves.toBe(candidate);
    infoByHost.delete(WIFI);
    await expect(resolveDiscoveredCandidateIdentity(candidate, "pw")).resolves.toBe(candidate);
  });

  describe("while the search is still running", () => {
    const openCandidate = (address: string, alreadySavedDeviceId: string | null): DeviceDiscoveryCandidate => ({
      ...protectedCandidate(address),
      requiresPassword: false,
      hostname: DUAL.hostname,
      uniqueId: DUAL.unique_id,
      alreadySavedDeviceId,
    });

    const saveOnEthernet = async () => {
      const { persistDiscoveredDevice, resolveDiscoveredCandidateIdentity } =
        await import("@/lib/deviceDiscovery/discoveryManager");
      const saved = persistDiscoveredDevice(openCandidate(ETHERNET, null), { passwordPresent: false });
      return { saved, resolveDiscoveredCandidateIdentity, persistDiscoveredDevice };
    };

    it("keeps the saved address that has not been reached yet, so the first answer does not replace it", async () => {
      const { saved, resolveDiscoveredCandidateIdentity, persistDiscoveredDevice } = await saveOnEthernet();
      discover.mockImplementation(() => new Promise(() => undefined));
      const { startDeviceDiscovery } = await import("@/lib/deviceDiscovery/discoveryManager");
      void startDeviceDiscovery({ trigger: "settings" });
      await vi.waitFor(() => expect(discover).toHaveBeenCalled());
      requestedHosts.length = 0;

      const identified = await resolveDiscoveredCandidateIdentity(openCandidate(WIFI, saved.deviceId), "");
      const persisted = persistDiscoveredDevice(identified, { passwordPresent: false });

      expect(requestedHosts.map((request) => request.host)).toEqual([ETHERNET]);
      expect(identified.addresses).toEqual([WIFI, ETHERNET]);
      expect(persisted.host).toBe(ETHERNET);
    });

    it("replaces a saved address that does not answer, and does not add it to the candidate", async () => {
      const { saved, resolveDiscoveredCandidateIdentity } = await saveOnEthernet();
      infoByHost.delete(ETHERNET);
      discover.mockImplementation(() => new Promise(() => undefined));
      const { startDeviceDiscovery } = await import("@/lib/deviceDiscovery/discoveryManager");
      void startDeviceDiscovery({ trigger: "settings" });
      await vi.waitFor(() => expect(discover).toHaveBeenCalled());

      const identified = await resolveDiscoveredCandidateIdentity(openCandidate(WIFI, saved.deviceId), "");

      expect(identified.addresses).toEqual([WIFI]);
    });

    it("keeps the saved address that the search found for the same C64 while the candidate was being identified", async () => {
      const { saved, resolveDiscoveredCandidateIdentity, persistDiscoveredDevice } = await saveOnEthernet();
      infoByHost.delete(ETHERNET);
      let finishSearch: (value: unknown) => void = () => undefined;
      discover.mockImplementation(() => new Promise((resolve) => (finishSearch = resolve)));
      const { startDeviceDiscovery } = await import("@/lib/deviceDiscovery/discoveryManager");
      const search = startDeviceDiscovery({ trigger: "settings" });
      await vi.waitFor(() => expect(discover).toHaveBeenCalled());
      let releaseWifi: () => void = () => undefined;
      answerGates.set(WIFI, new Promise<void>((resolve) => (releaseWifi = resolve)));
      const protectedOnWifi = {
        ...protectedCandidate(WIFI),
        hostname: DUAL.hostname,
        alreadySavedDeviceId: saved.deviceId,
      };

      const identifying = resolveDiscoveredCandidateIdentity(protectedOnWifi, "pw");
      await vi.waitFor(() => expect(requestedHosts.some((request) => request.host === WIFI)).toBe(true));
      const nativeCandidate = (address: string) => ({
        address,
        httpPort: 80,
        source: ["lan-scan"],
        product: DUAL.product,
        hostname: DUAL.hostname,
        uniqueId: DUAL.unique_id,
      });
      finishSearch({
        candidates: [nativeCandidate(WIFI), nativeCandidate(ETHERNET)],
        scannedHosts: 2,
        elapsedMs: 1,
        unsupported: false,
      });
      await search;
      releaseWifi();
      const identified = await identifying;

      expect(identified.addresses).toEqual(expect.arrayContaining([WIFI, ETHERNET]));
      expect(persistDiscoveredDevice(identified, { passwordPresent: true }).host).toBe(ETHERNET);
    });

    it("asks the saved address when the search finished without covering every address it planned", async () => {
      const { saved, resolveDiscoveredCandidateIdentity } = await saveOnEthernet();
      discover.mockResolvedValue({
        candidates: [],
        scannedHosts: 10,
        elapsedMs: 1,
        unsupported: false,
        incomplete: true,
      });
      const { startDeviceDiscovery } = await import("@/lib/deviceDiscovery/discoveryManager");
      await startDeviceDiscovery({ trigger: "settings", includeLanScan: true });
      requestedHosts.length = 0;

      const identified = await resolveDiscoveredCandidateIdentity(openCandidate(WIFI, saved.deviceId), "");

      expect(requestedHosts.map((request) => request.host)).toEqual([ETHERNET]);
      expect(identified.addresses).toEqual([WIFI, ETHERNET]);
    });

    it("does not take the addresses of another C64 from a finished search because one address is shared", async () => {
      const { resolveDiscoveredCandidateIdentity } = await import("@/lib/deviceDiscovery/discoveryManager");
      const { startDeviceDiscovery } = await import("@/lib/deviceDiscovery/discoveryManager");
      discover.mockResolvedValue({
        candidates: [
          {
            address: WIFI,
            addresses: [WIFI, ATTIC],
            httpPort: 80,
            source: ["lan-scan"],
            product: DUAL.product,
            hostname: "attic",
            uniqueId: "ATTIC01",
          },
        ],
        scannedHosts: 1,
        elapsedMs: 1,
        unsupported: false,
      });
      await startDeviceDiscovery({ trigger: "settings" });

      const identified = await resolveDiscoveredCandidateIdentity(openCandidate(WIFI, null), "");

      expect(identified.addresses).toEqual([WIFI]);
    });

    it("asks nothing once the search has finished with the candidate's own addresses", async () => {
      const { saved, resolveDiscoveredCandidateIdentity } = await saveOnEthernet();
      discover.mockResolvedValue({ candidates: [], scannedHosts: 0, elapsedMs: 1, unsupported: false });
      const { startDeviceDiscovery } = await import("@/lib/deviceDiscovery/discoveryManager");
      await startDeviceDiscovery({ trigger: "settings" });
      requestedHosts.length = 0;
      const candidate = openCandidate(WIFI, saved.deviceId);

      await expect(resolveDiscoveredCandidateIdentity(candidate, "")).resolves.toBe(candidate);
      expect(requestedHosts).toEqual([]);
    });
  });
});
