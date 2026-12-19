import { Capacitor } from "@capacitor/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildDefaultArchiveClientConfig } from "@/lib/archive/config";
import { createArchiveClient } from "@/lib/archive/client";
import { clearRuntimeArchiveOverride, setRuntimeArchiveOverride } from "@/lib/archive/demoOverride";

const internetRequest = vi.hoisted(() => vi.fn());
const addLogMock = vi.hoisted(() => vi.fn());

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: vi.fn(() => true) },
  CapacitorHttp: { request: vi.fn() },
  registerPlugin: vi.fn(() => ({})),
}));
vi.mock("@/lib/network/internetRequest", () => ({ internetRequest }));
vi.mock("@/lib/logging", async (importOriginal) => ({ ...(await importOriginal<object>()), addLog: addLogMock }));

describe("archive client on a native platform", () => {
  beforeEach(() => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    internetRequest.mockReset();
    addLogMock.mockReset();
    clearRuntimeArchiveOverride();
  });

  it("passes the caller's abort signal to the internet request so that the platform can end the request", async () => {
    internetRequest.mockImplementation(() => new Promise(() => undefined));
    const controller = new AbortController();

    const client = createArchiveClient(buildDefaultArchiveClientConfig());
    const search = client.search({ name: "joyride", category: "apps" }, { signal: controller.signal });
    const outcome = search.then(
      () => "answered",
      () => "stopped",
    );
    await Promise.resolve();

    expect(internetRequest).toHaveBeenCalledTimes(1);
    const signalOfRequest = internetRequest.mock.calls[0][1] as AbortSignal;
    expect(signalOfRequest.aborted).toBe(false);
    controller.abort();
    expect(signalOfRequest.aborted).toBe(true);
    await expect(outcome).resolves.toBe("stopped");
  });

  it("ends a request that is still waiting after the deadline of the search, so that no native request is left behind", async () => {
    vi.useFakeTimers();
    try {
      let nativeSignal: AbortSignal | undefined;
      internetRequest.mockImplementation((_request: unknown, signal: AbortSignal) => {
        nativeSignal = signal;
        return new Promise(() => undefined);
      });

      const client = createArchiveClient(buildDefaultArchiveClientConfig());
      const search = client.search({ name: "joyride", category: "apps" });
      const outcome = search.then(
        () => "answered",
        (error: Error) => error.message,
      );
      await vi.advanceTimersByTimeAsync(14_999);
      expect(nativeSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(2);

      expect(await outcome).toContain("timed out");
      expect(nativeSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends a binary download after its own, longer deadline", async () => {
    vi.useFakeTimers();
    try {
      internetRequest.mockImplementation(() => new Promise(() => undefined));

      const client = createArchiveClient(buildDefaultArchiveClientConfig());
      const download = client.downloadBinary("id", 1, 0, "file.d64");
      let ended = false;
      const outcome = download.then(
        () => "answered",
        (error: Error) => error.message,
      );
      void outcome.then(() => (ended = true));
      await vi.advanceTimersByTimeAsync(119_000);
      expect(ended).toBe(false);
      expect(internetRequest).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2_000);

      expect(await outcome).toContain("timed out");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the Demo Mode token out of what a request logs, for a search and for a download", async () => {
    setRuntimeArchiveOverride({ host: "127.0.0.1:41234", token: "per-boot-secret-token" });
    internetRequest.mockResolvedValue({ status: 200, data: [], headers: { "content-type": "application/json" } });

    const client = createArchiveClient(buildDefaultArchiveClientConfig());
    await client.search({ name: "joyride", category: "apps" });
    internetRequest.mockResolvedValue({ status: 200, data: "AAAA", headers: {} });
    await client.downloadBinary("id", 1, 0, "file.d64");

    expect(addLogMock).toHaveBeenCalled();
    expect(JSON.stringify(addLogMock.mock.calls)).not.toContain("per-boot-secret-token");
    expect(internetRequest.mock.calls[0][0].headers["x-mock-token"]).toBe("per-boot-secret-token");
  });
});
