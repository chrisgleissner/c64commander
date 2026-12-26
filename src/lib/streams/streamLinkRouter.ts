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
 * first. The code for that is loaded with the first stream that needs it.
 *
 * Packets of the other link can still arrive, for example while a lost stream is started again, and read in the wrong
 * format they are noise. So nothing comes through until the caller knows which link the packets come from.
 */
export class StreamLinkRouter {
  /** Takes the packets of the link that was named last. Nothing comes through before that. */
  private take: ((packet: Uint8Array, arrivalMs: number) => void) | null = null;
  private wifi: WifiDatagramRouter | null = null;
  /** The link that was named last, because the code for an earlier one can still be loading. */
  private link: StreamLink | null = null;
  private closed = false;

  constructor(
    private readonly name: "audio" | "video",
    private readonly handlers: WifiDatagramRouterHandlers,
  ) {}

  /** Takes the packets that follow as those of `link`, or none of them. What was unpacked before is forgotten. */
  async setLink(link: StreamLink | null): Promise<void> {
    this.leaveWifi();
    this.link = link;
    if (link === null) return;
    if (link === "wifi") {
      const { WifiDatagramRouter } = await import("./wifiDatagramRouter");
      if (this.closed || this.link !== link) return;
      const wifi = new WifiDatagramRouter(this.name, this.handlers);
      this.wifi = wifi;
      this.take = (packet, arrivalMs) => wifi.route(packet, arrivalMs);
      return;
    }
    const { isEthernetPacket } = await import("./ethernetPacket");
    if (this.closed || this.link !== link) return;
    this.take = (packet, arrivalMs) => {
      if (isEthernetPacket(this.name, packet)) this.handlers.onDatagram(packet, arrivalMs);
    };
  }

  get soundStats(): WifiSoundStats | null {
    return this.wifi?.soundStats ?? null;
  }

  forgetSound(): void {
    this.wifi?.forgetSound();
  }

  route(packet: Uint8Array, arrivalMs: number): void {
    this.take?.(packet, arrivalMs);
  }

  close(): void {
    this.closed = true;
    this.leaveWifi();
  }

  private leaveWifi(): void {
    this.take = null;
    this.wifi?.close();
    this.wifi = null;
  }
}
