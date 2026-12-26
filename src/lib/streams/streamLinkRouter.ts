/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { StreamLink } from "./streamLink";
import type { WifiDatagramRouter, WifiDatagramRouterHandlers, WifiSoundStats } from "./wifiDatagramRouter";

/**
 * Passes on the datagrams of a stream. Over Ethernet they go to the app as they are; over Wi-Fi they are unpacked
 * first. The code for that is loaded with the first Wi-Fi stream, because many devices never send one.
 */
export class StreamLinkRouter {
  private link: StreamLink | null = "ethernet";
  private wifi: WifiDatagramRouter | null = null;
  private silentMs: () => number = () => 0;

  constructor(
    private readonly name: "audio" | "video",
    private readonly handlers: WifiDatagramRouterHandlers,
  ) {}

  /** A sound packet does not say which link it came over, so the caller has to name the link before the start. */
  async setLink(link: StreamLink): Promise<void> {
    if (this.link === null) return;
    this.link = link;
    this.leaveWifi();
    if (link !== "wifi") return;
    const { WifiDatagramRouter } = await import("./wifiDatagramRouter");
    if (this.link === "wifi") this.wifi = new WifiDatagramRouter(this.name, this.handlers, () => this.silentMs());
  }

  /** `probe` tells for how many milliseconds the output has been silent for want of sound. */
  setSilenceProbe(probe: () => number): void {
    this.silentMs = probe;
  }

  get soundStats(): WifiSoundStats | null {
    return this.wifi?.soundStats ?? null;
  }

  route(packet: Uint8Array, arrivalMs: number): void {
    if (this.wifi) this.wifi.route(packet, arrivalMs);
    else this.handlers.onDatagram(packet, arrivalMs);
  }

  close(): void {
    this.link = null;
    this.leaveWifi();
  }

  private leaveWifi(): void {
    this.wifi?.close();
    this.wifi = null;
  }
}
