/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { ETHERNET_SOUND_BYTES, isEthernetPicture } from "./ethernetPacket";
import type { StreamLink } from "./streamLink";
import type { WifiDatagramRouter, WifiDatagramRouterHandlers, WifiSoundStats } from "./wifiDatagramRouter";

/**
 * Passes on the datagrams of a stream. Over Ethernet they go to the app as they are; over Wi-Fi they are unpacked
 * first. The code for that is loaded with the first stream that needs it.
 *
 * Takes only the format of the selected link. Sound uses packet length and pictures also use their header.
 */
export class StreamLinkRouter {
  private wifi: WifiDatagramRouter | null = null;
  /** The link that was named last, because the code for an earlier one can still be loading. */
  private link: StreamLink | null = null;
  private closed = false;

  constructor(
    private readonly name: "audio" | "video",
    private readonly handlers: WifiDatagramRouterHandlers,
  ) {}

  /** Takes only packets of `link`, or none of them. What was unpacked before is forgotten. */
  async setLink(link: StreamLink | null): Promise<void> {
    if (this.closed) return;
    this.leaveWifi();
    this.link = link;
    if (link !== "wifi") return;
    const { WifiDatagramRouter } = await import("./wifiDatagramRouter");
    if (this.link === "wifi") this.wifi = new WifiDatagramRouter(this.name, this.handlers);
  }

  get soundStats(): WifiSoundStats | null {
    return this.wifi?.soundStats ?? null;
  }

  forgetSound(): void {
    this.wifi?.forgetSound();
  }

  route(packet: Uint8Array, arrivalMs: number): void {
    if (this.link === "ethernet") {
      if (this.name === "audio" ? packet.length === ETHERNET_SOUND_BYTES : isEthernetPicture(packet)) {
        this.handlers.onDatagram(packet, arrivalMs);
      }
    } else {
      this.wifi?.route(packet, arrivalMs);
    }
  }

  close(): void {
    this.link = null;
    this.closed = true;
    this.leaveWifi();
  }

  private leaveWifi(): void {
    this.wifi?.close();
    this.wifi = null;
  }
}
