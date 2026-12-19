/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const capacitorRequest = vi.hoisted(() => vi.fn());
vi.mock("@capacitor/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@capacitor/core")>()),
  CapacitorHttp: { request: capacitorRequest },
}));

const platform = vi.hoisted(() => ({ current: "android" }));
vi.mock("@/lib/native/platform", () => ({ getPlatform: () => platform.current }));

const nativeRequest = vi.hoisted(() => vi.fn());
const nativeCancel = vi.hoisted(() => vi.fn());
vi.mock("@/lib/native/networkRouting", () => ({
  NetworkRouting: { internetRequest: nativeRequest, cancelInternetRequest: nativeCancel },
}));

const addErrorLog = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logging", () => ({ addErrorLog }));

import { internetFetch, internetRequest } from "@/lib/network/internetRequest";

const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

describe("internetRequest", () => {
  beforeEach(() => {
    platform.current = "android";
    capacitorRequest.mockReset().mockResolvedValue({ status: 200, data: "plain", headers: {}, url: "u" });
    nativeRequest.mockReset();
  });

  it("is CapacitorHttp itself on a platform that is not Android", async () => {
    platform.current = "ios";
    const options = { url: "https://hvsc.example/index", headers: { Accept: "text/html" }, readTimeout: 5000 };

    const response = await internetRequest(options);

    expect(capacitorRequest).toHaveBeenCalledWith(options);
    expect(nativeRequest).not.toHaveBeenCalled();
    expect(response.data).toBe("plain");
  });

  it("asks the platform on Android, whether or not the app is bound to a local network", async () => {
    nativeRequest.mockResolvedValue({ status: 200, headers: { "content-type": "text/html" }, data: "<html>" });

    const response = await internetRequest({
      url: "https://hvsc.example/index",
      headers: { Accept: "text/html" },
      connectTimeout: 1000,
      readTimeout: 2000,
    });

    expect(capacitorRequest).not.toHaveBeenCalled();
    expect(nativeRequest).toHaveBeenCalledWith({
      requestId: expect.stringMatching(/^internet-[a-z0-9]+-[a-z0-9]+-\d+$/),
      url: "https://hvsc.example/index",
      method: "GET",
      headers: { Accept: "text/html" },
      connectTimeoutMs: 1000,
      readTimeoutMs: 2000,
      responseType: "text",
    });
    expect(response).toEqual({
      status: 200,
      headers: { "content-type": "text/html" },
      url: "https://hvsc.example/index",
      data: "<html>",
    });
  });

  it("keeps the arraybuffer response type and the method on Android", async () => {
    nativeRequest.mockResolvedValue({ status: 200, headers: {}, data: base64("bytes") });

    await internetRequest({ url: "https://archive.example/a", method: "head", responseType: "arraybuffer" });

    expect(nativeRequest).toHaveBeenCalledWith(
      expect.objectContaining({ method: "HEAD", responseType: "arraybuffer", connectTimeoutMs: 30000 }),
    );
  });

  it("gives every request an id of its own so the platform can end it when the plugin is destroyed", async () => {
    nativeRequest.mockResolvedValue({ status: 200, headers: {}, data: "" });

    await internetRequest({ url: "https://a.example/" });
    await internetRequest({ url: "https://a.example/" });

    const ids = nativeRequest.mock.calls.map(([options]) => options.requestId as string);
    expect(ids[0]).toBeTruthy();
    expect(new Set(ids).size).toBe(2);
  });

  it("rejects an aborted request at once and cancels it on the platform by its id", async () => {
    nativeRequest.mockReturnValue(new Promise(() => {}));
    nativeCancel.mockReset().mockResolvedValue(undefined);
    const controller = new AbortController();

    const pending = internetRequest({ url: "https://archive.example/search" }, controller.signal);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    const { requestId } = nativeRequest.mock.calls[0][0];
    expect(nativeCancel).toHaveBeenCalledWith({ requestId });
  });

  it("does not start a request whose signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(internetRequest({ url: "https://archive.example/search" }, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(nativeRequest).not.toHaveBeenCalled();
  });

  it("refuses a request body on Android instead of dropping it", async () => {
    await expect(internetRequest({ url: "https://x.example/", method: "POST", data: { a: 1 } })).rejects.toThrow(
      "Internet request with a body is not supported: https://x.example/",
    );
  });
});

describe("internetFetch", () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    platform.current = "android";
    nativeRequest.mockReset();
    nativeCancel.mockReset().mockResolvedValue(undefined);
    addErrorLog.mockReset();
    fetchSpy.mockReset().mockResolvedValue(new Response("plain"));
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is fetch itself on a platform that is not Android", async () => {
    platform.current = "web";
    const init = { cache: "no-store" as const };

    const response = await internetFetch("https://hvsc.example/a", init);

    expect(fetchSpy).toHaveBeenCalledWith("https://hvsc.example/a", init);
    expect(await response.text()).toBe("plain");
  });

  it("returns a Response built from the platform's answer on Android", async () => {
    nativeRequest.mockResolvedValue({ status: 200, headers: { "content-type": "text/plain" }, data: base64("hello") });

    const response = await internetFetch("https://hvsc.example/a", { headers: { Range: "bytes=1-" } });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(nativeRequest).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://hvsc.example/a", method: "GET", headers: { range: "bytes=1-" } }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(await response.text()).toBe("hello");
  });

  it.each(["no-store", "reload", "no-cache"] as const)(
    "asks caches not to answer for the cache mode %s on Android, as fetch would",
    async (cache) => {
      nativeRequest.mockResolvedValue({ status: 200, headers: {}, data: base64("x") });

      await internetFetch("https://hvsc.example/a", { cache });

      expect(nativeRequest).toHaveBeenCalledWith(
        expect.objectContaining({ headers: { "cache-control": "no-cache", pragma: "no-cache" } }),
      );
    },
  );

  it("keeps a cache-control header that the caller set and sends none for the default cache mode", async () => {
    nativeRequest.mockResolvedValue({ status: 200, headers: {}, data: base64("x") });

    await internetFetch("https://hvsc.example/a", { cache: "no-store", headers: { "Cache-Control": "max-age=0" } });
    await internetFetch("https://hvsc.example/a", { cache: "default" });

    expect(nativeRequest.mock.calls[0][0].headers["cache-control"]).toBe("max-age=0");
    expect(nativeRequest.mock.calls[1][0].headers).toEqual({});
  });

  it("builds a Response without a body for a status that cannot carry one", async () => {
    nativeRequest.mockResolvedValue({ status: 204, headers: {}, data: "" });

    const response = await internetFetch("https://hvsc.example/a", { method: "HEAD" });

    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  it("keeps the not-found status of the platform's answer", async () => {
    nativeRequest.mockResolvedValue({ status: 404, headers: {}, data: base64("nope") });

    const response = await internetFetch("https://hvsc.example/missing");

    expect(response.ok).toBe(false);
    expect(response.status).toBe(404);
  });

  it("rejects with an abort error as soon as the signal aborts, without waiting for the platform", async () => {
    nativeRequest.mockReturnValue(new Promise(() => {}));
    const controller = new AbortController();

    const pending = internetFetch("https://hvsc.example/slow", { signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("asks the platform to cancel the request it started when the signal aborts", async () => {
    nativeRequest.mockReturnValue(new Promise(() => {}));
    nativeCancel.mockResolvedValue(undefined);
    const controller = new AbortController();

    const pending = internetFetch("https://hvsc.example/slow", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });

    const { requestId } = nativeRequest.mock.calls[0][0];
    expect(requestId).toMatch(/^internet-[a-z0-9]+-[a-z0-9]+-\d+$/);
    expect(nativeCancel).toHaveBeenCalledWith({ requestId });
  });

  it("gives every request its own id", async () => {
    nativeRequest.mockResolvedValue({ status: 200, headers: {}, data: base64("a") });

    await internetFetch("https://hvsc.example/a");
    await internetFetch("https://hvsc.example/b");

    const ids = nativeRequest.mock.calls.map(([options]) => options.requestId);
    expect(new Set(ids).size).toBe(2);
  });

  it("gives requests of two page loads different ids, whatever their counters", async () => {
    nativeRequest.mockResolvedValue({ status: 200, headers: {}, data: base64("a") });
    await internetFetch("https://hvsc.example/a");
    vi.resetModules();
    const reloaded = await import("@/lib/network/internetRequest");

    await reloaded.internetFetch("https://hvsc.example/a");

    const ids = nativeRequest.mock.calls.map(([options]) => options.requestId as string);
    const prefixOf = (id: string) => id.replace(/-\d+$/, "");
    expect(prefixOf(ids[0])).not.toBe(prefixOf(ids[1]));
  });

  it("does not cancel a request that finished before the signal aborted", async () => {
    nativeRequest.mockResolvedValue({ status: 200, headers: {}, data: base64("a") });
    const controller = new AbortController();

    await internetFetch("https://hvsc.example/a", { signal: controller.signal });
    controller.abort();

    expect(nativeCancel).not.toHaveBeenCalled();
  });

  it("logs a cancel that the platform refuses and still rejects the fetch as aborted", async () => {
    nativeRequest.mockReturnValue(new Promise(() => {}));
    nativeCancel.mockRejectedValue(new Error("plugin gone"));
    const controller = new AbortController();

    const pending = internetFetch("https://hvsc.example/slow", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(addErrorLog).toHaveBeenCalled());

    expect(addErrorLog).toHaveBeenCalledWith("Could not cancel an internet request on the platform", {
      url: "https://hvsc.example/slow",
      error: "plugin gone",
    });
  });

  it("refuses a request body on Android instead of dropping it", async () => {
    await expect(internetFetch("https://x.example/upload", { method: "POST", body: "payload" })).rejects.toThrow(
      "Internet request with a body is not supported: https://x.example/upload",
    );
    expect(nativeRequest).not.toHaveBeenCalled();
  });

  it("passes a request body to fetch on a platform that is not Android", async () => {
    platform.current = "web";
    const init = { method: "POST", body: "payload" };

    await internetFetch("https://x.example/upload", init);

    expect(fetchSpy).toHaveBeenCalledWith("https://x.example/upload", init);
  });

  it("rejects at once for a signal that is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(internetFetch("https://hvsc.example/a", { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(nativeRequest).not.toHaveBeenCalled();
  });
});
