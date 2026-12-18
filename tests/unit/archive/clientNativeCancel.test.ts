import { Capacitor } from "@capacitor/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildDefaultArchiveClientConfig } from "@/lib/archive/config";
import { createArchiveClient } from "@/lib/archive/client";

const internetRequest = vi.hoisted(() => vi.fn());

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: vi.fn(() => true) },
  CapacitorHttp: { request: vi.fn() },
  registerPlugin: vi.fn(() => ({})),
}));
vi.mock("@/lib/network/internetRequest", () => ({ internetRequest }));

describe("archive client on a native platform", () => {
  beforeEach(() => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    internetRequest.mockReset();
  });

  it("passes the caller's abort signal to the internet request so that the platform can end the request", async () => {
    internetRequest.mockResolvedValue({ status: 200, data: [], headers: { "content-type": "application/json" } });
    const controller = new AbortController();

    const client = createArchiveClient(buildDefaultArchiveClientConfig());
    await client.search({ name: "joyride", category: "apps" }, { signal: controller.signal });

    expect(internetRequest).toHaveBeenCalledTimes(1);
    const signalOfRequest = internetRequest.mock.calls[0][1] as AbortSignal;
    controller.abort();
    expect(signalOfRequest.aborted).toBe(true);
  });
});
