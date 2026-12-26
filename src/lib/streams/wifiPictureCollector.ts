/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Collects the packets of the video stream over Wi-Fi into the codes of complete pictures.
 *
 * Unlike an Ethernet packet, a packet here is no use alone: a picture needs all of its packets, and one that
 * misses a packet is dropped, so that the previous picture stays. `WifiPictureCollector.kt` is the native twin.
 */

import { VIC_BYTES_PER_LINE, VIC_HEADER_BYTES, frameSeqDiff, parseVicHeader } from "./vicStream";
import { VIC_FRAME_WIDTH, VIC_NTSC_HEIGHT, VIC_PAL_HEIGHT } from "./vicDecode";

export const WIFI_PICTURE_ENCODING = 2;
export const WIFI_PICTURE_PACKET_CODE_BYTES = 1440;
export const PALETTE_PACKET_BYTES = 60;
const PALETTE_ENCODING = 1;
const PALETTE_LINE = 239;
/** A picture of random pixels takes about 54,000 bytes, so no picture has more packets than this. */
const MAX_PACKETS_PER_PICTURE = 48;
/** A packet or a frame this far behind the newest one is late; one further away belongs to a new stream. */
const REORDER_WINDOW = 8;
/** A packet number further ahead than this belongs to a new stream. */
const MAX_PACKET_GAP = 1000;

export interface WifiPictureCode {
  code: Uint8Array;
  /** Lines of the picture that the device stored in time; the lines below keep their old content. */
  lines: number;
  height: number;
  arrivalMs: number;
}

export const isWifiPicturePacket = (packet: Uint8Array): boolean =>
  packet.length > VIC_HEADER_BYTES && packet[10] === WIFI_PICTURE_ENCODING && packet[11] === 0;

/** The 16 colors of a palette packet as RGB triples, or null for any other packet. */
export const parsePalettePacket = (packet: Uint8Array): Uint8Array | null => {
  if (packet.length !== PALETTE_PACKET_BYTES) return null;
  const header = parseVicHeader(packet);
  if (header?.enc !== PALETTE_ENCODING || header.line !== PALETTE_LINE || header.lastLine) return null;
  return packet.slice(VIC_HEADER_BYTES);
};

export class WifiPictureCollector {
  /** Packets of the stream that did not arrive. */
  droppedPackets = 0;
  /** Pictures that did not arrive completely. Pictures that the device leaves out are not counted. */
  lostFrames = 0;
  /** Packets that do not follow the format. */
  ignored = 0;

  private lastSeq: number | null = null;
  private frame: number | null = null;
  private frameStep = 1;
  private gapSinceFrame = false;
  private ended = false;
  private sawPal = false;
  private last = -1;
  private lines = 0;
  private arrivalMs = 0;
  private received = 0;
  private readonly chunks: (Uint8Array | undefined)[] = new Array(MAX_PACKETS_PER_PICTURE).fill(undefined);

  ingest(packet: Uint8Array, arrivalMs: number): WifiPictureCode | null {
    const header = parseVicHeader(packet);
    const body = packet.length - VIC_HEADER_BYTES;
    if (
      !header ||
      body <= 0 ||
      body > WIFI_PICTURE_PACKET_CODE_BYTES ||
      header.enc !== WIFI_PICTURE_ENCODING ||
      header.width !== VIC_FRAME_WIDTH ||
      header.bpp !== 4 ||
      header.line >= MAX_PACKETS_PER_PICTURE ||
      (header.lastLine ? header.linesPerPacket * 2 > VIC_PAL_HEIGHT : body !== WIFI_PICTURE_PACKET_CODE_BYTES)
    ) {
      this.ignored += 1;
      return null;
    }
    const late = this.noteSequence(header.seq, header.frame);
    // The device could store no line of this picture. It repeats the frame number of the one before.
    if (header.lastLine && header.linesPerPacket === 0) return null;

    if (header.frame !== this.frame) {
      if (this.frame !== null && !this.beginNextFrame(header.frame)) return null;
      this.frame = header.frame;
      this.clearPicture();
      this.arrivalMs = arrivalMs;
    }
    if (this.ended || this.chunks[header.line]) return null;
    if (late && this.droppedPackets > 0) this.droppedPackets -= 1;
    this.chunks[header.line] = packet.slice(VIC_HEADER_BYTES);
    this.received += 1;
    if (arrivalMs < this.arrivalMs) this.arrivalMs = arrivalMs;
    if (header.lastLine) {
      this.last = header.line;
      this.lines = header.linesPerPacket * 2;
    }
    if (this.last < 0 || this.received < this.last + 1) return null;
    return this.completePicture();
  }

  reset(): void {
    this.droppedPackets = 0;
    this.lostFrames = 0;
    this.ignored = 0;
    this.lastSeq = null;
    this.frame = null;
    this.frameStep = 1;
    this.gapSinceFrame = false;
    this.sawPal = false;
    this.clearPicture();
  }

  /** Counts lost packets. Returns whether the packet is a late one, which was counted as lost before. */
  private noteSequence(seq: number, frame: number): boolean {
    if (this.lastSeq === null) {
      this.lastSeq = seq;
      return false;
    }
    const step = (seq - this.lastSeq) & 0xffff;
    const isNear = step <= MAX_PACKET_GAP || step >= 0x10000 - REORDER_WINDOW;
    // A stream that starts again counts its packets from 0, while its picture numbers go on.
    const isNewer = this.frame !== null && frameSeqDiff(frame, this.frame) > 0;
    const hasRestarted = step !== 1 && isNewer && seq <= MAX_PACKET_GAP && seq <= this.lastSeq;
    if (!hasRestarted && step === 0) return false;
    if (!hasRestarted && step >= 0x10000 - REORDER_WINDOW) return true;
    this.lastSeq = seq;
    const lost = hasRestarted ? seq : isNear ? step - 1 : 0;
    if (lost > 0) {
      this.droppedPackets += lost;
      this.gapSinceFrame = true;
    }
    // A change between PAL and NTSC starts the stream again.
    if (hasRestarted || !isNear) this.sawPal = false;
    return false;
  }

  /** Counts the pictures lost before `next`. Returns false when `next` is a late packet of an older picture. */
  private beginNextFrame(next: number): boolean {
    const step = frameSeqDiff(next, this.frame!);
    if (step < 0 && step >= -REORDER_WINDOW) return false;
    if (!this.ended && this.received > 0) this.lostFrames += 1;
    if (step > 0 && step <= MAX_PACKET_GAP) {
      if (this.gapSinceFrame) this.lostFrames += Math.max(0, Math.round(step / this.frameStep) - 1);
      else this.frameStep = step;
    }
    this.gapSinceFrame = false;
    return true;
  }

  private completePicture(): WifiPictureCode | null {
    const count = this.last + 1;
    const tail = this.chunks[this.last];
    let code = new Uint8Array(0);
    if (tail && this.chunks.slice(0, count).every((chunk) => chunk !== undefined)) {
      code = new Uint8Array(this.last * WIFI_PICTURE_PACKET_CODE_BYTES + tail.length);
      for (let index = 0; index < count; index++) code.set(this.chunks[index]!, index * WIFI_PICTURE_PACKET_CODE_BYTES);
    }
    this.ended = true;
    if (code.length === 0) {
      this.lostFrames += 1;
      return null;
    }
    if (this.lines > VIC_NTSC_HEIGHT) this.sawPal = true;
    return {
      code,
      lines: this.lines,
      height: this.sawPal ? VIC_PAL_HEIGHT : VIC_NTSC_HEIGHT,
      arrivalMs: this.arrivalMs,
    };
  }

  private clearPicture(): void {
    this.chunks.fill(undefined);
    this.received = 0;
    this.last = -1;
    this.lines = 0;
    this.ended = false;
  }
}

/** Puts the lines of a decoded picture over the previous one, so that lines which are missing keep their content. */
export const applyPictureLines = (target: Uint8Array, decoded: Uint8Array, lines: number): void =>
  target.set(decoded.subarray(0, lines * VIC_BYTES_PER_LINE));
