/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

export type Outcome = "ok" | "fail" | "hang";

export type Machine = { host: string; uniqueId: string; hostname: string; reachable: boolean };

type Hold = { index: number; reached: () => void; release: (outcome: Outcome) => void; promise: Promise<Outcome> };

/** The replaced transport and native plugin: every call into it is a point where a run can be paused. */
export const world = {
  calls: [] as string[],
  free: true,
  hold: null as Hold | null,
  heldName: null as string | null,
  lateReleases: [] as Array<() => void>,
  machines: new Map<string, Machine>(),
  scanFinds: [] as string[],
  scanDelaysMs: [] as number[],
  networkOnline: true,
  demoServerRunning: false,
  mirrorLive: true,
  mirrorStarts: [] as { target: string | null }[],
  mirrorStops: 0,
  commands: [] as { host: string; selectedHost: string | null }[],
  readTarget: (): string | null => null,
  readSelectedHost: (): string | null => null,
};

export const machineHostOf = (url: string) => new URL(url).hostname;

export const resetWorld = () => {
  world.calls = [];
  world.free = true;
  world.hold = null;
  world.heldName = null;
  world.lateReleases = [];
  world.machines = new Map();
  world.scanFinds = [];
  world.scanDelaysMs = [];
  world.networkOnline = true;
  world.demoServerRunning = false;
  world.mirrorLive = true;
  world.mirrorStarts = [];
  world.mirrorStops = 0;
  world.commands = [];
};

export const addMachine = (machine: Machine) => world.machines.set(machine.host, machine);

/** A call into the replaced dependencies. In a scenario run the call at the held index waits to be released. */
export const gate = async (name: string): Promise<void> => {
  if (world.free) return;
  const index = world.calls.length;
  world.calls.push(name);
  if (world.hold?.index === index) {
    world.heldName = name;
    world.hold.reached();
    const outcome = await world.hold.promise;
    if (outcome === "hang") return new Promise<void>((resolve) => world.lateReleases.push(resolve));
    if (outcome === "fail") throw new Error(`Injected failure at ${name}`);
    return;
  }
  await Promise.resolve();
};

export const prepareHold = (index: number): Hold & { reachedPromise: Promise<void> } => {
  let reached!: () => void;
  let release!: (outcome: Outcome) => void;
  const reachedPromise = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const promise = new Promise<Outcome>((resolve) => {
    release = resolve;
  });
  return { index, reached, release, promise, reachedPromise };
};

export const infoOf = (machine: Machine) => ({
  product: "C64 Ultimate",
  firmware_version: "1.1.0",
  fpga_version: "1.0",
  core_version: "1.0",
  hostname: machine.hostname,
  unique_id: machine.uniqueId,
  errors: [],
});

export const fakeFetch = async (input: RequestInfo | URL): Promise<Response> => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const host = machineHostOf(url);
  await gate(`fetch:${host}`);
  const machine = world.machines.get(host);
  if (!machine?.reachable) throw new TypeError("Failed to fetch");
  const path = new URL(url).pathname;
  if (!path.endsWith("/v1/info")) world.commands.push({ host, selectedHost: world.readSelectedHost() });
  const body = path.endsWith("/v1/info") ? infoOf(machine) : {};
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};
