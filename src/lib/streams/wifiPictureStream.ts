/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Decodes the pictures of a Wi-Fi stream in JavaScript, off the main thread.
 *
 * Used by the web build, and on Android when the app assembles the picture in JavaScript. A picture takes a few
 * milliseconds, 50 times a second, so it goes to a worker. Only the newest picture waits for a busy worker: an older
 * one is dropped, which keeps the delay bounded.
 */

import { addLog } from "@/lib/logging";
import { VIC_BYTES_PER_FRAME } from "./vicDecode";
import { WifiPictureDecoder } from "./wifiPictureDecoder";
import { WifiPictureCollector, applyPictureLines, type WifiPictureCode } from "./wifiPictureCollector";

export interface PictureWorker {
  onmessage: ((event: { data: Uint8Array }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  postMessage(message: Uint8Array, transfer: Transferable[]): void;
  terminate(): void;
}

const createPictureWorker = (): PictureWorker | null =>
  typeof Worker === "undefined"
    ? null
    : (new Worker(new URL("./wifiPicture.worker.ts", import.meta.url), { type: "module" }) as unknown as PictureWorker);

export type WifiPictureHandler = (
  frame: Uint8Array,
  height: number,
  arrivalMs: number,
  droppedPackets: number,
  framesLost: number,
) => void;

export class WifiPictureStream {
  private readonly collector = new WifiPictureCollector();
  private readonly shown = new Uint8Array(VIC_BYTES_PER_FRAME);
  private worker: PictureWorker | null = null;
  private inlineDecoder: WifiPictureDecoder | null = null;
  private started = false;
  private decoding: WifiPictureCode | null = null;
  private waiting: WifiPictureCode | null = null;
  /** Pictures dropped because the worker was still busy; they arrived, so they are not lost. */
  skipped = 0;

  constructor(
    private readonly onPicture: WifiPictureHandler,
    private readonly createWorker: () => PictureWorker | null = createPictureWorker,
  ) {}

  ingest(packet: Uint8Array, arrivalMs: number): void {
    const picture = this.collector.ingest(packet, arrivalMs);
    if (!picture) return;
    this.start();
    if (!this.worker) {
      this.inlineDecoder ??= new WifiPictureDecoder();
      this.show(picture, this.inlineDecoder.decode(picture.code));
    } else if (this.decoding) {
      if (this.waiting) this.skipped += 1;
      this.waiting = picture;
    } else {
      this.send(picture);
    }
  }

  close(): void {
    this.worker?.terminate();
    this.worker = null;
    this.decoding = null;
    this.waiting = null;
  }

  private start(): void {
    if (this.started) return;
    this.started = true;
    try {
      this.worker = this.createWorker();
    } catch (error) {
      this.useInlineDecoder(error);
      return;
    }
    if (!this.worker) return;
    this.worker.onmessage = (event) => {
      const picture = this.decoding;
      this.decoding = null;
      if (picture) this.show(picture, event.data);
      const next = this.waiting;
      this.waiting = null;
      if (next) this.send(next);
    };
    this.worker.onerror = (event) => {
      this.close();
      this.useInlineDecoder(event.message ?? "worker error");
    };
  }

  private useInlineDecoder(error: unknown): void {
    addLog("warn", "Live View decodes the Wi-Fi picture on the main thread because its worker failed", {
      service: "streams",
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
  }

  private send(picture: WifiPictureCode): void {
    this.decoding = picture;
    this.worker?.postMessage(picture.code, [picture.code.buffer]);
  }

  private show(picture: WifiPictureCode, decoded: Uint8Array): void {
    applyPictureLines(this.shown, decoded, picture.lines);
    this.onPicture(
      this.shown.slice(),
      picture.height,
      picture.arrivalMs,
      this.collector.droppedPackets,
      this.collector.lostFrames,
    );
  }
}
