/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import * as http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { getMockConfigPayload, setMockConfigLoader } from "../../src/lib/mock/mockConfig.js";
import { loadConfigYaml } from "../../src/lib/mock/mockConfigLoader.node.js";
import {
  loadMockTimingProfile,
  resolveMockTimingClassId,
  resolveMockTimingDelayMs,
  type MockTimingMode,
} from "./mockTimingProfile";
import { solidPng } from "./solidPng";
import { startMockIdentService, type MockIdentService } from "./mockIdentService";
import {
  counterAddressFor,
  playCallRateOnPal,
  psidLoadAddress,
  SidPlayerSimulation,
  type SidPlayerSimulationOptions,
} from "./sidPlayerSimulation";

// Set the full YAML loader for tests
setMockConfigLoader(loadConfigYaml);

export interface MockC64Server {
  baseUrl: string;
  close: () => Promise<void>;
  requests: MockRequestRecord[];
  sidplayRequests: Array<{
    method: string;
    url: string;
    headers: Record<string, string | string[] | undefined>;
    body: Buffer;
  }>;
  getState: () => CategoryState;
  resetState: () => void;
  setReachable: (reachable: boolean) => void;
  /** Plugs the Ethernet cable of the device in or out. Pulling it ends the streams that use it. */
  setEthernetLink: (up: boolean) => void;
  setFaultMode: (mode: FaultMode) => void;
  /** Replaces the route overrides; an override answers matching requests before any built-in route does. */
  setRouteOverrides: (overrides: readonly MockRouteOverride[]) => void;
  setLatencyMs: (ms: number | null) => void;
  setTimingMode: (mode: MockTimingMode) => void;
  isReachable: () => boolean;
  getFaultMode: () => FaultMode;
  getTimingMode: () => MockTimingMode;
  /** Keyboard events posted to `/v1/machine:input`, in order. */
  machineInputEvents: Array<{ inputs: string[]; transition: string }>;
  /** The simulated SID player, when the server was created with `sidPlayer: true`. */
  sidPlayer: SidPlayerSimulation | null;
  /** The ident service on loopback, when the server was created with `ident`; null as on a stock C64 Ultimate. */
  ident: MockIdentService | null;
}

export type MockC64ServerOptions = {
  timingMode?: MockTimingMode;
  /**
   * What `/v1/info` answers, merged over the C64 Ultimate defaults.
   *
   * The one that matters is `core_version`: the firmware returns it only for integrated Ultimate
   * 64-family computers, and `deriveDeviceCapabilities` reads its presence as the runtime marker
   * for streaming and power-off. Passing `{ product: "Ultimate II+L", core_version: null }` is how
   * a spec puts the app in front of a cartridge, which is the only device on which the capability
   * gates are ever unmet.
   */
  deviceInfo?: Partial<
    Record<"product" | "firmware_version" | "core_version" | "hostname" | "unique_id", string | null>
  >;
  /**
   * Config categories this device does not serve.
   *
   * A cartridge has no "Data Streams" category, and that absence is what
   * `detectStreamingFromConfig` reads. Dropping `core_version` alone is not enough to model one:
   * the config signal is the more precise of the two and overrides it, so a mock that kept the
   * category still reported a device that streams.
   */
  omitConfigCategories?: readonly string[];
  /**
   * Model the Ultimate's SID player behind readmem, machine:input and CPU Speed (see
   * sidPlayerSimulation.ts), so remote fast forward and seeking can run against this server.
   */
  sidPlayer?: boolean | SidPlayerSimulationOptions;
  /**
   * False for a machine that takes no key input, as the Ultimate-II+(L): machine:input answers 501.
   * Its SID player is then driven through writemem, which this server applies to the simulation.
   */
  keyInput?: boolean;
  /**
   * Run the ident service (UDP, answering `json<token>` requests with the device's identity). Off by default,
   * as on a stock C64 Ultimate, whose firmware ships with the ident service disabled. `passwordProtected` adds
   * `password_protected: true` to the answer, as the firmware does when a network password is set.
   */
  ident?: boolean | { port?: number; passwordProtected?: boolean };
  /** False for a device without an Ethernet cable: a start over Ethernet answers 503. */
  ethernetLink?: boolean;
  /** `unsupported` is a device without the Wi-Fi stream block (501), `missing` one with older firmware (404). */
  wifiStreams?: "supported" | "unsupported" | "missing";
  /** Address of another receiver that has the Wi-Fi streams when the server starts. */
  wifiStreamsHeldBy?: string;
  /** Fails a Wi-Fi start as the firmware does when its stream block does not answer: the running stream has ended by then. */
  wifiStartFails?: boolean;
  /** False for firmware that cannot take a screenshot. */
  screenshot?: boolean;
};

export type MockRequestRecord = {
  requestId: number;
  method: string;
  url: string;
  timingClass: string;
  plannedDelayMs: number;
  receivedAtMs: number;
  startedProcessingAtMs: number | null;
  completedAtMs: number | null;
};

export type FaultMode = "none" | "timeout" | "refused" | "auth" | "slow";

/**
 * A fixed answer for one route. `json` is sent as an application/json body and `html` as a
 * text/html page, as a router would answer. With neither, the response has no body and no content
 * type, which is how a firmware without the route answers.
 */
export type MockRouteOverride = {
  method?: string;
  pathPattern: RegExp;
  status: number;
  json?: unknown;
  html?: string;
};

export type ConfigItemState = {
  value: string | number;
  options?: string[];
  details?: {
    min?: number;
    max?: number;
    format?: string;
    presets?: string[];
  };
};

export type CategoryState = Record<string, Record<string, ConfigItemState>>;

export type ItemDetails = {
  options?: string[];
  details?: {
    min?: number;
    max?: number;
    format?: string;
    presets?: string[];
  };
};

export type ItemDetailsState = Record<string, Record<string, ItemDetails>>;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/**
 * Convert the mock config payload from YAML into the internal state format
 */
const buildStateFromYaml = async (): Promise<CategoryState> => {
  const payload = await getMockConfigPayload();
  const state: CategoryState = {};

  Object.entries(payload.categories).forEach(([categoryName, items]) => {
    state[categoryName] = {};
    Object.entries(items).forEach(([itemName, item]) => {
      state[categoryName][itemName] = {
        value: item.value,
        options: item.options,
        details: item.details,
      };
    });
  });

  return state;
};

const normalizeInitialState = (initial: Record<string, Record<string, string | number | ConfigItemState>>) => {
  const normalized: CategoryState = {};
  Object.entries(initial).forEach(([category, items]) => {
    const nextItems: Record<string, ConfigItemState> = {};
    Object.entries(items).forEach(([name, entry]) => {
      if (typeof entry === "object" && entry !== null && "value" in entry) {
        nextItems[name] = entry as ConfigItemState;
      } else {
        nextItems[name] = { value: entry as string | number };
      }
    });
    normalized[category] = nextItems;
  });
  return normalized;
};

const DEFAULT_DEVICE_INFO = {
  product: "C64 Ultimate",
  firmware_version: "3.12.0",
  fpga_version: "1.0.0",
  core_version: "1.0.0",
  hostname: "c64u",
  unique_id: "TEST-123",
};

export async function createMockC64Server(
  initial: Record<string, Record<string, string | number | ConfigItemState>> = {},
  itemDetails: ItemDetailsState = {},
  options: MockC64ServerOptions = {},
): Promise<MockC64Server> {
  const timingProfile = await loadMockTimingProfile();
  const requests: MockRequestRecord[] = [];
  const sidplayRequests: Array<{
    method: string;
    url: string;
    headers: Record<string, string | string[] | undefined>;
    body: Buffer;
  }> = [];
  let reachable = true;
  let faultMode: FaultMode = "none";
  let routeOverrides: readonly MockRouteOverride[] = [];
  const machineInputEvents: Array<{ inputs: string[]; transition: string }> = [];
  const sidPlayer = options.sidPlayer
    ? new SidPlayerSimulation({ startsInPlayer: false, ...(options.sidPlayer === true ? {} : options.sidPlayer) })
    : null;
  const keyInput = options.keyInput ?? true;
  let ethernetLink = options.ethernetLink !== false;
  const wifiStreams = options.wifiStreams ?? "supported";
  const encodingOf = (stream: string, link: string): string => {
    if (stream === "audio") return link === "wifi" ? "rice" : "pcm";
    return link === "wifi" ? "context" : "raw";
  };
  const runningStreams = new Map<string, Record<"stream" | "interface" | "source_ip" | "ip" | "encoding", string>>();
  if (options.wifiStreamsHeldBy) {
    for (const [stream, port] of Object.entries({ video: 11000, audio: 11001 })) {
      const ip = `${options.wifiStreamsHeldBy}:${port}`;
      runningStreams.set(`${stream}/wifi`, {
        stream,
        interface: "wifi",
        source_ip: "127.0.0.1",
        ip,
        encoding: encodingOf(stream, "wifi"),
      });
    }
  }
  let latencyMs: number | null = null;
  let timingMode: MockTimingMode = options.timingMode ?? "fast";
  let responseQueue = Promise.resolve();
  let requestSequence = 0;
  // Increments each time the jiffy clock address is read, so liveness checks
  // see an advancing clock and treat the machine as healthy.
  let jiffyCallCount = 0;

  // Use YAML as source of truth if no initial state provided
  const yamlState = Object.keys(initial).length === 0 ? await buildStateFromYaml() : {};
  const allDefaults = Object.keys(initial).length === 0 ? yamlState : normalizeInitialState(initial);
  const omitted = new Set(options.omitConfigCategories ?? []);
  const defaults: CategoryState = Object.fromEntries(
    Object.entries(allDefaults).filter(([category]) => !omitted.has(category)),
  );
  let state: CategoryState = clone(defaults);
  const driveState: Record<
    "a" | "b" | "softiec" | "printer",
    {
      enabled: boolean;
      bus_id: number;
      type?: string;
      image_file?: string;
      image_path?: string;
      last_error?: string;
      partitions?: Array<{ id: number; path: string }>;
    }
  > = {
    a: { enabled: true, bus_id: 8, type: "1541" },
    b: { enabled: true, bus_id: 9, type: "1541" },
    softiec: {
      enabled: false,
      bus_id: 11,
      type: "DOS emulation",
      last_error: "73,U64IEC ULTIMATE DOS V1.1,00,00",
      partitions: [{ id: 0, path: "/USB0/" }],
    },
    printer: { enabled: false, bus_id: 4 },
  };

  const toDriveStateKey = (value: string): keyof typeof driveState | null => {
    const normalized = decodeURIComponent(value).trim().toLowerCase();
    if (normalized === "a" || normalized === "b" || normalized === "softiec" || normalized === "printer") {
      return normalized;
    }
    if (normalized === "iec drive" || normalized === "soft iec drive") return "softiec";
    if (normalized === "printer emulation") return "printer";
    return null;
  };

  const parseEnabledValue = (value: unknown) =>
    String(value ?? "")
      .trim()
      .toLowerCase() === "enabled";
  const parseNumericValue = (value: unknown) => {
    const numeric = Number(String(value ?? "").trim());
    return Number.isFinite(numeric) ? numeric : null;
  };

  const syncDriveStateFromConfig = (category: string, item: string, value: unknown) => {
    if (category === "Drive A Settings") {
      if (item === "Drive") driveState.a.enabled = parseEnabledValue(value);
      if (item === "Drive Bus ID") {
        const numeric = parseNumericValue(value);
        if (numeric !== null) driveState.a.bus_id = numeric;
      }
      if (item === "Drive Type") driveState.a.type = String(value);
    }
    if (category === "Drive B Settings") {
      if (item === "Drive") driveState.b.enabled = parseEnabledValue(value);
      if (item === "Drive Bus ID") {
        const numeric = parseNumericValue(value);
        if (numeric !== null) driveState.b.bus_id = numeric;
      }
      if (item === "Drive Type") driveState.b.type = String(value);
    }
    if (category === "SoftIEC Drive Settings") {
      if (item === "IEC Drive") driveState.softiec.enabled = parseEnabledValue(value);
      if (item === "Soft Drive Bus ID") {
        const numeric = parseNumericValue(value);
        if (numeric !== null) driveState.softiec.bus_id = numeric;
      }
    }
    if (category === "Printer Settings") {
      if (item === "IEC printer") driveState.printer.enabled = parseEnabledValue(value);
      if (item === "Bus ID") {
        const numeric = parseNumericValue(value);
        if (numeric !== null) driveState.printer.bus_id = numeric;
      }
    }
  };

  const syncAllDriveStateFromConfig = () => {
    const pairs: Array<[string, string]> = [
      ["Drive A Settings", "Drive"],
      ["Drive A Settings", "Drive Bus ID"],
      ["Drive A Settings", "Drive Type"],
      ["Drive B Settings", "Drive"],
      ["Drive B Settings", "Drive Bus ID"],
      ["Drive B Settings", "Drive Type"],
      ["SoftIEC Drive Settings", "IEC Drive"],
      ["SoftIEC Drive Settings", "Soft Drive Bus ID"],
      ["Printer Settings", "IEC printer"],
      ["Printer Settings", "Bus ID"],
    ];
    pairs.forEach(([category, item]) => {
      const value = state[category]?.[item]?.value;
      if (value === undefined) return;
      syncDriveStateFromConfig(category, item, value);
    });
  };

  syncAllDriveStateFromConfig();
  let debugRegisterValue = "0";
  const fileState = new Map<
    string,
    {
      size: number;
      extension: string;
      filename: string;
      path: string;
    }
  >();

  const upsertFileState = (rawPath: string, size: number) => {
    const normalizedPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
    const pathParts = normalizedPath.split("/").filter(Boolean);
    const filename = pathParts[pathParts.length - 1] ?? "";
    const filenameParts = filename.split(".");
    const extension = filename.includes(".") ? (filenameParts[filenameParts.length - 1]?.toUpperCase() ?? "") : "";
    const entry = {
      size,
      extension,
      filename,
      path: normalizedPath,
    };
    fileState.set(normalizedPath, entry);
    return entry;
  };

  const ensureFileState = (rawPath: string) => {
    const normalizedPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
    const existing = fileState.get(normalizedPath);
    if (existing) return existing;
    const normalizedParts = normalizedPath.split(".");
    const extension = normalizedParts[normalizedParts.length - 1]?.toLowerCase() ?? "";
    const sizeByExtension: Record<string, number> = {
      rom: 16384,
      d64: 174848,
      d71: 349696,
      d81: 819200,
      dnp: 1064960,
    };
    return upsertFileState(normalizedPath, sizeByExtension[extension] ?? 4096);
  };
  const sockets = new Set<import("node:net").Socket>();

  const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? "GET";
    const url = req.url ?? "/";
    const parsed = new URL(url, "http://127.0.0.1");
    const requestId = ++requestSequence;
    const requestRecord: MockRequestRecord = {
      requestId,
      method,
      url,
      timingClass: resolveMockTimingClassId(timingProfile, method, parsed.pathname),
      plannedDelayMs: 0,
      receivedAtMs: Date.now(),
      startedProcessingAtMs: null,
      completedAtMs: null,
    };
    requests.push(requestRecord);

    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
      "Access-Control-Allow-Headers": "*",
    };

    const respond = (handler: () => void) => {
      if (faultMode === "refused") {
        requestRecord.completedAtMs = Date.now();
        req.socket.destroy();
        return;
      }
      const delayMs = resolveMockTimingDelayMs({
        profile: timingProfile,
        method,
        pathname: parsed.pathname,
        requestSequence: requestId,
        faultMode,
        timingMode,
        latencyOverrideMs: latencyMs,
      });
      requestRecord.plannedDelayMs = delayMs;
      responseQueue = responseQueue.then(
        () =>
          new Promise<void>((resolve) => {
            const run = () => {
              res.off("close", abandon);
              requestRecord.startedProcessingAtMs = Date.now();
              if (!res.writableEnded) {
                handler();
              }
              requestRecord.completedAtMs = Date.now();
              resolve();
            };
            // A client that gave up stops holding the queue: the device it stands for never got
            // the request, so later requests are not delayed behind it.
            const abandon = () => {
              clearTimeout(timer);
              requestRecord.completedAtMs = Date.now();
              resolve();
            };
            let timer: ReturnType<typeof setTimeout> | undefined;
            if (res.destroyed) {
              abandon();
            } else if (delayMs > 0) {
              res.once("close", abandon);
              timer = setTimeout(run, delayMs);
            } else {
              run();
            }
          }),
      );
    };

    const sendJson = (status: number, body: any) => {
      respond(() => {
        res.statusCode = status;
        res.setHeader("Content-Type", "application/json");
        Object.entries(corsHeaders).forEach(([key, value]) => res.setHeader(key, value));
        res.end(JSON.stringify(body));
      });
    };

    const sendPng = (body: Buffer) => {
      respond(() => {
        res.statusCode = 200;
        res.setHeader("Content-Type", "image/png");
        Object.entries(corsHeaders).forEach(([key, value]) => res.setHeader(key, value));
        res.end(body);
      });
    };

    if (method === "OPTIONS") {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    const routeOverride = routeOverrides.find(
      (override) => (override.method ?? method) === method && override.pathPattern.test(parsed.pathname),
    );
    if (routeOverride) {
      if (routeOverride.json !== undefined) return sendJson(routeOverride.status, routeOverride.json);
      return respond(() => {
        res.statusCode = routeOverride.status;
        Object.entries(corsHeaders).forEach(([key, value]) => res.setHeader(key, value));
        if (routeOverride.html !== undefined) res.setHeader("Content-Type", "text/html");
        res.end(routeOverride.html);
      });
    }

    if (!reachable) {
      return sendJson(503, { errors: ["Device unreachable"] });
    }

    if (faultMode === "auth") {
      return sendJson(401, { errors: ["Unauthorized"] });
    }

    if (method === "GET" && parsed.pathname === "/v1/info") {
      const info: Record<string, unknown> = {
        ...DEFAULT_DEVICE_INFO,
        ...(options.deviceInfo ?? {}),
        errors: [],
      };
      // A null override REMOVES the field, which is what a cartridge does with `core_version`.
      // Sending `core_version: null` instead would still be a field, and the capability model reads
      // presence, so the device would have kept every U64-family feature.
      for (const [key, value] of Object.entries(options.deviceInfo ?? {})) {
        if (value === null) delete info[key];
      }
      return sendJson(200, info);
    }

    if (method === "GET" && parsed.pathname === "/v1/version") {
      return sendJson(200, { version: "3.12.0", errors: [] });
    }

    if (method === "GET" && parsed.pathname === "/v1/drives") {
      return sendJson(200, {
        drives: [
          { a: { ...driveState.a } },
          { b: { ...driveState.b } },
          { "IEC Drive": { ...driveState.softiec } },
          {
            "Printer Emulation": {
              enabled: driveState.printer.enabled,
              bus_id: driveState.printer.bus_id,
            },
          },
        ],
        errors: [],
      });
    }

    // machine:input REST relay (keyboard/joystick). A 200 here makes the app
    // resolve the "full" capability tier so the Remote Input joystick relay and
    // the full on-screen keyboard are enabled.
    if (parsed.pathname === "/v1/machine:input" && !keyInput) {
      return sendJson(501, { errors: ["Not implemented on this architecture"] });
    }
    if (parsed.pathname === "/v1/machine:input" && (method === "POST" || method === "PUT")) {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk;
      });
      req.on("end", () => {
        let payload: { events?: Array<Record<string, unknown>> } = {};
        try {
          payload = body ? JSON.parse(body) : {};
        } catch (error) {
          sendJson(400, { errors: [`Invalid machine:input body: ${(error as Error).message}`] });
          return;
        }
        for (const event of payload.events ?? []) {
          if (event.kind === "release_all") sidPlayer?.releaseAll();
          if (event.kind !== "keyboard") continue;
          const inputs = (event.inputs as string[]) ?? [];
          const transition = String(event.transition);
          machineInputEvents.push({ inputs, transition });
          for (const key of inputs) {
            if (transition === "press") sidPlayer?.pressKey(key);
            if (transition === "release") sidPlayer?.releaseKey(key);
          }
        }
        sendJson(200, {
          keyboard: { inputs: sidPlayer?.heldKeys ?? [] },
          joysticks: [
            { port: 1, inputs: [] },
            { port: 2, inputs: [] },
          ],
          errors: [],
        });
      });
      return;
    }
    if (parsed.pathname === "/v1/machine:input" && method === "GET") {
      return sendJson(200, {
        keyboard: { inputs: sidPlayer?.heldKeys ?? [] },
        joysticks: [
          { port: 1, inputs: [] },
          { port: 2, inputs: [] },
        ],
        errors: [],
      });
    }

    if (
      method === "PUT" &&
      [
        "/v1/machine:reset",
        "/v1/machine:reboot",
        "/v1/machine:pause",
        "/v1/machine:resume",
        "/v1/machine:poweroff",
        "/v1/machine:menu_button",
        "/v1/configs:save_to_flash",
        "/v1/configs:load_from_flash",
        "/v1/configs:reset_to_default",
      ].includes(parsed.pathname)
    ) {
      if (parsed.pathname === "/v1/configs:reset_to_default") {
        state = clone(defaults);
        syncAllDriveStateFromConfig();
      }
      if (parsed.pathname === "/v1/machine:pause") sidPlayer?.setPaused(true);
      if (parsed.pathname === "/v1/machine:resume") sidPlayer?.setPaused(false);
      if (parsed.pathname === "/v1/machine:reset" || parsed.pathname === "/v1/machine:reboot") sidPlayer?.leavePlayer();
      return sendJson(200, { errors: [] });
    }

    if (parsed.pathname === "/v1/machine:debugreg") {
      if (method === "GET") {
        return sendJson(200, { value: debugRegisterValue, errors: [] });
      }
      if (method === "PUT") {
        debugRegisterValue = parsed.searchParams.get("value") ?? debugRegisterValue;
        return sendJson(200, { value: debugRegisterValue, errors: [] });
      }
    }

    const drivePowerOrResetMatch = parsed.pathname.match(/^\/v1\/drives\/([^/]+):(on|off|reset)$/);
    if (method === "PUT" && drivePowerOrResetMatch) {
      const driveKey = toDriveStateKey(drivePowerOrResetMatch[1]);
      if (!driveKey) {
        return sendJson(404, { errors: ["Drive not found"] });
      }
      const action = drivePowerOrResetMatch[2];
      if (action === "on") {
        driveState[driveKey].enabled = true;
      }
      if (action === "off") {
        driveState[driveKey].enabled = false;
      }
      if (action === "reset" && driveKey === "softiec") {
        delete driveState.softiec.last_error;
      }
      return sendJson(200, { errors: [] });
    }

    if (method === "PUT" && parsed.pathname.match(/^\/v1\/drives\/[ab]:set_mode$/)) {
      const driveKey = parsed.pathname.includes("/a:") ? "a" : "b";
      const mode = parsed.searchParams.get("mode");
      if (mode) {
        driveState[driveKey].type = mode;
      }
      return sendJson(200, { errors: [] });
    }

    const driveMountMatch = parsed.pathname.match(/^\/v1\/drives\/([ab]):mount$/);
    if (driveMountMatch && (method === "PUT" || method === "POST")) {
      const driveKey = driveMountMatch[1] as "a" | "b";
      if (method === "PUT") {
        const image = parsed.searchParams.get("image");
        if (!image) return sendJson(400, { errors: ["Missing image"] });
        const normalized = image.startsWith("/") ? image : `/${image}`;
        const parts = normalized.split("/").filter(Boolean);
        driveState[driveKey].image_file = parts[parts.length - 1];
        driveState[driveKey].image_path = parts.length > 1 ? `/${parts.slice(0, -1).join("/")}` : "/";
      } else {
        driveState[driveKey].image_file = "upload.d64";
        driveState[driveKey].image_path = "/";
      }
      return sendJson(200, { errors: [] });
    }

    const driveRemoveMatch = parsed.pathname.match(/^\/v1\/drives\/([ab]):remove$/);
    if (driveRemoveMatch && method === "PUT") {
      const driveKey = driveRemoveMatch[1] as "a" | "b";
      delete driveState[driveKey].image_file;
      delete driveState[driveKey].image_path;
      return sendJson(200, { errors: [] });
    }

    if (parsed.pathname === "/v1/runners:sidplay" && (method === "POST" || method === "PUT")) {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      req.on("end", () => {
        sidplayRequests.push({
          method,
          url,
          headers: req.headers as Record<string, string | string[] | undefined>,
          body: Buffer.concat(chunks),
        });
        const body = Buffer.concat(chunks);
        const start = Math.max(body.indexOf("PSID"), body.indexOf("RSID"));
        const songNr = Number(parsed.searchParams.get("songnr") ?? "") || 0;
        if (sidPlayer && start >= 0) {
          const psid = new Uint8Array(body.subarray(start));
          sidPlayer.loadTune(
            playCallRateOnPal(psid, songNr || new DataView(psid.buffer, psid.byteOffset).getUint16(0x10)),
            counterAddressFor(psidLoadAddress(psid)),
          );
        } else {
          sidPlayer?.releaseAll();
          sidPlayer?.restart();
        }
        sendJson(200, { errors: [] });
      });
      return;
    }

    if (
      ["/v1/runners:modplay", "/v1/runners:load_prg", "/v1/runners:run_prg", "/v1/runners:run_crt"].includes(
        parsed.pathname,
      ) &&
      (method === "POST" || method === "PUT")
    ) {
      sidPlayer?.leavePlayer();
      return sendJson(200, { errors: [] });
    }

    if (parsed.pathname === "/v1/machine:writemem" && (method === "POST" || method === "PUT")) {
      const address = parseInt(parsed.searchParams.get("address") ?? "0", 16);
      const hex = parsed.searchParams.get("data");
      if (hex !== null) {
        sidPlayer?.writeMemory(
          address,
          Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16)),
        );
        return sendJson(200, { errors: [] });
      }
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      req.on("end", () => {
        sidPlayer?.writeMemory(address, new Uint8Array(Buffer.concat(chunks)));
        sendJson(200, { errors: [] });
      });
      return;
    }

    if (parsed.pathname === "/v1/machine:readmem" && method === "GET") {
      const length = Number(parsed.searchParams.get("length") || "1");
      const address = (parsed.searchParams.get("address") || "").toUpperCase();
      const data = sidPlayer
        ? Array.from(sidPlayer.readMemory(parseInt(address, 16), Math.max(1, length)))
        : new Array(Math.max(1, length)).fill(0);
      if (address === "00C6") {
        data[0] = 0;
      }
      // Simulate an advancing jiffy clock so liveness checks see a healthy machine.
      if (address === "00A2") {
        jiffyCallCount += 1;
        data[0] = jiffyCallCount & 0xff;
        data[1] = (jiffyCallCount >> 8) & 0xff;
        data[2] = (jiffyCallCount >> 16) & 0xff;
      }
      return sendJson(200, { data, errors: [] });
    }

    if (method === "GET" && parsed.pathname === "/v1/configs") {
      return sendJson(200, { categories: Object.keys(state), errors: [] });
    }

    if (method === "POST" && parsed.pathname === "/v1/configs") {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk;
      });
      req.on("end", () => {
        try {
          const payload = body ? (JSON.parse(body) as Record<string, Record<string, string | number>>) : {};
          Object.entries(payload).forEach(([category, items]) => {
            if (!state[category]) state[category] = {};
            Object.entries(items).forEach(([item, value]) => {
              const current = state[category][item] ?? { value };
              state[category][item] = { ...current, value };
              syncDriveStateFromConfig(category, item, value);
            });
          });
          sendJson(200, { errors: [] });
        } catch (error) {
          sendJson(400, { errors: [(error as Error).message] });
        }
      });
      return;
    }

    const catMatch = parsed.pathname.match(/^\/v1\/configs\/([^/]+)$/);
    if (method === "GET" && catMatch) {
      const category = decodeURIComponent(catMatch[1]);
      // A category this device does not have is a 404, the way a cartridge answers for "Data
      // Streams". Answering 200 with an empty item list instead is what let a mock that had been
      // told to omit the category still report a device that streams.
      if (category === "*") {
        // The firmware's category wildcard answers every category in one response, one flat value per item.
        const all: Record<string, unknown> = { errors: [] };
        Object.entries(state)
          .filter(([name]) => !omitted.has(name))
          .forEach(([name, entries]) => {
            all[name] = Object.fromEntries(Object.entries(entries).map(([item, entry]) => [item, entry.value]));
          });
        return sendJson(200, all);
      }
      if (omitted.has(category)) return sendJson(404, { errors: ["No such category"] });
      const items = state[category] ?? {};
      const details = itemDetails?.[category] ?? {};
      const payloadItems: Record<string, any> = {};
      Object.entries(items).forEach(([name, entry]) => {
        const itemDetail = details?.[name];
        payloadItems[name] = {
          selected: entry.value,
          options: entry.options ?? itemDetail?.options ?? [],
          details: entry.details ?? itemDetail?.details ?? undefined,
        };
      });
      return sendJson(200, {
        [category]: { items: payloadItems },
        errors: [],
      });
    }

    const itemMatch = parsed.pathname.match(/^\/v1\/configs\/([^/]+)\/([^/]+)$/);
    if (itemMatch) {
      const category = decodeURIComponent(itemMatch[1]);
      const item = decodeURIComponent(itemMatch[2]);
      if (omitted.has(category)) return sendJson(404, { errors: ["No such item"] });

      if (method === "PUT") {
        const value = parsed.searchParams.get("value");
        if (value === null) {
          return sendJson(400, { errors: ["Missing value"] });
        }
        if (!state[category]) state[category] = {};
        const current = state[category][item] ?? { value };
        state[category][item] = { ...current, value };
        syncDriveStateFromConfig(category, item, value);
        if (sidPlayer && category === "U64 Specific Settings" && (item === "CPU Speed" || item === "Turbo Control")) {
          // As on the machine: with Turbo Control Off the CPU runs at 1 MHz whatever CPU Speed says.
          const settings = state["U64 Specific Settings"];
          const turboOff = String(settings?.["Turbo Control"]?.value ?? "").trim() === "Off";
          sidPlayer.setCpuSpeedMhz(turboOff ? 1 : Number(String(settings?.["CPU Speed"]?.value ?? "1").trim()) || 1);
        }
        return sendJson(200, { errors: [] });
      }

      if (method === "GET") {
        const current = state[category]?.[item];
        const details = itemDetails?.[category]?.[item];
        return sendJson(200, {
          [category]: {
            items: {
              [item]: {
                selected: current?.value ?? "",
                options: current?.options ?? details?.options ?? [],
                details: current?.details ?? details?.details ?? undefined,
              },
            },
          },
          errors: [],
        });
      }
    }

    if (method === "GET" && parsed.pathname === "/v1/streams" && wifiStreams !== "missing") {
      return sendJson(200, { streams: [...runningStreams.values()], errors: [] });
    }

    if (method === "GET" && parsed.pathname === "/v1/machine:screenshot" && options.screenshot !== false) {
      return sendPng(solidPng(384, 272));
    }

    const streamMatch = parsed.pathname.match(/^\/v1\/streams\/([^/]+):(start|stop)(_wifi)?$/);
    if (method === "PUT" && streamMatch && !(streamMatch[3] && wifiStreams === "missing")) {
      const [, stream, action, wifi] = streamMatch;
      const link = wifi ? "wifi" : "ethernet";
      if (action === "stop") {
        runningStreams.delete(`${stream}/${link}`);
        return sendJson(200, { errors: [] });
      }
      if (wifi && wifiStreams === "unsupported") {
        return sendJson(501, { errors: ["The FPGA has no WiFi stream block"] });
      }
      if (!wifi && !ethernetLink) {
        return sendJson(503, { errors: ["Wired Ethernet link is down or has no IP address"] });
      }
      const ip = parsed.searchParams.get("ip");
      if (!ip) return sendJson(400, { errors: ["Function requires parameter ip"] });
      if (wifi && options.wifiStartFails) {
        runningStreams.delete(`${stream}/wifi`);
        return sendJson(500, { errors: ["Internal Error"] });
      }
      // Over Ethernet the C64 sends either the picture or the debug stream.
      if (link === "ethernet" && stream !== "audio") {
        runningStreams.delete(`${stream === "video" ? "debug" : "video"}/ethernet`);
      }
      runningStreams.set(`${stream}/${link}`, {
        stream,
        interface: link,
        source_ip: "127.0.0.1",
        ip,
        encoding: encodingOf(stream, link),
      });
      return sendJson(200, { errors: [] });
    }

    const fileInfoMatch = parsed.pathname.match(/^\/v1\/files\/(.+):info$/);
    if (method === "GET" && fileInfoMatch) {
      const decodedPath = decodeURIComponent(fileInfoMatch[1]);
      const entry = ensureFileState(decodedPath);
      return sendJson(200, {
        files: {
          path: entry.path,
          filename: entry.filename,
          size: entry.size,
          extension: entry.extension,
        },
        errors: [],
      });
    }

    const fileCreateMatch = parsed.pathname.match(/^\/v1\/files\/(.+):(create_d64|create_d71|create_d81|create_dnp)$/);
    if (method === "PUT" && fileCreateMatch) {
      const decodedPath = decodeURIComponent(fileCreateMatch[1]);
      const action = fileCreateMatch[2];
      const sizeByAction: Record<string, number> = {
        create_d64: 174848,
        create_d71: 349696,
        create_d81: 819200,
        create_dnp: 1064960,
      };
      upsertFileState(decodedPath, sizeByAction[action] ?? 4096);
      return sendJson(200, { errors: [] });
    }

    return sendJson(404, { errors: ["Not found"] });
  });

  server.on("connection", (socket: import("node:net").Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  const identOptions = typeof options.ident === "object" ? options.ident : {};
  const identity = { ...DEFAULT_DEVICE_INFO, ...(options.deviceInfo ?? {}) };
  const ident = options.ident
    ? await startMockIdentService(
        {
          product: identity.product ?? "",
          firmware_version: identity.firmware_version ?? "",
          fpga_version: identity.fpga_version ?? "",
          hostname: identity.hostname ?? "",
          menu_header: `*** ${identity.product ?? ""} ***`,
          unique_id: identity.unique_id,
          passwordProtected: identOptions.passwordProtected,
        },
        identOptions.port,
      )
    : null;

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("Unexpected server address");
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve({
        baseUrl,
        requests,
        sidplayRequests,
        getState: () => clone(state),
        resetState: () => {
          state = clone(defaults);
          syncAllDriveStateFromConfig();
        },
        setReachable: (next) => {
          reachable = next;
        },
        setEthernetLink: (up) => {
          ethernetLink = up;
          if (up) return;
          for (const [key, stream] of runningStreams) if (stream.interface === "ethernet") runningStreams.delete(key);
        },
        setFaultMode: (mode) => {
          faultMode = mode;
        },
        setRouteOverrides: (overrides) => {
          routeOverrides = overrides;
        },
        setLatencyMs: (ms) => {
          latencyMs = ms;
        },
        setTimingMode: (mode) => {
          timingMode = mode;
        },
        isReachable: () => reachable,
        getFaultMode: () => faultMode,
        getTimingMode: () => timingMode,
        machineInputEvents,
        sidPlayer,
        ident,
        close: async () => {
          await ident?.close();
          await new Promise<void>((resClose) => {
            if (!server.listening) {
              resClose();
              return;
            }
            sockets.forEach((socket) => socket.destroy());
            server.close(() => resClose());
          });
        },
      });
    });
  });
}
