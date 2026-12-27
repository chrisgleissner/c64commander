/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platform = { native: true };

vi.mock("@/lib/native/platform", async (original) => ({
  ...(await original<typeof import("@/lib/native/platform")>()),
  isNativePlatform: () => platform.native,
}));

import { wifiStreamDestination } from "@/lib/streams/wifiStreamDestination";

const GROUP = "239.0.1.64:11000";

describe("wifiStreamDestination", () => {
  beforeEach(() => {
    platform.native = true;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps an address that is not a group", async () => {
    await expect(wifiStreamDestination("192.0.2.8:11000", "192.0.2.64")).resolves.toBe("192.0.2.8:11000");
  });

  it("has no answer when the phone waits in a group, because it knows no address then", async () => {
    await expect(wifiStreamDestination(GROUP, "192.0.2.64")).resolves.toBeNull();
  });

  it("asks the web server in a browser, which has another port for Wi-Fi", async () => {
    platform.native = false;
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ address: "192.0.2.30" })));
    vi.stubGlobal("fetch", fetchMock);
    await expect(wifiStreamDestination(GROUP, "192.0.2.64")).resolves.toBe("192.0.2.30:11010");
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
