/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platform = { native: true };
const prepareUnicast = vi.fn();

vi.mock("@/lib/native/platform", async (original) => ({
  ...(await original<typeof import("@/lib/native/platform")>()),
  isNativePlatform: () => platform.native,
}));
vi.mock("@/lib/native/streamUdp", () => ({
  StreamUdp: { prepareUnicast: (options: unknown) => prepareUnicast(options) },
}));

import { wifiStreamDestination } from "@/lib/streams/wifiStreamDestination";

const GROUP = "239.0.1.64:11000";

describe("wifiStreamDestination", () => {
  beforeEach(() => {
    platform.native = true;
    prepareUnicast.mockReset().mockResolvedValue({ address: "192.0.2.20", reachable: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps an address that is not a group", async () => {
    await expect(wifiStreamDestination("192.0.2.8:11000", "192.0.2.64")).resolves.toBe("192.0.2.8:11000");
    expect(prepareUnicast).not.toHaveBeenCalled();
  });

  it("asks the phone for its address toward the C64 when the receiver waits in a group", async () => {
    await expect(wifiStreamDestination(GROUP, "192.0.2.64:8080")).resolves.toBe("192.0.2.20:11000");
    expect(prepareUnicast).toHaveBeenCalledWith({ host: "192.0.2.64" });
  });

  it("has no answer when the phone knows no address", async () => {
    prepareUnicast.mockResolvedValue({ address: null, reachable: false });
    await expect(wifiStreamDestination(GROUP, "192.0.2.64")).resolves.toBeNull();
  });

  it("asks the web server in a browser", async () => {
    platform.native = false;
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ address: "192.0.2.30" })));
    vi.stubGlobal("fetch", fetchMock);
    await expect(wifiStreamDestination(GROUP, "192.0.2.64")).resolves.toBe("192.0.2.30:11000");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/streams/address?host=192.0.2.64");
  });

  it("does not take an answer without an address, and reports a refusal", async () => {
    platform.native = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}")),
    );
    await expect(wifiStreamDestination(GROUP, "192.0.2.64")).resolves.toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 502 })),
    );
    await expect(wifiStreamDestination(GROUP, "192.0.2.64")).rejects.toThrow("502");
  });
});
