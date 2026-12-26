/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, expect, it, vi } from "vitest";

const listed = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/streams/streamHolder", () => ({ hasListedStreams: (host: string) => listed.has(host) }));

import { recordDeviceStreamStarted } from "@/lib/streams/leftoverDeviceStreams";

const HOST = "192.0.2.64";
let nextStreamPort: typeof import("@/lib/streams/streamPort").nextStreamPort;

beforeEach(async () => {
  localStorage.clear();
  listed.clear();
  vi.resetModules();
  ({ nextStreamPort } = await import("@/lib/streams/streamPort"));
});

it("keeps the port with firmware that does not list its streams", () => {
  expect([1, 2].map(() => nextStreamPort("audio", 11001, HOST))).toEqual([11001, 11001]);
  expect([1, 2].map(() => nextStreamPort("audio", 12001, HOST))).toEqual([12001, 12001]);
});

it("lets the system choose a new port for each stream, unless the user has set one", () => {
  listed.add(HOST);
  expect(nextStreamPort("audio", 11001, HOST)).toBe(0);
  expect(nextStreamPort("video", 11000, HOST)).toBe(0);
});

it("uses the port that the user has set and the nine at 10 to 90 above it in turn", () => {
  // The first start does not know yet whether the C64 lists its streams.
  expect(nextStreamPort("video", 12000, HOST)).toBe(12000);
  listed.add(HOST);
  expect([...Array(11)].map(() => nextStreamPort("video", 12000, HOST))).toEqual([
    12010, 12020, 12030, 12040, 12050, 12060, 12070, 12080, 12090, 12000, 12010,
  ]);
  expect(nextStreamPort("audio", 12001, HOST)).toBe(12001);
});

it("avoids the port of a Wi-Fi stream that the app has left running", () => {
  recordDeviceStreamStarted("audio", HOST, { link: "wifi", target: "192.0.2.20:12001" });
  expect(nextStreamPort("audio", 12001, HOST)).toBe(12011);
  recordDeviceStreamStarted("video", HOST, { link: "wifi", target: "192.0.2.20:11000" });
  expect(nextStreamPort("video", 11000, HOST)).toBe(0);
});

it("does not give a stream the port that the other one uses", () => {
  listed.add(HOST);
  expect(nextStreamPort("audio", 20010, HOST)).toBe(20010);
  expect([1, 2].map(() => nextStreamPort("video", 20000, HOST))).toEqual([20000, 20020]);
  expect([...Array(9)].map(() => nextStreamPort("audio", 20010, HOST))).not.toContain(20020);
});
