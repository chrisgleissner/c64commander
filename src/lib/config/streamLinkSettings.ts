/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * How the C64 sends its picture and sound: over which of its links, and in which form over Wi-Fi. The Wi-Fi options
 * have the names, values and defaults of `PUT /v1/streams/{stream}:start_wifi`.
 */

import type { StreamLinkMode } from "@/lib/streams/streamLink";

const LINK_MODE_KEY = "c64u_stream_link";
const CHANNEL_MODE_KEY = "c64u_stream_wifi_channel_mode";
const SAMPLE_RATE_KEY = "c64u_stream_wifi_sample_rate";
const FRAME_INTERVAL_KEY = "c64u_stream_wifi_frame_interval";
const PALETTE_KEY = "c64u_stream_wifi_palette";

export type WifiChannelMode = "auto" | "stereo" | "mono";
export type WifiSampleRate = 48000 | 24000;

export interface WifiStreamOptions {
  channelMode: WifiChannelMode;
  sampleRate: WifiSampleRate;
  /** Send every nth picture. */
  frameInterval: number;
  /** Send the colours of the C64 beside the picture. */
  palette: boolean;
}

export const STREAM_LINK_MODES: readonly StreamLinkMode[] = ["auto", "ethernet", "wifi"];
export const WIFI_CHANNEL_MODES: readonly WifiChannelMode[] = ["auto", "stereo", "mono"];
export const WIFI_SAMPLE_RATES: readonly WifiSampleRate[] = [48000, 24000];
export const WIFI_FRAME_INTERVALS: readonly number[] = [1, 2, 3, 4, 5, 10, 25, 50];

export const DEFAULT_STREAM_LINK_MODE: StreamLinkMode = "auto";
export const DEFAULT_WIFI_STREAM_OPTIONS: WifiStreamOptions = {
  channelMode: "auto",
  sampleRate: 48000,
  frameInterval: 1,
  palette: false,
};

const read = (key: string): string | null => (typeof localStorage === "undefined" ? null : localStorage.getItem(key));

const write = (key: string, value: string): void => {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(key, value);
  window.dispatchEvent(new CustomEvent("c64u-app-settings-updated", { detail: { key, value } }));
};

const readOneOf = <T extends string | number>(key: string, allowed: readonly T[], fallback: T): T =>
  allowed.find((value) => String(value) === read(key)) ?? fallback;

export const loadStreamLinkMode = (): StreamLinkMode =>
  readOneOf(LINK_MODE_KEY, STREAM_LINK_MODES, DEFAULT_STREAM_LINK_MODE);

export const saveStreamLinkMode = (mode: StreamLinkMode): void => write(LINK_MODE_KEY, mode);

export const loadWifiStreamOptions = (): WifiStreamOptions => ({
  channelMode: readOneOf(CHANNEL_MODE_KEY, WIFI_CHANNEL_MODES, DEFAULT_WIFI_STREAM_OPTIONS.channelMode),
  sampleRate: readOneOf(SAMPLE_RATE_KEY, WIFI_SAMPLE_RATES, DEFAULT_WIFI_STREAM_OPTIONS.sampleRate),
  frameInterval: readOneOf(FRAME_INTERVAL_KEY, WIFI_FRAME_INTERVALS, DEFAULT_WIFI_STREAM_OPTIONS.frameInterval),
  palette: read(PALETTE_KEY) === "1",
});

export const saveWifiStreamOptions = (options: WifiStreamOptions): void => {
  write(CHANNEL_MODE_KEY, options.channelMode);
  write(SAMPLE_RATE_KEY, String(options.sampleRate));
  write(FRAME_INTERVAL_KEY, String(options.frameInterval));
  write(PALETTE_KEY, options.palette ? "1" : "0");
};
