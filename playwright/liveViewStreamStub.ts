/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { Page } from "@playwright/test";
import { picturePackets, pictureVectors } from "../tests/unit/streams/wifiStreamTestData";

export const STUB_RECEIVER = "192.0.2.10";

/** Packets that the stub sends while the C64 streams over Wi-Fi: one picture of the shared vectors. */
export const wifiPicturePackets = (): number[][] =>
  picturePackets(pictureVectors().find((vector) => vector.name === "letters")!.code, {
    seq: 0,
    frame: 0,
    lines: 272,
  }).map((packet) => [...packet]);

/** Changes the link that the stub sends over, and how many of its packets get lost, while the page runs. */
export const setStubLink = (page: Page, link: "ethernet" | "wifi" | "none", loseEvery = 0) =>
  page.evaluate((state) => Object.assign(window, { __stubStream: state }), { link, loseEvery });

/**
 * Turns on the A/V mirror flags and feeds the app a live video stream.
 *
 * Colour-bar frames in the app's own packet format go through the real receiver, controller and
 * decoder, so the Live View stats panel renders with genuine values. The stream start/stop REST
 * calls are answered with success, unless `answerStreamRequests` is false and the server answers them.
 */
export const installLiveViewStreamStub = async (
  page: Page,
  { answerStreamRequests = true, link = "ethernet" as "ethernet" | "wifi" } = {},
) => {
  await page.addInitScript(
    ({ firstLink, wifiPackets }) => {
      const stub = window as unknown as { __stubStream: { link: string; loseEvery: number } };
      stub.__stubStream = { link: firstLink, loseEvery: 0 };
      for (const flag of ["audio_mirror_enabled", "video_mirror_enabled"]) {
        localStorage.setItem(`c64u_feature_flag:${flag}`, "1");
        sessionStorage.setItem(`c64u_feature_flag:${flag}`, "1");
      }
      const RealWebSocket = window.WebSocket;
      const HDR = 12;
      const BYTES_PER_LINE = 192;
      const LINES_PER_PKT = 4;
      const WIDTH = 384;
      const HEIGHT = 272;
      const packets: ArrayBuffer[] = [];
      const total = HEIGHT / LINES_PER_PKT;
      for (let i = 0; i < total; i++) {
        const line = i * LINES_PER_PKT;
        const buf = new ArrayBuffer(HDR + LINES_PER_PKT * BYTES_PER_LINE);
        const dv = new DataView(buf);
        const u8 = new Uint8Array(buf);
        dv.setUint16(0, i, true);
        dv.setUint16(4, (line & 0x7fff) | (i === total - 1 ? 0x8000 : 0), true);
        dv.setUint16(6, WIDTH, true);
        u8[8] = LINES_PER_PKT;
        u8[9] = 4;
        for (let k = 0; k < LINES_PER_PKT; k++) {
          const color = Math.floor((line + k) / (HEIGHT / 16)) & 0x0f;
          u8.fill(color | (color << 4), HDR + k * BYTES_PER_LINE, HDR + (k + 1) * BYTES_PER_LINE);
        }
        packets.push(buf);
      }
      class StubStreamWebSocket {
        url: string;
        binaryType = "blob";
        readyState = 0;
        onopen: ((e?: unknown) => void) | null = null;
        onmessage: ((e: { data: unknown }) => void) | null = null;
        onclose: ((e?: unknown) => void) | null = null;
        onerror: ((e?: unknown) => void) | null = null;
        private closed = false;
        constructor(url: string) {
          this.url = String(url);
          if (!this.url.includes("/streams/")) return new RealWebSocket(url) as unknown as StubStreamWebSocket;
          const isVideo = this.url.endsWith("/streams/video");
          setTimeout(() => {
            this.readyState = 1;
            this.onopen?.({});
            if (!isVideo) return;
            let n = 0;
            let wifiSeq = 0;
            const sendWifiPicture = (loseEvery: number) => {
              for (const packet of wifiPackets) {
                const bytes = Uint8Array.from(packet);
                const view = new DataView(bytes.buffer);
                view.setUint16(0, wifiSeq & 0xffff, true);
                view.setUint16(2, n, true);
                wifiSeq += 1;
                if (loseEvery === 0 || wifiSeq % loseEvery !== 0) this.onmessage?.({ data: bytes.buffer });
              }
            };
            const tick = () => {
              if (this.closed || n > 900) return;
              const { link: current, loseEvery } = stub.__stubStream;
              if (current === "wifi") sendWifiPicture(loseEvery);
              else if (current === "ethernet") for (const p of packets) this.onmessage?.({ data: p.slice(0) });
              n += 1;
              setTimeout(tick, 33);
            };
            tick();
          }, 15);
        }
        send() {}
        close() {
          this.closed = true;
          this.readyState = 3;
          this.onclose?.({});
        }
      }
      window.WebSocket = StubStreamWebSocket as unknown as typeof WebSocket;
    },
    { firstLink: link, wifiPackets: wifiPicturePackets() },
  );
  // The receiver of a stream over Wi-Fi is the web server of the app, which names its own address.
  await page.route("**/api/streams/address**", (route) => route.fulfill({ json: { address: STUB_RECEIVER } }));
  if (!answerStreamRequests) return;
  await page.route("**/v1/streams/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ errors: [] }) }),
  );
};
