/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog } from "@/lib/logging";
import type { StreamLink } from "./streamLink";
import type { OwnStream } from "./streamHolder";

/**
 * Stop a stream the *device* was still sending when this app last went away.
 *
 * `silenceLeftoverNativeAudio` closes the app's own sockets and AudioTrack at launch, which fixes
 * what the phone is doing. It says nothing about the Ultimate: `streams:start` puts the firmware
 * into a state that only `streams:stop` leaves. If Android kills the process while Live View is on
 * — a low-memory kill, a crash, "Force stop" — the stop never runs and the machine keeps
 * multicasting video and audio into the LAN indefinitely, at ~2.6 MB/s for video.
 *
 * Not every firmware lists its running streams, and a list does not tell whose they are. So the app
 * remembers: it records the host a stream was started on and its receiver, clears the record when the
 * stop succeeds, and sweeps whatever is left at the next launch.
 */

const LEFTOVER_STREAMS_KEY = "c64u_device_streams_running";

export type LeftoverStreamName = "audio" | "video";

/**
 * The host of each stream, and its receiver under the link that it runs over. A record of an app version that knew one
 * link only has no receiver.
 */
type LeftoverRecord = Partial<Record<LeftoverStreamName, string>> &
  Partial<Record<StreamLink, Partial<Record<LeftoverStreamName, string>>>>;

export const STREAM_NAMES = ["audio", "video"] as const;
const LINKS = ["ethernet", "wifi"] as const;

export const readRecord = (): LeftoverRecord => {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(LEFTOVER_STREAMS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const record: LeftoverRecord = {};
    for (const name of STREAM_NAMES) {
      const host = (parsed as Record<string, unknown>)[name];
      if (typeof host === "string" && host.trim()) record[name] = host.trim();
    }
    for (const link of LINKS) {
      const targets = ((parsed as Record<string, unknown>)[link] ?? {}) as Record<string, unknown>;
      for (const name of STREAM_NAMES) {
        const target = targets[name];
        if (record[name] && typeof target === "string") record[link] = { ...record[link], [name]: target };
      }
    }
    return record;
  } catch (error) {
    // An unreadable record means the sweep cannot run this launch, which is the difference between
    // a leftover stream being stopped and the Ultimate multicasting until someone notices.
    addLog("warn", "Live View: could not read the record of device streams left running", {
      service: "streams",
      error: error instanceof Error ? error.message : String(error),
    });
    return {};
  }
};

export const writeRecord = (record: LeftoverRecord): void => {
  if (typeof localStorage === "undefined") return;
  try {
    if (!STREAM_NAMES.some((name) => record[name])) localStorage.removeItem(LEFTOVER_STREAMS_KEY);
    else localStorage.setItem(LEFTOVER_STREAMS_KEY, JSON.stringify(record));
  } catch (error) {
    // A full or unavailable localStorage must never break starting or stopping a stream, but a
    // record that was not written is a sweep that will not happen.
    addLog("warn", "Live View: could not record which device streams are running", {
      service: "streams",
      error: error instanceof Error ? error.message : String(error),
    });
  }
};

// The simulated device runs inside the app and ends with it, so nothing it streamed can be left running.
export const isLoopbackHost = (host: string) => /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:\d+)?$/i.test(host);

/** Called after `streams:{name}:start` succeeds against `host`. */
export const recordDeviceStreamStarted = (
  name: LeftoverStreamName,
  host: string | null | undefined,
  own?: OwnStream,
): void => {
  const trimmed = host?.trim();
  if (!trimmed || isLoopbackHost(trimmed)) return;
  const others = withoutStream(readRecord(), name);
  const receiver = own && { [own.link]: { ...others[own.link], [name]: own.target } };
  writeRecord({ ...others, [name]: trimmed, ...receiver });
};

const withoutStream = (record: LeftoverRecord, name: LeftoverStreamName): LeftoverRecord => {
  const { [name]: _host, ...rest } = record;
  for (const link of LINKS) {
    const { [name]: _target, ...others } = rest[link] ?? {};
    if (Object.keys(others).length > 0) rest[link] = others;
    else delete rest[link];
  }
  return rest;
};

export const ownStream = (record: LeftoverRecord, name: LeftoverStreamName): OwnStream | undefined => {
  const link = LINKS.find((candidate) => record[candidate]?.[name]);
  return link && { link, target: record[link]![name]! };
};

/**
 * Called after `streams:{name}:stop` succeeds.
 *
 * Only on success: a stop that threw may well have left the device streaming, which is exactly the
 * state the launch sweep exists to clean up.
 */
export const recordDeviceStreamStopped = (name: LeftoverStreamName): void => forgetDeviceStream(name);

/**
 * Called when another client is found holding the stream. The device keeps one target per stream, so
 * a later sweep of this record would stop that client's stream, not one this app left running.
 */
export const forgetDeviceStream = (name: LeftoverStreamName): void => {
  const record = readRecord();
  if (!(name in record)) return;
  writeRecord(withoutStream(record, name));
};

/** The receiver of the stream that Live View of this app has on a link, or left running, on `host` if it is given. */
export const targetOfLiveView = (name: LeftoverStreamName, link: StreamLink, host?: string): string | null => {
  const record = readRecord();
  return (host === undefined || record[name] === host ? record[link]?.[name] : null) ?? null;
};

export const getLeftoverDeviceStreamsForTests = (): LeftoverRecord => readRecord();

/** Loaded on demand, because most launches find nothing left running. */
export const stopLeftoverDeviceStreams = async (): Promise<void> => {
  if (Object.keys(readRecord()).length === 0) return;
  const { sweepLeftoverDeviceStreams } = await import("./leftoverStreamSweep");
  await sweepLeftoverDeviceStreams();
};
