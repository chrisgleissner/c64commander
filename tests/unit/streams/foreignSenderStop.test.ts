/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/authChallenge", () => ({
  notifyAuthRequired: vi.fn(),
  notifyAuthSatisfied: vi.fn(),
}));

vi.mock("@/lib/secureStorage", async () => {
  const actual = await vi.importActual<typeof import("@/lib/secureStorage")>("@/lib/secureStorage");
  return { ...actual, getPasswordForDevice: vi.fn(async () => null) };
});

import { notifyAuthRequired } from "@/lib/auth/authChallenge";
import { getPasswordForDevice } from "@/lib/secureStorage";
import { getSavedDevicesStorageKey, resetSavedDevicesCacheForTests } from "@/lib/savedDevices/store";
import { forgetStreamListsForTests } from "@/lib/streams/streamHolder";
import { resolveForeignSenderPassword, stopStreamAtHost } from "@/lib/streams/foreignSenderStop";

/**
 * HARD27-019. The eviction addresses the OTHER Ultimate on the LAN. Sent unauthenticated it is
 * refused with 403, and the refusal used to open the app-wide password dialog naming a machine the
 * user never selected.
 */

const FOREIGN_IP = "192.0.2.15";

const saveDevices = (devices: unknown[], summaries: Record<string, unknown> = {}) => {
  localStorage.setItem(
    getSavedDevicesStorageKey(),
    JSON.stringify({ selectedDeviceId: "sel", devices, summaries, runtimeStatuses: {} }),
  );
  resetSavedDevicesCacheForTests();
};

const device = (over: Record<string, unknown>) => ({
  id: "other",
  name: "Other",
  host: FOREIGN_IP,
  httpPort: 80,
  ftpPort: 21,
  telnetPort: 23,
  lastKnownProduct: null,
  lastKnownHostname: null,
  lastKnownUniqueId: null,
  lastSuccessfulConnectionAt: null,
  lastUsedAt: null,
  hasPassword: false,
  ...over,
});

describe("foreign-sender eviction credentials (HARD27-019)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    resetSavedDevicesCacheForTests();
    vi.mocked(notifyAuthRequired).mockClear();
    vi.mocked(getPasswordForDevice).mockReset().mockResolvedValue(null);
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ errors: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    resetSavedDevicesCacheForTests();
  });

  it("never raises the network-password dialog when the other Ultimate refuses the stop", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ errors: ["forbidden"] }), { status: 403, statusText: "Forbidden" }),
    );

    await expect(stopStreamAtHost(FOREIGN_IP, "audio")).rejects.toBeDefined();

    expect(fetchMock).toHaveBeenCalled();
    expect(notifyAuthRequired).not.toHaveBeenCalled();
  });

  it("sends the saved-device password for a foreign sender saved by address", async () => {
    saveDevices([device({ hasPassword: true })]);
    vi.mocked(getPasswordForDevice).mockResolvedValue("redacted-password");

    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 404 }));

    await stopStreamAtHost(`${FOREIGN_IP}:80`, "audio");

    expect(getPasswordForDevice).toHaveBeenCalledWith("other");
    const headers = (fetchMock.mock.calls.at(-1)?.[1] as { headers?: Record<string, string> })?.headers ?? {};
    expect(headers["X-Password"]).toBe("redacted-password");
  });

  it("matches a foreign sender against the address a hostname-saved device last resolved to", async () => {
    saveDevices([device({ host: "u64", hasPassword: true })], {
      other: { deviceId: "other", lastResolvedAddress: FOREIGN_IP },
    });
    vi.mocked(getPasswordForDevice).mockResolvedValue("redacted-password");

    await expect(resolveForeignSenderPassword(FOREIGN_IP)).resolves.toBe("redacted-password");
  });

  it("sends no password when the foreign sender is not a saved device", async () => {
    saveDevices([device({ id: "sel", host: "198.51.100.9", hasPassword: true })]);

    await expect(resolveForeignSenderPassword(FOREIGN_IP)).resolves.toBeNull();
    expect(getPasswordForDevice).not.toHaveBeenCalled();
  });

  it("sends no password for a saved device that has none", async () => {
    saveDevices([device({ hasPassword: false })]);

    await expect(resolveForeignSenderPassword(FOREIGN_IP)).resolves.toBeNull();
    expect(getPasswordForDevice).not.toHaveBeenCalled();
  });

  it("sends no password for an empty host", async () => {
    await expect(resolveForeignSenderPassword("   ")).resolves.toBeNull();
  });

  // The lookup is a convenience on the way to an eviction that has to happen either way, so a
  // store that cannot be read costs the authentication rather than the stop.
  it("falls back to no password when the saved-device lookup throws", async () => {
    saveDevices([device({ hasPassword: true })]);
    vi.mocked(getPasswordForDevice).mockRejectedValue(new Error("keystore unavailable"));

    await expect(resolveForeignSenderPassword(FOREIGN_IP)).resolves.toBeNull();
  });
});

describe("the late stop of a stream that this app had", () => {
  const OURS = "192.0.2.20:11000";
  const stop = (link: "ethernet" | "wifi" | null, answer: { status?: number; streams?: unknown[] }) => {
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`);
        const isList = requests.length === 1;
        return new Response(JSON.stringify(isList ? { streams: answer.streams ?? [], errors: [] } : { errors: [] }), {
          status: isList ? (answer.status ?? 200) : 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    const done = stopStreamAtHost("192.0.2.64", "video", link ? { link, target: OURS } : undefined);
    return { requests, done };
  };
  const entry = (link: "ethernet" | "wifi", ip: string) => ({
    stream: "video",
    interface: link,
    source_ip: "192.0.2.64",
    ip,
  });
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(forgetStreamListsForTests);

  it.each(["ethernet", "wifi"] as const)("ends the stream that still comes here (%s)", async (link) => {
    const { requests, done } = stop(link, { streams: [entry(link, OURS)] });
    await done;
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatch(link === "wifi" ? /^PUT .*video:stop_wifi$/ : /^PUT .*video:stop$/);
  });

  it.each(["ethernet", "wifi"] as const)("leaves the stream that another client has now (%s)", async (link) => {
    const other = link === "wifi" ? "ethernet" : "wifi";
    const { requests, done } = stop(link, { streams: [entry(link, "192.0.2.99:11000"), entry(other, OURS)] });
    await done;
    expect(requests).toHaveLength(1);
  });

  it("ends no stream of unknown origin on a C64 that has a list of streams", async () => {
    const { requests, done } = stop(null, { streams: [entry("ethernet", "192.0.2.99:11000")] });
    await done;
    expect(requests).toHaveLength(1);
  });

  it("ends the Ethernet stream of a C64 that has no list of streams", async () => {
    const { requests, done } = stop("ethernet", { status: 404 });
    await done;
    expect(requests).toEqual([expect.stringMatching(/^GET/), expect.stringMatching(/^PUT .*video:stop$/)]);
  });

  it("fails without a stop when the list cannot be read", async () => {
    const { requests, done } = stop("ethernet", { status: 403 });
    await expect(done).rejects.toThrow();
    expect(requests.every((request) => request.startsWith("GET"))).toBe(true);
  });
});
