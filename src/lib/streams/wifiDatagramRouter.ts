/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Turns the packets of a Wi-Fi stream into what an Ethernet stream delivers, so that the rest of Live View handles
 * both links alike: pictures become whole frames, sound becomes numbered packets of 4 ms.
 */

import { AUDIO_FRAMES_PER_PACKET, AUDIO_SEQ_BYTES, AUDIO_STEREO_FRAME_BYTES } from "./audioStream";
import type { StreamLink } from "./streamLink";
import { isWifiPicturePacket, parsePalettePacket } from "./wifiPictureCollector";
import { WifiPictureStream, type WifiPictureHandler } from "./wifiPictureStream";
import { WifiSoundStream } from "./wifiSoundStream";

const PACKET_SAMPLES = 2 * AUDIO_FRAMES_PER_PACKET;
const PACKET_MS = 4;
const PAIRS_PER_MS = 48;

/** What the unpacking of a Wi-Fi sound stream knows and the packets after it do not show. */
export interface WifiSoundStats {
  /** Lost sound in units of 4 ms, like the packets of an Ethernet stream. */
  lostPackets: number;
  /** Units of 4 ms that were filled. */
  filledPackets: number;
  /** The number of a sound format that the app cannot decode, or null. */
  unknownFormat: number | null;
}

/** Cuts sound into packets of the Ethernet stream, with their own running number. */
export class SoundPacketizer {
  private readonly pending = new Int16Array(PACKET_SAMPLES);
  private filled = 0;
  private seq = 0;

  push(samples: Int16Array): Uint8Array[] {
    const packets: Uint8Array[] = [];
    for (let at = 0; at < samples.length;) {
      const take = Math.min(PACKET_SAMPLES - this.filled, samples.length - at);
      this.pending.set(samples.subarray(at, at + take), this.filled);
      this.filled += take;
      at += take;
      if (this.filled < PACKET_SAMPLES) break;
      const packet = new Uint8Array(AUDIO_SEQ_BYTES + AUDIO_FRAMES_PER_PACKET * AUDIO_STEREO_FRAME_BYTES);
      packet[0] = this.seq & 0xff;
      packet[1] = this.seq >> 8;
      packet.set(new Uint8Array(this.pending.buffer), AUDIO_SEQ_BYTES);
      packets.push(packet);
      this.seq = (this.seq + 1) & 0xffff;
      this.filled = 0;
    }
    return packets;
  }
}

export interface WifiDatagramRouterHandlers {
  onDatagram: (packet: Uint8Array, arrivalMs: number) => void;
  onFrame: WifiPictureHandler;
  /** The 16 colours that the device sends beside the picture, as RGB triples. */
  onPalette: (colours: Uint8Array) => void;
}

export class WifiDatagramRouter {
  private link: StreamLink = "ethernet";
  private pictures: WifiPictureStream | null = null;
  private sound: WifiSoundStream | null = null;
  private packetizer = new SoundPacketizer();
  private silentMs: () => number = () => 0;

  constructor(
    private readonly name: "audio" | "video",
    private readonly handlers: WifiDatagramRouterHandlers,
  ) {}

  /** A sound packet does not say which link it came over, so the caller has to name the link before the start. */
  setLink(link: StreamLink): void {
    this.link = link;
    this.sound = null;
    this.packetizer = new SoundPacketizer();
  }

  /** `probe` tells for how many milliseconds the output has been silent for want of sound. */
  setSilenceProbe(probe: () => number): void {
    this.silentMs = probe;
  }

  get soundStats(): WifiSoundStats | null {
    if (!this.sound) return null;
    return {
      lostPackets: this.sound.lostPackets,
      filledPackets: Math.round(this.sound.filledPairs / AUDIO_FRAMES_PER_PACKET),
      unknownFormat: this.sound.unknownFormat,
    };
  }

  route(packet: Uint8Array, arrivalMs: number): void {
    if (this.name === "video") this.routeVideo(packet, arrivalMs);
    else if (this.link === "wifi") this.routeSound(packet, arrivalMs);
    else this.handlers.onDatagram(packet, arrivalMs);
  }

  close(): void {
    this.pictures?.close();
    this.pictures = null;
  }

  private routeVideo(packet: Uint8Array, arrivalMs: number): void {
    const colours = parsePalettePacket(packet);
    if (colours) {
      this.handlers.onPalette(colours);
    } else if (isWifiPicturePacket(packet)) {
      this.pictures ??= new WifiPictureStream(this.handlers.onFrame);
      this.pictures.ingest(packet, arrivalMs);
    } else {
      this.handlers.onDatagram(packet, arrivalMs);
    }
  }

  private routeSound(packet: Uint8Array, arrivalMs: number): void {
    this.sound ??= new WifiSoundStream(() => this.silentMs() * PAIRS_PER_MS);
    const samples = this.sound.ingest(packet);
    if (!samples) return;
    const packets = this.packetizer.push(samples);
    // The sound of this packet ended when it arrived, so the parts before its end are older.
    packets.forEach((part, index) =>
      this.handlers.onDatagram(part, arrivalMs - PACKET_MS * (packets.length - 1 - index)),
    );
  }
}
