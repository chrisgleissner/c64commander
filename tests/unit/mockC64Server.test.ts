/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import http from "node:http";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createMockC64Server } from "../mocks/mockC64Server";

type RequestOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
};

type JsonResponse = {
  status: number;
  json: any;
  headers: Record<string, string | string[] | undefined>;
};

const requestJsonViaHttp = (url: string, options: RequestOptions = {}): Promise<JsonResponse> =>
  new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method ?? "GET",
        headers: options.headers,
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          let json: any = null;
          if (body) {
            try {
              json = JSON.parse(body);
            } catch {
              json = body;
            }
          }
          resolve({
            status: res.statusCode ?? 0,
            json,
            headers: res.headers,
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });

const requestJson = async (url: string, options: RequestOptions = {}): Promise<JsonResponse> => {
  if (typeof fetch === "function") {
    const response = await fetch(url, {
      method: options.method ?? "GET",
      headers: options.headers,
      body: options.body as BodyInit | undefined,
    });
    const text = await response.text();
    const json = text ? JSON.parse(text) : null;
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    return { status: response.status, json, headers };
  }
  return requestJsonViaHttp(url, options);
};

describe("createMockC64Server", () => {
  let server: Awaited<ReturnType<typeof createMockC64Server>>;

  beforeEach(async () => {
    server = await createMockC64Server(
      {
        Audio: {
          Volume: "0 dB",
          Mode: { value: "Auto", options: ["Auto", "Manual"] },
        },
      },
      {
        Audio: {
          Volume: { options: ["0 dB", "6 dB"], details: { min: 0, max: 10 } },
        },
      },
    );
  });

  afterEach(async () => {
    await server.close();
  });

  it("responds to info and version endpoints", async () => {
    const info = await requestJson(`${server.baseUrl}/v1/info`);
    expect(info.status).toBe(200);
    expect(info.json.product).toBe("C64 Ultimate");

    const version = await requestJson(`${server.baseUrl}/v1/version`);
    expect(version.json.version).toBe("3.12.0");
  });

  it("handles config reads and writes", async () => {
    const list = await requestJson(`${server.baseUrl}/v1/configs`);
    expect(list.json.categories).toContain("Audio");

    const category = await requestJson(`${server.baseUrl}/v1/configs/Audio`);
    expect(category.json.Audio.items.Volume.selected).toBe("0 dB");
    expect(category.json.Audio.items.Volume.details.min).toBe(0);

    const update = await requestJson(`${server.baseUrl}/v1/configs/Audio/Volume?value=6`, { method: "PUT" });
    expect(update.status).toBe(200);

    const item = await requestJson(`${server.baseUrl}/v1/configs/Audio/Volume`);
    expect(item.json.Audio.items.Volume.selected).toBe("6");

    const post = await requestJson(`${server.baseUrl}/v1/configs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ Audio: { Volume: "3" } }),
    });
    expect(post.status).toBe(200);

    const updated = await requestJson(`${server.baseUrl}/v1/configs/Audio/Volume`);
    expect(updated.json.Audio.items.Volume.selected).toBe("3");

    await requestJson(`${server.baseUrl}/v1/configs:reset_to_default`, {
      method: "PUT",
    });
    const reset = await requestJson(`${server.baseUrl}/v1/configs/Audio/Volume`);
    expect(reset.json.Audio.items.Volume.selected).toBe("0 dB");
  });

  it("answers the category wildcard with every category's values in one response", async () => {
    const all = await requestJson(`${server.baseUrl}/v1/configs/*`);
    expect(all.status).toBe(200);
    expect(all.json).toEqual({ Audio: { Volume: "0 dB", Mode: "Auto" }, errors: [] });
  });

  it("manages drives and mounts", async () => {
    const drives = await requestJson(`${server.baseUrl}/v1/drives`);
    expect(drives.json.drives[0].a.enabled).toBe(true);

    await requestJson(`${server.baseUrl}/v1/drives/a:off`, { method: "PUT" });
    const off = await requestJson(`${server.baseUrl}/v1/drives`);
    expect(off.json.drives[0].a.enabled).toBe(false);

    await requestJson(`${server.baseUrl}/v1/drives/a:on`, { method: "PUT" });
    await requestJson(`${server.baseUrl}/v1/drives/a:mount?image=disks/demo.d64`, { method: "PUT" });
    const mounted = await requestJson(`${server.baseUrl}/v1/drives`);
    expect(mounted.json.drives[0].a.image_file).toBe("demo.d64");
    expect(mounted.json.drives[0].a.image_path).toBe("/disks");

    await requestJson(`${server.baseUrl}/v1/drives/a:remove`, {
      method: "PUT",
    });
    const removed = await requestJson(`${server.baseUrl}/v1/drives`);
    expect(removed.json.drives[0].a.image_file).toBeUndefined();

    await requestJson(`${server.baseUrl}/v1/drives/b:mount`, {
      method: "POST",
    });
    const upload = await requestJson(`${server.baseUrl}/v1/drives`);
    expect(upload.json.drives[1].b.image_file).toBe("upload.d64");
  });

  it("records sidplay requests and memory reads", async () => {
    const body = Buffer.from("sid-data");
    const sidplay = await requestJson(`${server.baseUrl}/v1/runners:sidplay`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body,
    });
    expect(sidplay.status).toBe(200);
    expect(server.sidplayRequests).toHaveLength(1);
    expect(server.sidplayRequests[0].body.toString()).toBe("sid-data");

    const mem = await requestJson(`${server.baseUrl}/v1/machine:readmem?address=00C6&length=2`);
    expect(mem.json.data).toHaveLength(2);
  });

  it("supports debug register reads and writes", async () => {
    const initial = await requestJson(`${server.baseUrl}/v1/machine:debugreg`);
    expect(initial.status).toBe(200);
    expect(initial.json.value).toBe("0");

    const updated = await requestJson(`${server.baseUrl}/v1/machine:debugreg?value=2A`, { method: "PUT" });
    expect(updated.status).toBe(200);
    expect(updated.json.value).toBe("2A");

    const reread = await requestJson(`${server.baseUrl}/v1/machine:debugreg`);
    expect(reread.json.value).toBe("2A");
  });

  it("supports file metadata and disk image creation endpoints", async () => {
    const info = await requestJson(`${server.baseUrl}/v1/files/%2FFlash%2Froms%2F1541.rom:info`);
    expect(info.status).toBe(200);
    expect(info.json.files.filename).toBe("1541.rom");
    expect(info.json.files.extension).toBe("ROM");

    const create = await requestJson(
      `${server.baseUrl}/v1/files/%2FUSB2%2Ftest-data%2Fprobe.d81:create_d81?diskname=PROBE`,
      {
        method: "PUT",
      },
    );
    expect(create.status).toBe(200);

    const createdInfo = await requestJson(`${server.baseUrl}/v1/files/%2FUSB2%2Ftest-data%2Fprobe.d81:info`);
    expect(createdInfo.status).toBe(200);
    expect(createdInfo.json.files.filename).toBe("probe.d81");
    expect(createdInfo.json.files.size).toBe(819200);
  });

  it("supports preflight requests", async () => {
    const options = await requestJson(`${server.baseUrl}/v1/info`, {
      method: "OPTIONS",
    });
    expect(options.status).toBe(204);
  });

  it("supports reachability toggles", async () => {
    server.setReachable(false);
    const unreachable = await requestJson(`${server.baseUrl}/v1/info`);
    expect(unreachable.status).toBe(503);
    server.setReachable(true);
    const reachable = await requestJson(`${server.baseUrl}/v1/info`);
    expect(reachable.status).toBe(200);
  });

  it("supports authentication failure mode", async () => {
    server.setFaultMode("auth");
    const response = await requestJson(`${server.baseUrl}/v1/info`);
    expect(response.status).toBe(401);
    server.setFaultMode("none");
  });

  it("supports refused connections", async () => {
    server.setFaultMode("refused");
    await expect(requestJsonViaHttp(`${server.baseUrl}/v1/info`)).rejects.toBeTruthy();
    server.setFaultMode("none");
  });

  it("supports slow and timeout response modes", async () => {
    server.setFaultMode("slow");
    server.setLatencyMs(50);
    const slowStart = Date.now();
    await requestJson(`${server.baseUrl}/v1/info`);
    const slowElapsed = Date.now() - slowStart;
    expect(slowElapsed).toBeGreaterThanOrEqual(40);

    server.setFaultMode("timeout");
    server.setLatencyMs(null);
    const timeoutStart = Date.now();
    await requestJson(`${server.baseUrl}/v1/info`);
    const timeoutElapsed = Date.now() - timeoutStart;
    expect(timeoutElapsed).toBeGreaterThanOrEqual(1400);
    expect(timeoutElapsed).toBeLessThan(5000);
    server.setFaultMode("none");
  });

  it("does not hold later requests behind one the app gave up on, as a device that never got it would not", async () => {
    server.setFaultMode("timeout");
    server.setLatencyMs(null);
    await new Promise<void>((resolve) => {
      const parsed = new URL(`${server.baseUrl}/v1/info`);
      const req = http.request({ hostname: parsed.hostname, port: parsed.port, path: parsed.pathname });
      req.on("error", () => resolve());
      req.end();
      setTimeout(() => {
        req.destroy();
        resolve();
      }, 100);
    });
    server.setFaultMode("none");

    const start = Date.now();
    await requestJson(`${server.baseUrl}/v1/info`);
    expect(Date.now() - start).toBeLessThan(700);
  });

  it("defaults to fast timing mode and can switch back to realistic timing", async () => {
    expect(server.getTimingMode()).toBe("fast");

    const fastStart = Date.now();
    await requestJson(`${server.baseUrl}/v1/drives/a:mount?image=disks/demo.d64`, { method: "PUT" });
    const fastElapsed = Date.now() - fastStart;

    server.setTimingMode("realistic");
    expect(server.getTimingMode()).toBe("realistic");

    const realisticStart = Date.now();
    await requestJson(`${server.baseUrl}/v1/drives/a:mount?image=disks/demo.d64`, { method: "PUT" });
    const realisticElapsed = Date.now() - realisticStart;

    expect(fastElapsed).toBeLessThan(250);
    expect(realisticElapsed).toBeGreaterThan(700);
  });

  it("serializes concurrent requests through the shared timing queue", async () => {
    const firstRequestCount = server.requests.length;

    await Promise.all([
      requestJson(`${server.baseUrl}/v1/info`),
      requestJson(`${server.baseUrl}/v1/configs`),
      requestJson(`${server.baseUrl}/v1/drives`),
    ]);

    const recentRequests = server.requests
      .slice(firstRequestCount)
      .sort((left, right) => left.requestId - right.requestId);
    expect(recentRequests).toHaveLength(3);
    expect(recentRequests.map((entry) => entry.timingClass)).toEqual(["infoRead", "configsListRead", "driveListRead"]);
    expect(recentRequests.every((entry) => entry.plannedDelayMs > 0)).toBe(true);
    expect(recentRequests.every((entry) => entry.startedProcessingAtMs !== null && entry.completedAtMs !== null)).toBe(
      true,
    );
    expect((recentRequests[1].startedProcessingAtMs ?? 0) >= (recentRequests[0].completedAtMs ?? 0)).toBe(true);
    expect((recentRequests[2].startedProcessingAtMs ?? 0) >= (recentRequests[1].completedAtMs ?? 0)).toBe(true);
  });

  it("syncs drive state when configs update", async () => {
    // Drive A enabled check
    await requestJson(`${server.baseUrl}/v1/configs/Drive%20A%20Settings/Drive?value=Disabled`, { method: "PUT" });
    let drives = await requestJson(`${server.baseUrl}/v1/drives`);
    expect(drives.json.drives[0].a.enabled).toBe(false);

    // SoftIEC
    await requestJson(`${server.baseUrl}/v1/configs/SoftIEC%20Drive%20Settings/IEC%20Drive?value=Enabled`, {
      method: "PUT",
    });
    drives = await requestJson(`${server.baseUrl}/v1/drives`);
    expect(drives.json.drives[2]["IEC Drive"].enabled).toBe(true);

    // Batch update
    await requestJson(`${server.baseUrl}/v1/configs`, {
      method: "POST",
      body: JSON.stringify({
        "Drive B Settings": { Drive: "Disabled" },
        "Printer Settings": { "IEC printer": "Enabled" },
      }),
    });
    drives = await requestJson(`${server.baseUrl}/v1/drives`);
    expect(drives.json.drives[1].b.enabled).toBe(false);
    expect(drives.json.drives[3]["Printer Emulation"].enabled).toBe(true);
  });

  describe("route overrides", () => {
    it("answers a matching route with the given status and JSON body, and leaves other routes alone", async () => {
      server.setRouteOverrides([
        {
          method: "PUT",
          pathPattern: /^\/v1\/streams\/[^/]+:start$/,
          status: 500,
          json: { errors: ["No Operational Network Interface"] },
        },
      ]);

      const start = await requestJson(`${server.baseUrl}/v1/streams/vic:start?ip=239.0.1.64:11000`, { method: "PUT" });
      expect(start.status).toBe(500);
      expect(start.json).toEqual({ errors: ["No Operational Network Interface"] });
      expect(start.headers["content-type"]).toContain("application/json");

      const info = await requestJson(`${server.baseUrl}/v1/info`);
      expect(info.status).toBe(200);
      expect(info.json.product).toBe("C64 Ultimate");
    });

    it("answers with no body and no content type when the override has none, as a firmware without the route does", async () => {
      server.setRouteOverrides([{ pathPattern: /^\/v1\/machine:input$/, status: 404 }]);

      const response = await requestJson(`${server.baseUrl}/v1/machine:input`);
      expect(response.status).toBe(404);
      expect(response.json).toBeNull();
      expect(response.headers["content-type"]).toBeUndefined();
      expect(response.headers["access-control-allow-origin"]).toBe("*");
    });

    it("serves an HTML page when the override has one, and stops overriding once the list is cleared", async () => {
      server.setRouteOverrides([{ pathPattern: /^\/v1\/info$/, status: 200, html: "<html>router</html>" }]);

      const page = await requestJsonViaHttp(`${server.baseUrl}/v1/info`);
      expect(page.status).toBe(200);
      expect(page.headers["content-type"]).toBe("text/html");
      expect(page.json).toBe("<html>router</html>");

      server.setRouteOverrides([]);
      const info = await requestJson(`${server.baseUrl}/v1/info`);
      expect(info.json.product).toBe("C64 Ultimate");
    });
  });

  it("handles server close redundantly", async () => {
    await server.close();
    await expect(server.close()).resolves.toBeUndefined();
  });
});
