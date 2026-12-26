/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_WIFI_STREAM_OPTIONS,
  loadStreamLinkMode,
  loadWifiStreamOptions,
  saveStreamLinkMode,
  saveWifiStreamOptions,
} from "@/lib/config/streamLinkSettings";
import { describeLinksInUse } from "@/lib/streams/streamLink";

describe("stream link settings", () => {
  beforeEach(() => localStorage.clear());

  it("starts with Automatic and the defaults of the C64", () => {
    expect(loadStreamLinkMode()).toBe("auto");
    expect(loadWifiStreamOptions()).toEqual(DEFAULT_WIFI_STREAM_OPTIONS);
  });

  it("keeps what was saved and tells the app", () => {
    const seen: unknown[] = [];
    const listen = (event: Event) => seen.push((event as CustomEvent<{ key: string }>).detail.key);
    window.addEventListener("c64u-app-settings-updated", listen);
    const options = { channelMode: "stereo", sampleRate: 24000, frameInterval: 10, palette: true } as const;
    saveStreamLinkMode("wifi");
    saveWifiStreamOptions(options);
    window.removeEventListener("c64u-app-settings-updated", listen);
    expect(loadStreamLinkMode()).toBe("wifi");
    expect(loadWifiStreamOptions()).toEqual(options);
    expect(seen).toContain("c64u_stream_link");
  });

  it("ignores stored values that the C64 would refuse", () => {
    localStorage.setItem("c64u_stream_link", "carrier-pigeon");
    localStorage.setItem("c64u_stream_wifi_channel_mode", "surround");
    localStorage.setItem("c64u_stream_wifi_sample_rate", "44100");
    localStorage.setItem("c64u_stream_wifi_frame_interval", "0");
    localStorage.setItem("c64u_stream_wifi_palette", "yes");
    expect(loadStreamLinkMode()).toBe("auto");
    expect(loadWifiStreamOptions()).toEqual(DEFAULT_WIFI_STREAM_OPTIONS);
  });

  it.each([
    [null, null, null],
    ["wifi", null, "Wi-Fi"],
    [null, "ethernet", "Ethernet"],
    ["wifi", "wifi", "Wi-Fi"],
    ["wifi", "ethernet", "Picture: Wi-Fi, sound: Ethernet"],
  ] as const)("names the link in use for picture %s and sound %s", (video, audio, text) => {
    expect(describeLinksInUse(video, audio)).toBe(text);
  });
});
