/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { WifiStreamOptions } from "@/lib/config/streamLinkSettings";
import type { StreamLink } from "@/lib/streams/streamLink";

/** A stop can wait for the picture that is being coded, which takes up to a second. */
const REQUEST_TIMEOUT_MS = 3000;

/** Older firmware answers 404 and a device without the stream block 501, so a refusal says nothing about its health. */
export const WIFI_START_REQUEST = {
  method: "PUT",
  timeoutMs: REQUEST_TIMEOUT_MS,
  __c64uSuppressCircuitContribution: true,
};

export interface StopStreamOptions {
  /**
   * Keeps a 401/403 from opening the app-wide password dialog. Set by the foreign-sender eviction, which addresses a
   * machine the user did not select.
   */
  suppressAuthChallenge?: boolean;
  link?: StreamLink;
}

export const streamListRequest = (options: StopStreamOptions) => ({
  timeoutMs: REQUEST_TIMEOUT_MS,
  __c64uBypassCache: true,
  __c64uExpectedFailure: true,
  __c64uSuppressCircuitContribution: true,
  __c64uSuppressAuthChallenge: options.suppressAuthChallenge,
});

export const streamStopPath = (stream: string, link: StreamLink = "ethernet"): string =>
  `/v1/streams/${encodeURIComponent(stream)}:${link === "wifi" ? "stop_wifi" : "stop"}`;

/** One running stream as `GET /v1/streams` lists it. */
export interface RunningStream {
  stream: "video" | "audio" | "debug";
  interface: StreamLink;
  /** The address of the C64 that the packets come from. */
  source_ip: string;
  /** Receiver as `address:port`. */
  ip: string;
  /** The format of the packets: `raw` or `context` for the picture, `pcm` or `rice` for the sound. */
  encoding?: string;
}

/** The start request for a stream over Wi-Fi, with the options that this stream has. */
export const wifiStreamStartPath = (stream: "video" | "audio", ip: string, options: WifiStreamOptions): string => {
  const query = new URLSearchParams({ ip });
  if (stream === "video") {
    query.set("frame_interval", String(options.frameInterval));
    query.set("palette", options.palette ? "1" : "0");
  } else {
    query.set("channel_mode", options.channelMode);
    query.set("sample_rate", String(options.sampleRate));
  }
  return `/v1/streams/${stream}:start_wifi?${query}`;
};

/** The entries of a stream list that have the fields the app reads. */
export const parseRunningStreams = (body: unknown): RunningStream[] => {
  const streams = (body as { streams?: unknown } | null)?.streams;
  if (!Array.isArray(streams)) return [];
  return streams.filter((entry): entry is RunningStream => {
    const candidate = entry as Partial<RunningStream> | null;
    return (
      (candidate?.stream === "video" || candidate?.stream === "audio" || candidate?.stream === "debug") &&
      (candidate.interface === "wifi" || candidate.interface === "ethernet") &&
      typeof candidate.ip === "string" &&
      typeof candidate.source_ip === "string"
    );
  });
};
